import { afterAll, beforeAll, expect, it } from 'vitest';
import { api, db, makeEnv, resetDb } from './helpers';
import type { Sql } from '../src/api/context';
import { memoryForPrompt } from '../src/api/queries';
import { effectiveBrief } from '../src/api/brief';

const sql = db() as Sql;
const env = makeEnv({ SQL: sql });
const viewer = 'maryam@example.com';
let base: string, messages: string, other: string;

beforeAll(async () => {
  await resetDb();
  const [p] = await sql`SELECT id FROM projects WHERE key = 'LHK'`;
  const [q] = await sql`SELECT id FROM projects WHERE key = 'CAVE'`;
  base = '/api/projects/' + p.id;
  other = '/api/projects/' + q.id;
  messages = base + '/messages';
});
afterAll(() => sql.end());

it('routes a reply by ID while two pieces of work share a title and protects project boundaries', async () => {
  const work = { type: 'script', title: 'Opening', brief: 'A quiet start' };
  const first = await api(env, 'POST', base + '/threads', work);
  const second = await api(env, 'POST', base + '/threads', work);
  const before = await sql`SELECT count(*) FROM jobs`;
  const body = { body: 'Hold the reveal until dusk.', thread_id: first.data.id };
  expect((await api(env, 'POST', messages, body, viewer)).status).toBe(403);
  expect((await api(env, 'POST', other + '/messages', body)).status).toBe(404);
  expect((await api(env, 'POST', messages, body)).status).toBe(201);
  const last = (await api(env, 'GET', messages)).data.at(-1);
  expect(last.threads.map((t: {id: string}) => t.id)).toEqual([first.data.id]);
  expect((await effectiveBrief(sql, first.data.id, work.brief)).effective_brief).toContain(body.body);
  expect((await effectiveBrief(sql, second.data.id, work.brief)).effective_brief).toBe(work.brief);
  expect(await sql`SELECT count(*) FROM jobs`).toEqual(before);
});

it('persists a bounded project direction without starting a job, and removes it from future prompts', async () => {
  const body = 'Keep the red buoy out of the opening shot.';
  const before = await sql`SELECT count(*) FROM jobs`;
  const projectId = base.split('/').at(-1)!;
  expect((await api(env, 'POST', messages, { body, pin: true })).status).toBe(201);
  const history = (await api(env, 'GET', messages)).data;
  const note = history.at(-2);
  const toggle = '/' + note.id + '/pin';
  expect(note.pinned_at).toBeTruthy();
  expect(await memoryForPrompt(sql, projectId)).toContain(body);
  expect((await api(env, 'PUT', messages + toggle, { pinned: false }, viewer)).status).toBe(403);
  expect((await api(env, 'PUT', other + '/messages' + toggle, { pinned: false })).status).toBe(404);
  expect((await api(env, 'PUT', messages + '/' + history.at(-1).id + '/pin', { pinned: true })).status).toBe(404);
  expect((await api(env, 'POST', messages, { body: 'x'.repeat(4000), pin: true })).status).toBe(422);
  expect((await api(env, 'PUT', messages + toggle, { pinned: false })).status).toBe(200);
  expect(await memoryForPrompt(sql, projectId)).not.toContain(body);
  expect(await sql`SELECT count(*) FROM jobs`).toEqual(before);
});

it('atomically saves a frame instruction, queues work and links its review to the shared conversation', async () => {
  const timeline = (await api(env, 'GET', base + '/timeline')).data;
  const body = { body: 'Hold on the lamp.', assign: 'revision', frame: 24, cut_key: timeline.review_key };
  const before = (await api(env, 'GET', messages)).data.length;
  expect((await api(env, 'POST', base + '/film-notes', { ...body, cut_key: 'a'.repeat(64) })).status).toBe(409);
  const result = await api(env, 'POST', base + '/film-notes', body);
  expect(result.status).toBe(201);
  const history = (await api(env, 'GET', messages)).data;
  expect(history).toHaveLength(before + 2);
  expect(history.at(-2).body).toContain(body.body);
  expect(history.at(-1).threads[0].id).toBe(result.data.thread.id);
  const work = '/api/threads/' + result.data.thread.id;
  expect((await api(env, 'GET', work)).data.latest_pass).toBeNull();
  expect((await api(env, 'POST', work + '/run')).status).toBe(200);
  expect((await api(env, 'GET', work)).data.latest_pass.revision).toBe(1);
  const receipt = (await api(env, 'GET', messages)).data.at(-1);
  expect(receipt.body).toContain('Ready for review');
  expect(receipt.threads[0].id).toBe(result.data.thread.id);
});
