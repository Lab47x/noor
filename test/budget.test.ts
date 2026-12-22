// Budgets, through the job layer and the API: what counts, what holds, what stops, and how work goes on afterwards.
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { settleInterrupted } from '../src/api/budget';
import type { Sql } from '../src/api/context';
import { runJob, type JobOutcome } from '../src/api/jobs';
import { ProviderError } from '../src/api/providers/http';
import { mayHaveCharged, type Provider, type ProviderResult } from '../src/api/providers/types';
import { NEW_WORKSPACE_BUDGET_USD, money, overBudgetMessage } from '../src/shared/budget';
import type { Capability } from '../src/shared/domain';
import { api, db, makeEnv, resetDb } from './helpers';
import { pngOf, scriptedProviders } from './fakes';

const sql = db(1) as unknown as Sql;
let cave: { id: string; workspace_id: string }, lhk: { id: string; workspace_id: string };
let userId: string;

beforeAll(async () => {
  await resetDb();
  [cave] = await sql<{ id: string; workspace_id: string }[]>`SELECT id, workspace_id FROM projects WHERE key = 'CAVE'`;
  [lhk] = await sql<{ id: string; workspace_id: string }[]>`SELECT id, workspace_id FROM projects WHERE key = 'LHK'`;
  [{ id: userId }] = await sql<{ id: string }[]>`SELECT id FROM users WHERE email = 'abu@example.com'`;
});
beforeEach(async () => {
  // Each test starts with nothing spent and no limits.
  await sql`DELETE FROM jobs`;
  await sql`UPDATE workspaces SET monthly_budget_usd = NULL`;
  await sql`UPDATE projects SET budget_usd = NULL`;
});
afterAll(() => sql.end());

const kindOf = { image: 'image', speech: 'audio_voice', sfx: 'audio_sfx', llm: 'subtitle' } as Record<string, any>;

/** A provider that costs `cost`, estimates `estimate`, and answers after a moment. */
function paid<C extends Capability>(capability: C, o: { cost?: number; estimate?: number; ms?: number; billing?: Provider['billing']; run?: () => Promise<ProviderResult> } = {}) {
  const calls: unknown[] = [];
  const cost = o.cost ?? 1;
  const provider = {
    id: 'acme', capability, model: 'acme-1', billing: o.billing, estimate: () => o.estimate ?? cost,
    async run(req: unknown): Promise<ProviderResult> {
      calls.push(req);
      await new Promise(r => setTimeout(r, o.ms ?? 5));
      if (o.run) return o.run();
      return { status: 'succeeded', costUsd: cost, outputs: [{ kind: kindOf[capability], role: capability === 'sfx' ? 'ambience' : 'keyframe', mime: capability === 'image' ? 'image/png' : capability === 'llm' ? 'text/plain' : 'audio/mpeg', ext: 'bin', body: capability === 'llm' ? 'Words' : pngOf(16, 9) }] };
    },
  } as unknown as Provider;
  return { provider, calls };
}
const envWith = (...p: { provider: Provider }[]) => makeEnv({ SQL: sql, PROVIDERS: scriptedProviders(Object.fromEntries(p.map(x => [x.provider.capability, x.provider]))) });
const draw = (env: ReturnType<typeof makeEnv>, project = lhk, more: { idempotencyKey?: string; threadId?: string } = {}) =>
  runJob(sql, env, { workspaceId: project.workspace_id, projectId: project.id, capability: 'image', request: { prompt: 'A lighthouse' }, ...more });
const tally = (outs: JobOutcome[]) => outs.reduce((t, o) => ({ ...t, [o.status]: (t[o.status] ?? 0) + 1 }), {} as Record<string, number>);
const spentOn = async (id: string) => (await sql<{ s: number }[]>`SELECT spent_usd::float8 AS s FROM project_spend WHERE project_id = ${id}`)[0].s;

