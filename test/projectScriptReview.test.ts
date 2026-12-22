import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Sql } from '../src/api/context';
import { api, db, makeEnv, resetDb } from './helpers';

const sql = db();
const env = makeEnv({ SQL: sql as Sql });
beforeAll(async () => { await resetDb(); });
afterAll(() => sql.end());

async function project(key: string, imported = true) {
  const created = await api(env, 'POST', '/api/workspaces/tidewater/projects', { key, name: 'Dawn', mode: 'stills_audio' });
  expect(created.status).toBe(201);
  const id = created.data.id;
  if (imported) {
    const text = 'Title: Dawn\n\n## At the pier\nNARRATOR: A boat leaves at dawn.';
    expect((await api(env, 'POST', '/api/projects/' + id + '/script/import', { text })).status).toBe(201);
  }
  return id as string;
}

const review = (id: string, user?: string) => api(env, 'POST', '/api/projects/' + id + '/script-review', {}, user);
const answer = (id: string, option: number, user?: string) => api(env, 'POST', '/api/decisions/' + id + '/answer', { option }, user);

it('requires editor access, an empty request, and a draft before creating a review thread', async () => {
  const id = await project('EMPTY', false);
  expect((await review(id, 'maryam@example.com')).status).toBe(403);
  expect((await review(id, 'hana@example.com')).status).toBe(404);
  expect((await api(env, 'POST', '/api/projects/' + id + '/script-review', { option: 0 })).status).toBe(422);
  expect((await review(id)).status).toBe(409);
  expect(await sql`SELECT id FROM threads WHERE project_id = ${id}`).toHaveLength(0);
});

it('opens one review for simultaneous requests, spends nothing and accepts one human approval', async () => {
  const id = await project('DAWN');
  const [a, b] = await Promise.all([review(id), review(id)]);
  expect([a.status, b.status]).toEqual([200, 200]);
  expect(b.data).toEqual(a.data);
  expect(a.data.version).toBe(1);
  expect(a.data.snapshot.scenes[0].lines[0].text).toBe('A boat leaves at dawn.');
  expect(a.data.options).toEqual([{ label: 'Lock script', action: 'approve' }, { label: 'Request changes', action: 'revise' }]);
  const threads = await sql`SELECT id, number, type, status FROM threads WHERE project_id = ${id}`;
  expect(threads).toHaveLength(1);
  expect(threads[0]).toMatchObject({ type: 'script', status: 'waiting_on_you' });
  expect(await sql`SELECT id FROM decisions WHERE thread_id = ${threads[0].id}`).toEqual([{ id: a.data.id }]);
  expect(await sql`SELECT refs FROM coordinator_messages WHERE project_id = ${id} AND body LIKE '%0 credits%'`)
    .toEqual([{ refs: ['DAWN-' + threads[0].number] }]);
  expect(await sql`SELECT id FROM jobs WHERE project_id = ${id}`).toHaveLength(0);
  expect(await sql`SELECT id FROM thread_passes WHERE thread_id = ${threads[0].id}`).toHaveLength(0);
  expect((await answer(a.data.id, 0, 'maryam@example.com')).status).toBe(403);
  const answers = await Promise.all([answer(a.data.id, 0), answer(b.data.id, 0)]);
  expect(answers.map(r => r.status).sort()).toEqual([200, 409]);
  expect(await sql`SELECT status FROM current_scripts WHERE project_id = ${id}`).toEqual([{ status: 'locked' }]);
  expect((await review(id)).status).toBe(409);
});

it('cannot lock an edited draft with an earlier snapshot of the same version', async () => {
  const id = await project('EDIT');
  const original = (await review(id)).data;
  const line = original.snapshot.scenes[0].lines[0];
  const text = 'A boat leaves at dusk.';
  expect((await api(env, 'PATCH', '/api/lines/' + line.id, { text })).status).toBe(200);
  expect((await answer(original.id, 0)).data.code).toBe('stale_review');
  const revised = (await review(id)).data;
  expect(revised.id).not.toBe(original.id);
  expect(revised.version).toBe(original.version);
  expect(revised.snapshot.scenes[0].lines[0].text).toBe(text);
  expect((await answer(revised.id, 0)).status).toBe(200);
});

it('reuses a specialist review in its original option order and routes requests for changes to that thread', async () => {
  const [card] = await sql`SELECT d.id, t.id AS thread_id, t.project_id FROM decisions d JOIN threads t ON t.id = d.thread_id
    JOIN projects p ON t.project_id = p.id WHERE p.key = 'LHK' AND d.gate = 'script_lock'`;
  await sql`UPDATE decisions SET options = jsonb_build_array(options->1, options->0) WHERE id = ${card.id}`;
  const result = await review(card.project_id);
  expect(result.data.id).toBe(card.id);
  expect(result.data.options).toEqual([{ label: 'Ask for changes', action: 'revise' }, { label: 'Lock the script', action: 'approve' }]);
  expect((await answer(result.data.id, 0)).status).toBe(200);
  expect(await sql`SELECT status FROM threads WHERE id = ${card.thread_id}`).toEqual([{ status: 'queued' }]);
  const next = await review(card.project_id);
  expect(next.status).toBe(200);
  expect(next.data.id).not.toBe(card.id);
});
