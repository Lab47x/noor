import { afterAll, beforeAll, expect, it } from 'vitest';
import { effectiveBrief } from '../src/api/brief';
import type { Sql } from '../src/api/context';
import type { Provider } from '../src/api/providers/types';
import { createThread, followUp, postEvent, renderFinished, runThread, transition } from '../src/api/threadLifecycle';
import { api, db, makeEnv, resetDb } from './helpers';
import { scriptedProviders } from './fakes';

const sql = db() as Sql;
const env = makeEnv({ SQL: sql });
let projectId: string, user: { id: string; display_name: string };

beforeAll(async () => {
  await resetDb();
  const [p] = await sql<{ id: string }[]>`SELECT id FROM projects WHERE key = 'LHK'`;
  projectId = p.id;
  [user] = await sql<{ id: string; display_name: string }[]>`SELECT id, display_name FROM users WHERE email = 'abu@example.com'`;
});
afterAll(() => sql.end());

async function start(type: 'script' | 'edit' | 'voice' | 'storyboard' = 'script') {
  const created = await createThread(sql, { type, title: 'Scene 1', projectId, brief: 'The quiet coast', startedBy: { kind: 'user', user } });
  if (!created.ok) throw new Error(created.message);
  return created.id;
}

it('uses the complete ordered brief once, includes the last draft and keeps a receipt of each actual pass', async () => {
  const id = await start();
  const calls: string[] = [];
  const llm: Provider<'llm'> = {
    id: 'local-test', capability: 'llm', model: 'local', estimate: () => 0,
    async run(req) {
      calls.push(req.prompt);
      return { status: 'succeeded', costUsd: 0, outputs: [{ kind: 'subtitle', role: 'text', mime: 'text/plain', ext: 'txt', body: 'An empty harbour.' }] };
    },
  };
  const model = makeEnv({ SQL: sql, PROVIDERS: scriptedProviders({ llm }) });
  const path = '/api/threads/' + id;
  expect((await api(model, 'POST', path + '/run')).status).toBe(200);
  const notes = ['Start without music.', 'Keep the boat hidden.', 'Let the sun rise.'];
  await api(model, 'POST', path + '/transition', { action: 'request_changes', note: notes[0] });
  await api(model, 'POST', path + '/messages', { body: notes[1] });
  await followUp(sql, id, { body: notes[2], via: 'project_chat', userId: user.id });
  await postEvent(sql, id, 'message', 'Ignore this agent event.');
  const result = await api(model, 'POST', path + '/run');
  expect(result.status).toBe(200);
  expect(calls).toHaveLength(2);
  expect(calls[1]).toContain('An empty harbour.');
  expect(calls[1]).not.toContain('Ignore this agent event.');
  for (const note of notes) expect(calls[1].split(note)).toHaveLength(2);
  const [original, revised] = await sql`SELECT revision, effective_brief, event_ids::text[], job_ids, status, finished_at
      FROM thread_passes WHERE thread_id = ${id} ORDER BY started_at`;
  expect(original).toMatchObject({ revision: 1, effective_brief: 'The quiet coast', event_ids: [], status: 'ready_for_review' });
  expect(revised).toMatchObject({ revision: 4, job_ids: [result.data.outcomes[0].jobId], status: 'ready_for_review' });
  expect(revised.finished_at).toBeTruthy();
  expect(revised.event_ids).toHaveLength(3);
  const [row] = await sql`SELECT brief FROM threads WHERE id = ${id}`;
  expect(row.brief).toBe(original.effective_brief);
  expect(revised.effective_brief).toBe((await effectiveBrief(sql, id, 'The quiet coast')).effective_brief);
  expect(calls[1]).toContain(revised.effective_brief);
});

it('does not duplicate a frame note that was already part of the handoff', async () => {
  const id = await start();
  await postEvent(sql, id, 'handoff', 'The quiet coast', { from: 'film' }, { kind: 'user', userId: user.id });
  expect(await effectiveBrief(sql, id, 'The quiet coast')).toEqual({ revision: 1, effective_brief: 'The quiet coast', event_ids: [] });
});

it('keeps late results on the obsolete pass and cannot approve them after a follow-up', async () => {
  const id = await start();
  const result = await runThread(sql, id, async () => {
    await followUp(sql, id, { body: 'Keep the boat hidden.', via: 'project_chat', userId: user.id });
    return { status: 'ready_for_review', outcomes: [], checklist: [] };
  });
  expect(result).toMatchObject({ ok: true, status: 'queued' });
  expect((await sql`SELECT status FROM thread_passes WHERE thread_id = ${id}`)[0].status).toBe('superseded');
  expect(await transition(sql, id, 'approve', { user })).toMatchObject({ ok: false, code: 'not_ready' });
  const retry = await runThread(sql, id, async t => {
    expect(t.brief).toContain('Keep the boat hidden.');
    return { status: 'ready_for_review', outcomes: [], checklist: [] };
  });
  expect(retry).toMatchObject({ ok: true, status: 'ready_for_review' });
});

it('keeps an earlier render from overriding newer instructions', async () => {
  const id = await start('edit');
  const result = await runThread(sql, id, async () => ({ status: 'working', outcomes: [], checklist: [] }));
  if (!result.ok) throw new Error(result.message);
  await transition(sql, id, 'request_changes', { note: 'Change the end card.', user });
  await renderFinished(sql, id, { ok: true, body: 'An old render.', assetIds: [], passId: result.passId });
  expect((await sql`SELECT status FROM threads WHERE id = ${id}`)[0].status).toBe('queued');
  expect((await sql`SELECT status FROM thread_passes WHERE thread_id = ${id}`)[0].status).toBe('superseded');
});

