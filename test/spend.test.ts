import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Sql } from '../src/api/context';
import {
  approveSpend, claimSpend, issueSpendQuote, recordSpend, reserveSpend, setSpendLimit, spendAttempt, spendBalances, spendForSelection,
} from '../src/api/spend';
import { SpendQuoteSchema, type SpendLimit, type SpendQuote, type SpendRequest } from '../src/shared/spend';
import { api, db, makeEnv, resetDb } from './helpers';

let sql: Sql;
let project: { id: string; workspace_id: string };
let user: string, thread: string, url: string;
let account: SpendRequest['account'];
const connectionId = randomUUID();
const expiresAt = new Date(Date.now() + 3_600_000).toISOString();

beforeAll(async () => {
  await resetDb();
  sql = db() as Sql;
  const [p] = await sql`SELECT id, workspace_id FROM projects WHERE key = 'CAVE'`;
  project = { id: p.id, workspace_id: p.workspace_id };
  user = (await sql`SELECT id FROM users WHERE email = 'abu@example.com'`)[0].id;
  thread = (await sql`SELECT id FROM threads WHERE project_id = ${p.id} LIMIT 1`)[0].id;
  url = '/api/projects/' + p.id + '/spend';
});

beforeEach(() => {
  account = { provider: 'fixture', accountId: randomUUID(), source: 'simulation', unit: 'credits' };
});

afterAll(async () => { await sql?.end(); });

function quote(maximum = '12', override: Partial<SpendRequest> = {}): SpendQuote {
  return {
    request: {
      account, action: 'generate', connectionId, operationKey: randomUUID(),
      cutId: 'cut-v1', stage: 'prototype', threadId: thread, batchId: 'stairs',
      model: 'fixture-1', prompt: 'Follow the lantern.', width: 1280, height: 720,
      frames: 72, extraFrames: 0, fps: 24, audio: 'silent', attempts: 1, outputs: ['take-1'],
      inputs: [{ role: 'start', assetId: randomUUID(), version: 'v1' }, { role: 'style', assetId: randomUUID(), version: 'v3' }],
      ...override,
    },
    pricing: {
      evidenceId: 'fixture-price-v1', expiresAt, maximum, estimate: null, balance: '200',
      mediaMaximum: maximum, audioMaximum: '0', transferMaximum: '0', billableMs: 3000, roundingMs: 1000,
    },
  };
}

const limit = (ceiling: string, scope: SpendLimit['scope'] = { kind: 'project' }, expiry: string | null = null) =>
  setSpendLimit(sql, project, user, { account, ceiling, scope, expiresAt: expiry });

const balance = async () => (await spendBalances(sql, project)).find(b =>
  b.scope === 'project' && b.account_id === account.accountId && b.unit === account.unit && b.source === account.source);

async function approved(q = quote()) {
  const { id } = await issueSpendQuote(sql, project, q);
  return approveSpend(sql, project, id, user, { approve: true, maximum: q.pricing.maximum });
}