describe('a budget holds', () => {
  it('however many jobs start at once: a running job already counts for its estimate', async () => {
    await sql`UPDATE projects SET budget_usd = 3 WHERE id = ${lhk.id}`;
    const p = paid('image', { ms: 40 });
    const env = envWith(p);
    const outs = await Promise.all(Array.from({ length: 12 }, () => draw(env)));
    expect(tally(outs)).toEqual({ succeeded: 3, refused: 9 });
    expect(p.calls).toHaveLength(3);
    expect(await spentOn(lhk.id)).toBe(3);
  });

  it('the same for the monthly budget, across projects', async () => {
    await sql`UPDATE workspaces SET monthly_budget_usd = 2 WHERE id = ${cave.workspace_id}`;
    const [grdn] = await sql<{ id: string; workspace_id: string }[]>`SELECT id, workspace_id FROM projects WHERE key = 'GRDN'`;
    const env = envWith(paid('image', { ms: 40 }));
    const outs = await Promise.all([cave, grdn, cave, grdn, cave, grdn].map(p => draw(env, p)));
    expect(tally(outs)).toEqual({ succeeded: 2, refused: 4 });
    const no = outs.find(o => o.status === 'refused') as Extract<JobOutcome, { status: 'refused' }>;
    expect(no.code).toBe('over_budget');
    expect(no.message).toMatch(/^This would take the workspace past its \$2\.00 budget for \w+ \(.*up to \$1\.00 more\)\. You can raise it in Settings, Budget\.$/);
    // Another workspace is not held back by it, and last month is over.
    expect((await draw(env, lhk)).status).toBe('succeeded');
    await sql`UPDATE jobs SET created_at = created_at - interval '32 days'`;
    expect((await draw(env, cave)).status).toBe('succeeded');
  });

  it('gives back what a job held and did not use', async () => {
    await sql`UPDATE projects SET budget_usd = 1 WHERE id = ${lhk.id}`;
    const env = envWith(paid('image', { cost: 0.1, estimate: 0.6 }));
    const both = await Promise.all([draw(env), draw(env)]);
    expect(tally(both)).toEqual({ succeeded: 1, refused: 1 });
    expect((both.find(o => o.status === 'refused') as { message: string }).message).toContain('$0.60 held for work in progress');
    expect((await draw(env)).status).toBe('succeeded');
    expect(await spentOn(lhk.id)).toBeCloseTo(0.2, 6);
  });

  it('a used up budget also stops work of unknown price', async () => {
    await sql`UPDATE projects SET budget_usd = 1 WHERE id = ${lhk.id}`;
    const env = envWith(paid('image', { cost: 1, estimate: 0 }));
    expect((await draw(env)).status).toBe('succeeded');
    expect((await draw(env)).status).toBe('refused');
  });

  it('no limit means no limit', async () => {
    expect((await draw(envWith(paid('image', { cost: 5000 })))).status).toBe('succeeded');
  });

  it('names every budget in the way, the narrowest first', () => {
    const msg = overBudgetMessage([{ scope: 'thread', limit: 5, spent: 4.9, held: 0 }, { scope: 'month', limit: 25, spent: 24.99, held: 0 }], 0.3, 'December');
    expect(msg).toBe('This would take the thread past its $5.00 budget ($4.90 spent, up to $0.30 more). It would also pass the budget of the workspace. You can raise it on the thread.');
    expect(money(0.004)).toBe('less than $0.01');
  });
});

describe('what counts', () => {
  it('a $0 budget stops anything billed, and lets work a plan covers and free work through', async () => {
    await sql`UPDATE workspaces SET monthly_budget_usd = 0 WHERE id = ${lhk.workspace_id}`;
    const no = await draw(envWith(paid('image')));
    expect(no).toMatchObject({ status: 'refused', code: 'over_budget' });
    expect((no as { message: string }).message).toMatch(/^The workspace's budget for \w+ is \$0, so Noor only does work that your plans cover or that is free\./);
    // Pictures a model draws on the person's own subscription are covered the same way as its text.
    expect(await draw(envWith(paid('image', { billing: 'plan', cost: 3 })))).toMatchObject({ status: 'succeeded', costUsd: 0 });
    expect((await draw(makeEnv({ SQL: sql, PROVIDERS: scriptedProviders() }))).status).toBe('succeeded');
    const view = (await api(makeEnv(), 'GET', '/api/workspaces/tidewater/budget')).data;
    expect(view.month).toMatchObject({ limit_usd: 0, spent_usd: 0 });
    expect(view.covered).toEqual([{ provider: 'acme', capability: 'image', jobs: 1 }]);
    expect(view.paid).toEqual([]);
  });

  it('a plan that went on with paid credits counts for what the credits cost', async () => {
    const env = envWith(paid('image', { billing: 'plan', run: async () => ({ status: 'succeeded', billing: 'paid', costUsd: 0.4, outputs: [{ kind: 'image', role: 'keyframe', mime: 'image/png', ext: 'png', body: pngOf(16, 9) }] }) }));
    expect(await draw(env)).toMatchObject({ status: 'succeeded', costUsd: 0.4 });
    expect(await spentOn(lhk.id)).toBe(0.4);
  });

  it('a call that never answered counts for its estimate; one the provider turned down is free', async () => {
    const timeout = envWith(paid('image', { cost: 0.5, run: async () => { throw new ProviderError('Acme took too long to answer.', 0, true); } }));
    const r = await draw(timeout);
    expect(r).toMatchObject({ status: 'failed', error: 'Acme took too long to answer. It may have been charged, so $0.50 counts toward your budget.' });
    expect(await spentOn(lhk.id)).toBe(0.5);
    await draw(envWith(paid('image', { run: async () => { throw new ProviderError('Acme refused the key.', 401); } })));
    expect(await spentOn(lhk.id)).toBe(0.5);
    const [{ uncertain_usd }] = [(await api(makeEnv(), 'GET', '/api/workspaces/tidewater/budget')).data.month];
    expect(uncertain_usd).toBe(0.5);
  });

  it('tells a request that never left from one that may have been charged', () => {
    const caused = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) });
    expect(mayHaveCharged(caused('ENOTFOUND'))).toBe(false);
    expect(mayHaveCharged(caused('ECONNREFUSED'))).toBe(false);
    expect(mayHaveCharged(caused('ECONNRESET'))).toBe(true);
    expect(mayHaveCharged(new DOMException('timed out', 'TimeoutError'))).toBe(true);
    expect(mayHaveCharged(new ProviderError('no', 500))).toBe(false);
  });
});