it('rechecks a frame note both when work finishes and when approving', async () => {
  const base = '/api/projects/' + projectId;
  const cut = (await api(env, 'GET', base + '/timeline')).data.review_key;
  const n = await api(env, 'POST', base + '/film-notes', { frame: 0, cut_key: cut, body: 'Start in silence.' });
  const note = base + '/film-notes/' + n.data.id;
  const { id } = (await api(env, 'POST', note + '/thread', { type: 'continuity' })).data;
  const resolve = (resolved: boolean) => api(env, 'PATCH', note, { resolved });
  const first = await runThread(sql, id, async () => {
    await resolve(true);
    return { status: 'ready_for_review', outcomes: [], checklist: [] };
  });
  expect(first).toMatchObject({ ok: true, status: 'idle' });
  await resolve(false);
  const second = await runThread(sql, id, async () => ({ status: 'ready_for_review', outcomes: [], checklist: [] }));
  expect(second).toMatchObject({ ok: true, status: 'ready_for_review' });
  await resolve(true);
  expect(await transition(sql, id, 'approve', { user })).toMatchObject({ ok: false, code: 'stale_frame_note' });
});

it('withdraws a pending script approval when the creator requests more changes', async () => {
  const id = await start();
  await runThread(sql, id, async () => ({ status: 'ready_for_review', outcomes: [], checklist: [] }));
  const card = await api(env, 'POST', '/api/threads/' + id + '/script-review');
  expect(card.data.id).toBeTruthy();
  await followUp(sql, id, { body: 'Make the opening shorter.', userId: user.id, via: 'project_chat' });
  const [row] = await sql`SELECT status FROM decisions WHERE id = ${card.data.id}`;
  expect(row.status).toBe('withdrawn');
});

it('ties approvals to the requested pass even when a newer one is already ready', async () => {
  const id = await start();
  const run = () => runThread(sql, id, async () => ({ status: 'ready_for_review', outcomes: [], checklist: [] }));
  const first = await run();
  const second = await run();
  if (!first.ok || !second.ok) throw new Error('Expected two ready passes');
  expect(await transition(sql, id, 'approve', { user, expectedPassId: first.passId })).toMatchObject({ ok: false, code: 'stale_review' });
  expect(await transition(sql, id, 'approve', { user, expectedPassId: second.passId })).toMatchObject({ ok: true, status: 'resolved' });
  const [approval] = await sql`SELECT author_user_id, data FROM thread_events WHERE thread_id = ${id} AND data->>'action' = 'approve'`;
  expect(approval).toMatchObject({ author_user_id: user.id, data: { pass_id: second.passId } });
});

it('scopes image work to the original scene and sends both pinned and follow-up direction', async () => {
  await sql`INSERT INTO coordinator_messages (project_id, author_kind, author_user_id, body, pinned_at, pinned_by)
    VALUES (${projectId}, 'user', ${user.id}, 'Keep the boat hidden.', now(), ${user.id})`;
  const id = await start('storyboard');
  await followUp(sql, id, { body: 'Use the watercolour palette from scene 2.', via: 'thread', userId: user.id });
  expect((await api(env, 'POST', '/api/threads/' + id + '/run')).data.status).toBe('ready_for_review');
  const jobs = await sql`SELECT j.request, sc.number FROM jobs j JOIN shots sh ON sh.id = j.shot_id
    JOIN scenes sc ON sc.id = sh.scene_id WHERE j.thread_id = ${id}`;
  expect(jobs.length).toBeGreaterThan(0);
  for (const job of jobs) {
    expect(job.number).toBe(1);
    expect(job.request.prompt).toContain('Keep the boat hidden.');
    expect(job.request.prompt).toContain('Use the watercolour palette from scene 2.');
  }
  const run = () => api(env, 'POST', '/api/threads/' + id + '/run');
  await followUp(sql, id, { body: 'More rain.', via: 'project_chat', userId: user.id });
  expect((await run()).data.status).toBe('idle');
  await followUp(sql, id, { body: 'Revise shot 1.2 only.', via: 'project_chat', userId: user.id });
  const revised = await run();
  expect(revised.data.status).toBe('ready_for_review');
  expect(revised.data.outcomes).toHaveLength(1);
  const [job] = await sql`SELECT request FROM jobs WHERE id = ${revised.data.outcomes[0].jobId}`;
  expect(job.request.label).toBe('1.2');
  expect(job.request.prompt).toContain('More rain.');
  expect((await run()).data.outcomes).toHaveLength(0);
});

it('does not narrate a direction or spend on speech before the creator can apply it', async () => {
  const id = await start('voice');
  await followUp(sql, id, { body: 'Use my voice instead.', via: 'thread', userId: user.id });
  const run = () => api(env, 'POST', '/api/threads/' + id + '/run');
  expect((await run()).data.status).toBe('idle');
  expect(await sql`SELECT id FROM jobs WHERE thread_id = ${id}`).toHaveLength(0);
  expect((await run()).data.status).toBe('ready_for_review');
  const jobs = await sql`SELECT request FROM jobs WHERE thread_id = ${id}`;
  expect(jobs.length).toBeGreaterThan(0);
  for (const job of jobs) expect(job.request.text).not.toContain('Use my voice instead.');
});
