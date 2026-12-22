import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Sql } from '../src/api/context';
import { runThread } from '../src/api/threadLifecycle';
import { api, db, makeEnv, resetDb } from './helpers';

const sql = db() as Sql;
const env = makeEnv({ SQL: sql });
let project: string, path: string, cut: string, lastFrame: number;
const body = 'Hold the reaction until the lamp dims.';
beforeAll(async () => {
  await resetDb();
  const [row] = await sql`SELECT id FROM projects WHERE key = 'LHK'`;
  project = '/api/projects/' + row.id;
  path = project + '/film-notes';
  const { data } = await api(env, 'GET', project + '/timeline');
  cut = data.review_key;
  lastFrame = Math.round(data.duration_ms * 30 / 1000) - 1;
});
afterAll(() => sql.end());

it('uses the reviewed picture clock, stores one snapshot and enforces project access', async () => {
  const mark = (frame: number, user?: string) => api(env, 'POST', path, { body, frame, cut_key: cut }, user);
  expect((await mark(0, 'maryam@example.com')).status).toBe(403);
  expect((await mark(0, 'hana@example.com')).status).toBe(404);
  expect((await mark(lastFrame + 1)).status).toBe(422);
  expect((await mark(0)).data).toMatchObject({ shot_number: '1.1', scene_number: 1 });
  expect((await mark(lastFrame)).data).toMatchObject({ shot_number: null, scene_number: 2 });
  expect(await sql`SELECT cut_key FROM film_review_cuts`).toHaveLength(1);
  const result = await api(env, 'GET', path, undefined, 'maryam@example.com');
  expect(result.data.can_edit).toBe(false);
  expect(result.data.notes).toHaveLength(2);
});

it('turns a note into one specialist thread without triggering a job and protects against duplicate runs', async () => {
  const n = await api(env, 'POST', path, { body, frame: 24, cut_key: cut });
  const url = path + '/' + n.data.id;
  const assign = (type = 'revision') => api(env, 'POST', url + '/thread', { type });
  expect((await assign('storyboard')).status).toBe(422);
  const thread = (await assign()).data;
  expect(thread.id).toBeTruthy();
  expect((await assign()).data).toEqual(thread);
  expect((await assign('continuity')).status).toBe(409);
  const jobs = () => sql`SELECT id FROM jobs WHERE thread_id = ${thread.id}`;
  expect(await jobs()).toHaveLength(0);
  const [brief] = await sql`SELECT brief FROM threads WHERE id = ${thread.id}`;
  expect(brief.brief).toContain(body);
  expect(brief.brief).toContain('Frame 24 at 30 fps');
  await api(env, 'PATCH', url, { resolved: true });
  expect((await api(env, 'POST', '/api/threads/' + thread.id + '/run', {})).data.code).toBe('stale_frame_note');
  expect(await jobs()).toHaveLength(0);
  await api(env, 'PATCH', url, { resolved: false });
  const ran = await runThread(sql, thread.id, async t => {
    expect(t.brief).toContain('Shot 1.1');
    const second = await runThread(sql, thread.id, async () => { throw new Error('must not reach a provider'); });
    expect(second).toMatchObject({ ok: false, code: 'run_conflict' });
    return { status: 'ready_for_review', checklist: [], outcomes: [] };
  });
  expect(ran).toMatchObject({ ok: true, status: 'ready_for_review' });
  expect((await api(env, 'POST', '/api/threads/' + thread.id + '/run', {})).status).toBe(200);
  const [job] = await sql`SELECT request FROM jobs WHERE thread_id = ${thread.id}`;
  expect(job.request.prompt).toContain(body);
});

it('preserves old notes but rejects a stale note, handoff or Run after retiming', async () => {
  const before = (await api(env, 'GET', project + '/timeline')).data.review_key;
  const mark = () => api(env, 'POST', path, { body, frame: 0, cut_key: before });
  const assigned = (await mark()).data.id;
  const pending = (await mark()).data.id;
  const assign = (id: string) => api(env, 'POST', path + '/' + id + '/thread', { type: 'continuity' });
  const thread = (await assign(assigned)).data;
  const sheet = (await api(env, 'GET', project + '/timing')).data;
  const changed = await api(env, 'POST', project + '/timing', {
    script_id: sheet.script_id, expected_revision: null, fps: 24,
    shots: sheet.shots.map((s: { id: string }) => ({ id: s.id, frames: 720 })),
  });
  expect(changed.status).toBe(201);
  expect((await mark()).data.code).toBe('stale_cut');
  expect((await assign(pending)).data.code).toBe('stale_cut');
  expect((await api(env, 'POST', '/api/threads/' + thread.id + '/run', {})).data.code).toBe('stale_frame_note');
  expect(await sql`SELECT id FROM jobs WHERE thread_id = ${thread.id}`).toHaveLength(0);
  expect((await api(env, 'GET', path)).data.notes.some((n: { id: string }) => n.id === pending)).toBe(true);
});