describe('asking again', () => {
  it('the same ask runs once the budget is raised, and only once', async () => {
    await sql`UPDATE projects SET budget_usd = 0.5 WHERE id = ${lhk.id}`;
    const p = paid('image', { ms: 30 });
    const env = envWith(p);
    expect((await draw(env, lhk, { idempotencyKey: 'k1' })).status).toBe('refused');
    await sql`UPDATE projects SET budget_usd = 5 WHERE id = ${lhk.id}`;
    // Pressed twice: one job runs, the other hears that it is running.
    expect(tally(await Promise.all([draw(env, lhk, { idempotencyKey: 'k1' }), draw(env, lhk, { idempotencyKey: 'k1' })]))).toEqual({ succeeded: 1, running: 1 });
    expect((await draw(env, lhk, { idempotencyKey: 'k1' })).status).toBe('succeeded');
    expect(p.calls).toHaveLength(1);
  });

  it('a failed ask can be tried again with the same key', async () => {
    let n = 0;
    const env = envWith(paid('image', { run: async () => (n++ ? { status: 'succeeded', costUsd: 1, outputs: [] } : { status: 'failed', error: 'No' }) }));
    expect((await draw(env, lhk, { idempotencyKey: 'k2' })).status).toBe('failed');
    expect((await draw(env, lhk, { idempotencyKey: 'k2' })).status).toBe('succeeded');
  });
});