describe('connector spending', () => {
  it('requires an explicit decision and atomically admits only one concurrent request under the ceiling', async () => {
    await limit('16');
    const a = await issueSpendQuote(sql, project, quote());
    await expect(reserveSpend(sql, project, a.id, a.request)).rejects.toMatchObject({ cause: 'approval_required' });
    await approveSpend(sql, project, a.id, user, { approve: true, maximum: '12' });
    const b = await approved();
    const results = await Promise.allSettled([a, b].map(q => reserveSpend(sql, project, q.id, q.request)));
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find(r => r.status === 'rejected')).toMatchObject({ reason: { cause: 'spend_limit' } });
    expect(await balance()).toMatchObject({ held: '12.0000', remaining: '4.0000' });
  });

  it('replays an ambiguous send after reconnect without another claim and counts a billed failure once', async () => {
    await limit('20');
    const input = quote();
    const q = await approved(input);
    await reserveSpend(sql, project, q.id, q.request);
    expect((await claimSpend(sql, project, q.id, q.request)).claimed).toBe(true);
    expect(await balance()).toMatchObject({ held: '12.0000', unresolved: '12.0000' });
    await recordSpend(sql, project, q.id, { kind: 'unknown' });
    const reopened = db() as Sql;
    try {
      expect(await issueSpendQuote(reopened, project, input)).toMatchObject({ id: q.id, state: 'unknown' });
      expect((await claimSpend(reopened, project, q.id, q.request)).claimed).toBe(false);
      expect(await reserveSpend(reopened, project, q.id, q.request)).toMatchObject({ state: 'unknown' });
    } finally { await reopened.end(); }
    await recordSpend(sql, project, q.id, { kind: 'running', externalId: 'job-24' });
    expect(await issueSpendQuote(sql, project, input)).toMatchObject({ state: 'running', external_id: 'job-24' });
    for (let n = 0; n < 2; n++) {
      await recordSpend(sql, project, q.id, { kind: 'failed', amount: '9', receipt: 'charge-1' });
      await recordSpend(sql, project, q.id, { kind: 'refund', amount: '2.9999', receipt: 'refund-1' });
    }
    expect(await balance()).toMatchObject({ charged: '9.0000', failed: '9.0000', refunded: '2.9999', remaining: '13.9999' });
    await expect(recordSpend(sql, project, q.id, { kind: 'failed', amount: '12', receipt: 'charge-1' }))
      .rejects.toMatchObject({ cause: 'spend_conflict' });
    await expect(recordSpend(sql, project, q.id, { kind: 'refund', amount: '6.0002', receipt: 'refund-2' }))
      .rejects.toMatchObject({ cause: 'refund_limit' });
    await expect(recordSpend(sql, project, q.id, { kind: 'released', receipt: 'cancelled', proof: 'confirmed_unbilled' }))
      .rejects.toMatchObject({ cause: 'spend_state' });
  });

  it('keeps browser prices and decisions from other roles out of the journal', async () => {
    const env = makeEnv();
    const body = { account, ceiling: '16', scope: { kind: 'project' }, expiresAt: null };
    expect((await api(env, 'PUT', url + '/limits', body, 'maryam@example.com')).status).toBe(403);
    expect((await api(env, 'PUT', url + '/limits', body)).status).toBe(200);
    expect((await api(env, 'POST', url + '/quotes', quote())).status).toBe(404);
    const q = await issueSpendQuote(sql, project, quote());
    const urlQuote = url + '/quotes/' + q.id;
    const decision = { approve: true, maximum: '12' };
    expect((await api(env, 'GET', urlQuote, undefined, 'maryam@example.com')).data.pricing.maximum).toBe('12.0000');
    expect((await api(env, 'POST', urlQuote + '/approve', decision, 'maryam@example.com')).status).toBe(403);
    expect((await api(env, 'POST', urlQuote + '/approve', { ...decision, maximum: '6' })).status).toBe(409);
    expect((await api(env, 'POST', urlQuote + '/approve', { ...decision, userId: user })).status).toBe(422);
    expect((await api(env, 'POST', urlQuote + '/approve', decision)).data.state).toBe('approved');
    expect((await api(env, 'GET', url)).data.attempts).toContainEqual(expect.objectContaining({ id: q.id, state: 'approved' }));
    expect((await api(env, 'POST', urlQuote + '/claim')).status).toBe(404);
    expect((await api(env, 'POST', urlQuote + '/refund')).status).toBe(404);
  });

  it('rejects stale prices and stale inputs, quote collisions and cross-workspace reuse', async () => {
    await limit('20');
    const input = quote();
    const q = await approved(input);
    const stale = quote();
    stale.pricing.expiresAt = '2020-01-01T00:00:00Z';
    await expect(issueSpendQuote(sql, project, stale)).rejects.toMatchObject({ cause: 'quote_expired' });
    for (const change of [
      { account: { ...account, accountId: 'another' } }, { model: 'another' }, { cutId: 'cut-v2' },
      { inputs: [...q.request.inputs].reverse() }, { prompt: 'New prompt' }, { outputs: ['take-2'] },
    ]) {
      const request = { ...q.request, ...change };
      await expect(issueSpendQuote(sql, project, { ...input, request })).rejects.toMatchObject({ cause: 'spend_conflict' });
      await expect(reserveSpend(sql, project, q.id, request)).rejects.toMatchObject({ cause: 'spend_conflict' });
    }
    await expect(spendAttempt(sql, { ...project, workspace_id: randomUUID() }, q.id)).rejects.toMatchObject({ status: 404 });
    await expect(reserveSpend(sql, project, q.id, { ...q.request, connectionId: randomUUID() }))
      .rejects.toMatchObject({ cause: 'spend_conflict' });
    expect(await balance()).toMatchObject({ remaining: '20.0000' });
    await reserveSpend(sql, project, q.id, q.request);
    await expect(claimSpend(sql, project, q.id, { ...q.request, cutId: 'cut-v3' }))
      .rejects.toMatchObject({ cause: 'spend_conflict' });
    await expect(sql`UPDATE spend_quotes SET maximum = 1 WHERE id = ${q.id}`).rejects.toThrow('append-only');
    await expect(sql`DELETE FROM spend_events WHERE quote_id = ${q.id}`).rejects.toThrow('append-only');
  });

  it('rechecks all ceilings before a claim and releases a cancelled hold only once', async () => {
    const q = await approved();
    const reserve = () => reserveSpend(sql, project, q.id, q.request);
    await expect(reserve()).rejects.toMatchObject({ cause: 'spend_limit' });
    await limit('16');
    const scopes: SpendLimit['scope'][] = [
      { kind: 'stage', key: 'prototype' }, { kind: 'thread', key: thread }, { kind: 'batch', key: 'stairs' },
    ];
    for (const scope of scopes) {
      await limit('11.9999', scope);
      await expect(reserve()).rejects.toMatchObject({ cause: 'spend_limit' });
      await limit('12', scope);
    }
    await limit('16', { kind: 'project' }, '2020-01-01T00:00:00Z');
    await expect(reserve()).rejects.toMatchObject({ cause: 'spend_limit' });
    await limit('16');
    await reserve();
    await limit('0');
    await expect(claimSpend(sql, project, q.id, q.request)).rejects.toMatchObject({ cause: 'spend_limit' });
    await recordSpend(sql, project, q.id, { kind: 'released', receipt: 'cancel-before-send', proof: 'unsent' });
    await recordSpend(sql, project, q.id, { kind: 'released', receipt: 'cancel-before-send', proof: 'unsent' });
    await limit('16');
    expect((await reserve()).state).toBe('released');
    expect((await claimSpend(sql, project, q.id, q.request)).claimed).toBe(false);
    expect(await balance()).toMatchObject({ remaining: '16.0000' });
  });

  it('keeps real and simulated books separate, including USD, and blocks a live claim', async () => {
    await limit('16');
    const q = await approved();
    await reserveSpend(sql, project, q.id, q.request);
    account = { ...account, unit: 'USD' };
    await limit('10');
    expect(await balance()).toMatchObject({ unit: 'USD', remaining: '10.0000' });
    account = { ...account, unit: 'credits', source: 'provider' };
    await limit('12');
    expect(await balance()).toMatchObject({ source: 'provider', remaining: '12.0000' });
    const real = await approved();
    await reserveSpend(sql, project, real.id, real.request);
    await expect(claimSpend(sql, project, real.id, real.request)).rejects.toMatchObject({ cause: 'connector_disabled' });
  });

  it('links a matching submitted job and refuses a second claim', async () => {
    await limit('12');
    const q = await approved();
    const [job] = await sql`
      INSERT INTO jobs (workspace_id, project_id, thread_id, capability, provider, model_id, request)
      VALUES (${project.workspace_id}, ${project.id}, ${thread}, 'video', ${account.provider}, ${q.request.model}, ${sql.json(q.request)})
      RETURNING id`;
    await expect(reserveSpend(sql, project, q.id, q.request, randomUUID())).rejects.toMatchObject({ cause: 'spend_conflict' });
    expect(await reserveSpend(sql, project, q.id, q.request, job.id)).toMatchObject({ job_id: job.id, state: 'reserved' });
    const claims = await Promise.all([1, 2].map(() => claimSpend(sql, project, q.id, q.request)));
    expect(claims.filter(c => c.claimed)).toHaveLength(1);
    expect(await balance()).toMatchObject({ held: '12.0000' });
  });

  it('prevents a delayed worker from submitting a job cancelled after reservation', async () => {
    await limit('12');
    const q = await approved();
    const [job] = await sql`
      INSERT INTO jobs (workspace_id, project_id, thread_id, capability, provider, model_id, request)
      VALUES (${project.workspace_id}, ${project.id}, ${thread}, 'video', ${account.provider}, ${q.request.model}, ${sql.json(q.request)})
      RETURNING id`;
    await reserveSpend(sql, project, q.id, q.request, job.id);
    await sql`UPDATE jobs SET status = 'cancelled' WHERE id = ${job.id}`;
    await expect(claimSpend(sql, project, q.id, q.request)).rejects.toMatchObject({ cause: 'spend_conflict' });
  });

  it('preserves a lost acknowledgement until billing is confirmed and rejects misrouted receipts', async () => {
    await limit('200');
    const input = quote();
    input.pricing.balance = '16';
    const first = await approved(input);
    const next = await approved({ ...input, request: { ...input.request, operationKey: randomUUID() } });
    await reserveSpend(sql, project, first.id, first.request);
    await claimSpend(sql, project, first.id, first.request);
    await recordSpend(sql, project, first.id, { kind: 'unknown' });
    await expect(recordSpend(sql, project, first.id, { kind: 'released', receipt: 'abandon', proof: 'unsent' }))
      .rejects.toMatchObject({ cause: 'spend_state' });
    await expect(reserveSpend(sql, project, next.id, next.request)).rejects.toMatchObject({ cause: 'spend_limit' });
    const proof = { kind: 'released', receipt: 'provider-confirmation', proof: 'confirmed_unbilled' } as const;
    await recordSpend(sql, project, first.id, proof);
    await reserveSpend(sql, project, next.id, next.request);
    await claimSpend(sql, project, next.id, next.request);
    await expect(recordSpend(sql, project, next.id, proof)).rejects.toMatchObject({ cause: 'spend_conflict' });
    expect(await balance()).toMatchObject({ held: '12.0000', remaining: '188.0000' });
  });

  it('tracks the 45-second fixture, counting a reused source only once in the selected cut', async () => {
    await limit('200');
    async function settle(cost: string, stage: SpendRequest['stage']) {
      const q = await approved(quote(cost, { stage }));
      await reserveSpend(sql, project, q.id, q.request);
      await claimSpend(sql, project, q.id, q.request);
      await recordSpend(sql, project, q.id, { kind: 'succeeded', amount: cost, receipt: randomUUID() });
      return q.id;
    }
    await settle('5', 'prototype'); // creator rejected this take after it was billed
    const stairs = await settle('5', 'prototype');
    const wick = await settle('16', 'prototype');
    const batch = await approved(quote('146', { stage: 'production' }));
    await reserveSpend(sql, project, batch.id, batch.request);
    expect(await balance()).toMatchObject({ charged: '26.0000', held: '146.0000', remaining: '28.0000' });
    const other = await approved(quote('29', { stage: 'production' }));
    await expect(reserveSpend(sql, project, other.id, other.request)).rejects.toMatchObject({ cause: 'spend_limit' });
    await claimSpend(sql, project, batch.id, batch.request);
    await recordSpend(sql, project, batch.id, { kind: 'succeeded', amount: '146', receipt: 'batch' });
    const patch = await settle('12', 'production');
    expect(await balance()).toMatchObject({ charged: '184.0000', remaining: '16.0000' });
    const cut = await spendForSelection(sql, project, [stairs, wick, batch.id, patch, ...Array(10).fill(wick)]);
    expect(cut.find(row => row.account_id === account.accountId)).toMatchObject({ spent: '184.0000', contributing: '179.0000' });
    const undo = await spendForSelection(sql, project, [stairs, wick, batch.id]);
    expect(undo.find(row => row.account_id === account.accountId)).toMatchObject({ spent: '184.0000', contributing: '167.0000' });
  });

  it('rejects missing or inconsistent upper bounds, excess precision and raw provider credentials', () => {
    const q = quote();
    for (const changes of [{ maximum: undefined }, { maximum: '0' }, { maximum: '12.00001' }, { maximum: '1' },
      { maximum: 'unknown' }, { transferMaximum: '1' }, { audioMaximum: '0.01' }, { estimate: '12.1' }, { roundingMs: 2000 }]) {
      expect(SpendQuoteSchema.safeParse({ ...q, pricing: { ...q.pricing, ...changes } }).success).toBe(false);
    }
    for (const changes of [{ extraFrames: 1 }, { attempts: 2 }, { accessToken: 'secret' }]) {
      expect(SpendQuoteSchema.safeParse({ ...q, request: { ...q.request, ...changes } }).success).toBe(false);
    }
  });
});