describe('a thread at its budget', () => {
  const start = async (project: string, type: string, title: string, budget_usd: number) =>
    (await api(makeEnv(), 'POST', `/api/projects/${project}/threads`, { type, title, budget_usd })).data.id as string;
  const thread = async (id: string) => (await sql<{ status: string; wait_reason: string; resume_since: Date | null }[]>`SELECT status, wait_reason, resume_since FROM threads WHERE id = ${id}`)[0];

  it('stops at the first job that would pass it, waits for the person, and goes on with the rest', async () => {
    const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM current_shots WHERE project_id = ${lhk.id} AND status = 'planned'`;
    expect(n).toBeGreaterThan(1);
    const id = await start(lhk.id, 'storyboard', 'Keyframes for every shot', 1);
    const p = paid('image');
    const env = envWith(p);
    const first = await api(env, 'POST', `/api/threads/${id}/run`);
    expect(first.data.status).toBe('waiting_on_you');
    expect(first.data.outcomes.map((o: JobOutcome) => o.status)).toEqual(['succeeded', 'refused']);
    expect((await thread(id)).wait_reason).toMatch(/^This would take the thread past its \$1\.00 budget/);
    const [flag] = await sql`SELECT data FROM thread_events WHERE thread_id = ${id} AND kind = 'flag'`;
    expect(flag.data).toMatchObject({ code: 'over_budget', estimate_usd: 1, over: [{ scope: 'thread', limit: 1, spent: 1 }] });

    expect((await api(env, 'PUT', `/api/threads/${id}/budget`, { budget_usd: 50 })).status).toBe(200);
    expect((await api(env, 'POST', `/api/threads/${id}/run`)).data.status).toBe('ready_for_review');
    expect(p.calls).toHaveLength(n);
    expect((await thread(id)).resume_since).toBeNull();
  });

  it('never buys the same sound twice when it goes on', async () => {
    const [{ scenes, cues }] = await sql<{ scenes: number; cues: number }[]>`
      SELECT count(DISTINCT sc.id)::int AS scenes, count(l.id) FILTER (WHERE l.kind = 'sfx_cue' AND btrim(l.text) <> '')::int AS cues
      FROM scenes sc JOIN current_scripts cs ON cs.id = sc.script_id LEFT JOIN lines l ON l.scene_id = sc.id WHERE cs.project_id = ${cave.id}`;
    expect(scenes + cues).toBeGreaterThan(3);
    const id = await start(cave.id, 'sound', 'Ambience everywhere', 1);
    const p = paid('sfx');
    const env = envWith(p);
    for (let budget = 2; (await api(env, 'POST', `/api/threads/${id}/run`)).data.status === 'waiting_on_you' && budget < 30; budget++) {
      await api(env, 'PUT', `/api/threads/${id}/budget`, { budget_usd: budget });
    }
    expect((await thread(id)).status).toBe('ready_for_review');
    expect(p.calls).toHaveLength(scenes + cues);
    // A new run after that starts afresh.
    await api(env, 'PUT', `/api/threads/${id}/budget`, { budget_usd: null });
    await sql`UPDATE threads SET status = 'queued' WHERE id = ${id}`;
    await api(env, 'POST', `/api/threads/${id}/run`);
    expect(p.calls).toHaveLength(2 * (scenes + cues));
  });

  it('text work waits too, instead of failing', async () => {
    const id = await start(lhk.id, 'script', 'Draft the storm', 0);
    expect((await api(envWith(paid('llm')), 'POST', `/api/threads/${id}/run`)).data.status).toBe('waiting_on_you');
  });

  it('waits when the plan is used up and nothing paid was allowed', async () => {
    const id = await start(lhk.id, 'script', 'Draft the calm', 5);
    const why = "Your Claude plan's usage is used up until about 3:00 PM.";
    const source = scriptedProviders();
    const env = makeEnv({ PROVIDERS: { pick: async (c, s) => ({ ...(await source.pick(c, s)), ...(c === 'llm' ? { placeholder: why, paused: true } : {}) }) } });
    expect((await api(env, 'POST', `/api/threads/${id}/run`)).data.status).toBe('waiting_on_you');
    expect((await thread(id)).wait_reason).toBe(why);
    expect((await sql`SELECT 1 FROM jobs`).length).toBe(0);
    const chat = await api(env, 'POST', `/api/projects/${lhk.id}/messages`, { body: 'Hello there' });
    expect(chat.data.reply).toContain(why);
  });
});

describe('Noor closed in the middle', () => {
  it('counts what may have been charged, frees nothing silently, and lets the thread run again', async () => {
    const [t] = await sql<{ id: string }[]>`SELECT id FROM threads WHERE project_id = ${lhk.id} AND type = 'script' LIMIT 1`;
    await sql`UPDATE threads SET status = 'working', resume_since = now() - interval '1 minute' WHERE id = ${t.id}`;
    for (const billing of ['paid', 'plan']) {
      await sql`INSERT INTO jobs (workspace_id, project_id, thread_id, capability, provider, model_id, status, billing, est_cost_usd)
                VALUES (${lhk.workspace_id}, ${lhk.id}, ${t.id}, 'image', 'acme', 'acme-1', 'running', ${billing}, 0.7)`;
    }
    expect(await spentOn(lhk.id)).toBe(0.7); // held
    expect(await settleInterrupted(sql)).toBe(2);
    expect(await spentOn(lhk.id)).toBe(0.7); // spent, as far as anyone knows
    const rows = await sql`SELECT status, error, billing FROM jobs ORDER BY billing`;
    expect(rows[0]).toMatchObject({ billing: 'paid', status: 'failed' });
    expect(rows[0].error).toMatch(/may have been charged/);
    expect(rows[1].error).toBe('Noor closed while this was running.');
    const [after] = await sql`SELECT status, wait_reason FROM threads WHERE id = ${t.id}`;
    expect(after).toMatchObject({ status: 'failed', wait_reason: 'Noor closed while this was running. Run it again.' });
    // Threads of the sample that say "working" without a run are left alone.
    expect((await sql`SELECT 1 FROM threads WHERE status = 'working'`).length).toBeGreaterThan(0);
    expect(await settleInterrupted(sql)).toBe(0);
  });
});

describe('budget settings', () => {
  it('an owner sets the monthly budget: an amount, nothing, or no limit', async () => {
    const env = makeEnv();
    for (const v of [40, 0, null]) {
      const r = await api(env, 'PUT', '/api/workspaces/al-noor-studio/budget', { monthly_budget_usd: v });
      expect(r.data.month.limit_usd).toBe(v);
      expect((await api(env, 'GET', '/api/workspaces/al-noor-studio')).data.monthly_budget_usd).toBe(v);
    }
    expect((await api(env, 'PUT', '/api/workspaces/al-noor-studio/budget', { monthly_budget_usd: -1 })).status).toBe(422);
    expect((await api(env, 'PUT', '/api/workspaces/al-noor-studio/budget', { monthly_budget_usd: 5 }, 'maryam@example.com')).status).toBe(403);
    expect((await api(env, 'PATCH', `/api/projects/${cave.id}`, { budget_usd: null })).status).toBe(200);
  });

  it('shows what was paid, by whom, and what each project came to', async () => {
    const env = envWith(paid('image', { cost: 0.25 }), paid('llm', { cost: 0.01 }));
    await draw(env); await draw(env);
    await runJob(sql, env, { workspaceId: lhk.workspace_id, projectId: lhk.id, capability: 'llm', request: { prompt: 'x' }, userId });
    const v = (await api(makeEnv(), 'GET', '/api/workspaces/tidewater/budget')).data;
    expect(v.month).toMatchObject({ spent_usd: 0.51, held_usd: 0, limit_usd: null });
    expect(v.paid).toEqual([{ provider: 'acme', capability: 'image', jobs: 2, spent_usd: 0.5 }, { provider: 'acme', capability: 'llm', jobs: 1, spent_usd: 0.01 }]);
    expect(v.projects.find((p: { key: string }) => p.key === 'LHK')).toMatchObject({ spent_usd: 0.51, month_usd: 0.51 });
  });

  it('a new workspace starts with a monthly budget', async () => {
    const r = await api(makeEnv(), 'POST', '/api/workspaces', { name: 'Fresh start' });
    expect(r.status).toBe(201);
    expect((await api(makeEnv(), 'GET', `/api/workspaces/${r.data.slug}`)).data.monthly_budget_usd).toBe(NEW_WORKSPACE_BUDGET_USD);
  });
});

describe('the budgets migration', () => {
  it('keeps limits, reads an old zero as no limit, and drops the pretend cost of placeholders', async () => {
    const dir = path.resolve(__dirname, '../db/migrations');
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort();
    const pg = new PGlite('memory://');
    const run = async (names: string[]) => { for (const f of names) await pg.exec(fs.readFileSync(path.join(dir, f), 'utf8')); };
    await run(files.filter(f => f < '0007'));
    await pg.exec(`
      INSERT INTO workspaces (id, slug, name, initials, monthly_budget_usd) VALUES
        ('00000000-0000-4000-8000-000000000001', 'aa', 'A', 'A', 0), ('00000000-0000-4000-8000-000000000002', 'bb', 'B', 'B', 30);
      INSERT INTO jobs (workspace_id, capability, provider, model_id, status, cost_usd, request) VALUES
        ('00000000-0000-4000-8000-000000000001', 'image', 'stub', 's', 'succeeded', 0.04, '{}'),
        ('00000000-0000-4000-8000-000000000001', 'image', 'gemini', 'g', 'succeeded', 0.05, '{}'),
        ('00000000-0000-4000-8000-000000000001', 'llm', 'chatgpt', 'c', 'succeeded', 0, '{}');`);
    await run(files.filter(f => f >= '0007'));
    const ws = await pg.query<{ slug: string; b: string | null }>('SELECT slug, monthly_budget_usd AS b FROM workspaces ORDER BY slug');
    expect(ws.rows).toEqual([{ slug: 'aa', b: null }, { slug: 'bb', b: '30.00' }]);
    const jobs = await pg.query<{ provider: string; billing: string; spent: number }>('SELECT provider, billing, spent_usd::float8 AS spent FROM jobs ORDER BY provider');
    expect(jobs.rows).toEqual([{ provider: 'chatgpt', billing: 'plan', spent: 0 }, { provider: 'gemini', billing: 'paid', spent: 0.05 }, { provider: 'stub', billing: 'free', spent: 0 }]);
    await pg.close();
  });
});
