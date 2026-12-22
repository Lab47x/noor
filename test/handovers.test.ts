import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import type { Sql } from '../src/api/context';
import type { HandoverState, Review, Stage } from '../src/shared/handovers';
import { api, db, makeEnv, MemoryBucket, resetDb } from './helpers';

const sql = db(), media = new MemoryBucket(), env = makeEnv({ SQL: sql as Sql, MEDIA: media });
const viewer = 'maryam@example.com';
let id: string, path: string;
beforeAll(async () => {
  await resetDb();
  [{ id }] = await sql`SELECT id FROM projects WHERE key = 'LHK'`;
  path = '/api/projects/' + id + '/handovers';
  await sql`UPDATE scripts SET status = 'locked', locked_at = now(),
    locked_by_user_id = (SELECT id FROM users WHERE email = 'abu@example.com') WHERE project_id = ${id}`;
  await sql`INSERT INTO shots (project_id, scene_id, number, duration_ms)
    SELECT ${id}, sc.id, '2.1', 7000 FROM scenes sc JOIN current_scripts s ON s.id = sc.script_id
    WHERE s.project_id = ${id} AND sc.number = 2`;
  await sql`WITH picked AS (
    INSERT INTO assets (workspace_id, project_id, shot_id, kind, role, r2_key, mime_type, status, license)
    SELECT p.workspace_id, p.id, sh.id, 'image', 'keyframe', sh.number || '.svg', 'image/svg+xml', 'selected', 'generated'
    FROM projects p JOIN shots sh ON sh.project_id = p.id WHERE p.id = ${id}
    RETURNING id, shot_id
  ) UPDATE shots SET keyframe_asset_id = picked.id FROM picked WHERE shots.id = picked.shot_id`;
});
beforeEach(async () => {
  for (const key of ['1.1.svg', '1.2.svg', '2.1.svg']) await media.put(key, '<svg/>');
  await sql`DELETE FROM film_handovers WHERE project_id = ${id}`;
  await sql`DELETE FROM film_timing_revisions WHERE script_id IN (SELECT id FROM scripts WHERE project_id = ${id})`;
  await sql`UPDATE projects SET status = 'scripting' WHERE id = ${id}`;
  await sql`UPDATE shots SET prompt = 'Storm' WHERE project_id = ${id} AND number = '2.1'`;
});
afterAll(() => sql.end());

async function summary(user?: string): Promise<HandoverState> {
  const result = await api(env, 'GET', path, undefined, user);
  expect(result.status).toBe(200);
  return result.data;
}

async function submit(stage: Stage): Promise<Review> {
  const { key, blockers } = (await summary()).stages[stage];
  expect(blockers).toEqual([]);
  const result = await api(env, 'POST', path, { stage, key });
  expect(result.status).toBe(201);
  return result.data;
}

const decide = (review: Review, action: string, note = '', user?: string) =>
  api(env, 'POST', path + '/' + review.id + '/decision', { action, note, acknowledge_warnings: true }, user);
async function approve(stage: Stage) {
  const review = await submit(stage);
  expect((await decide(review, 'approve', 'Keep these choices.')).status).toBe(200);
  return review;
}

it('requires an editor, an approved parent, explicit warning sign-off and only one answer', async () => {
  const [before] = await sql`SELECT count(*) FROM jobs`;
  const state = await summary(viewer);
  expect(state).toMatchObject({ current_stage: 'storyboard', can_edit: false, script_status: 'locked', script_version: 2 });
  const body = { stage: 'storyboard', key: state.stages.storyboard.key };
  expect((await api(env, 'POST', path, body, viewer)).status).toBe(403);
  expect((await api(env, 'POST', path, { stage: 'prototype', key: state.stages.prototype.key })).status).toBe(409);
  const board = await submit('storyboard');
  expect((await api(env, 'POST', path, body)).data.id).toBe(board.id);
  expect((await decide(board, 'approve', '', viewer)).status).toBe(403);
  const detail = await api(env, 'GET', path + '/' + board.id, undefined, viewer);
  expect(detail.data.warnings.length).toBeGreaterThan(0);
  expect((await api(env, 'POST', path + '/' + board.id + '/decision', { action: 'approve' })).status).toBe(422);
  const results = await Promise.all([decide(board, 'approve'), decide(board, 'approve')]);
  expect(results.map(r => r.status).sort()).toEqual([200, 409]);
  expect((await summary()).stages.storyboard.approved).toMatchObject({ id: board.id, acknowledged_warnings: true });
  const messages = await sql`SELECT body FROM coordinator_messages WHERE handover_id = ${board.id} ORDER BY id`;
  expect(messages).toHaveLength(2);
  expect(messages.every(m => m.body.includes('No credits spent.'))).toBe(true);
  expect((await sql`SELECT count(*) FROM jobs`)[0]).toEqual(before);
  const [other] = await sql`SELECT id FROM projects WHERE key = 'CAVE'`;
  expect((await api(env, 'GET', '/api/projects/' + other.id + '/handovers/' + board.id)).status).toBe(404);
});

it('checks missing files at submission and approval without losing the pending review', async () => {
  const { key } = (await summary()).stages.storyboard;
  media.store.delete('2.1.svg');
  expect((await api(env, 'POST', path, { stage: 'storyboard', key })).status).toBe(409);
  expect((await summary()).history).toHaveLength(0);
  await media.put('2.1.svg', '<svg/>');
  const board = await submit('storyboard');
  media.store.delete('1.1.svg');
  expect((await decide(board, 'approve')).status).toBe(409);
  expect((await summary()).stages.storyboard.pending?.id).toBe(board.id);
  expect((await decide(board, 'withdraw')).status).toBe(200);
});

it('rejects stale requests and answers and preserves replaced, revised and withdrawn boards', async () => {
  const original = await submit('storyboard');
  await sql`UPDATE shots SET prompt = 'Calm' WHERE project_id = ${id} AND number = '2.1'`;
  expect((await api(env, 'POST', path, { stage: 'storyboard', key: original.key })).status).toBe(409);
  expect((await decide(original, 'approve')).status).toBe(409);
  const edited = await submit('storyboard');
  const past = (await api(env, 'GET', path + '/' + original.id)).data;
  expect(past.review).toMatchObject({ stale: true, status: 'withdrawn' });
  expect(past.snapshot.shots.at(-1).prompt).toBe('Storm');
  expect(past.changes).toContain('Shot 2.1 changed. The keyframe selection is unchanged.');
  expect((await decide(edited, 'request_changes', '  ')).status).toBe(422);
  expect((await decide(edited, 'request_changes', 'Use a low angle.')).data.status).toBe('changes_requested');
  const last = await submit('storyboard');
  expect(last.version).toBe(3);
  expect((await decide(last, 'withdraw')).data.status).toBe('withdrawn');
  expect((await summary()).history.map(r => r.status)).toEqual(['withdrawn', 'changes_requested', 'withdrawn']);
});

it('retains historical playback and the storyboard on a timing edit, then requires new parent consent', async () => {
  const board = await approve('storyboard');
  const cut = await approve('prototype');
  expect(cut.parent_id).toBe(board.id);
  expect((await summary()).current_stage).toBe('production');
  const timing = '/api/projects/' + id + '/timing';
  const current = (await api(env, 'GET', timing)).data;
  const save = await api(env, 'POST', timing, {
    script_id: current.script_id, expected_revision: null, fps: 24,
    shots: current.shots.map(({ id }: { id: string }) => ({ id, frames: 480 })),
  });
  expect(save.status).toBe(201);
  const edited = await summary();
  expect(edited.current_stage).toBe('prototype');
  expect(edited.stages.storyboard.approved?.id).toBe(board.id);
  const past = (await api(env, 'GET', path + '/' + cut.id)).data;
  expect(past.review).toMatchObject({ stale: true, status: 'approved' });
  expect(past.snapshot.timeline.scenes.at(-1).shots[0].duration_ms).toBe(current.shots.at(-1).duration_ms);
  expect(past.changes).toContain('Shot timing or frame rate changed.');
  const second = await approve('prototype');
  expect((await decide(board, 'reopen')).status).toBe(422);
  expect((await decide(board, 'reopen', 'Reconsider.')).data).toMatchObject({
    status: 'approved', note: 'Keep these choices.', reopen_note: 'Reconsider.', stale: true,
  });
  expect((await summary()).current_stage).toBe('storyboard');
  const replacement = await approve('storyboard');
  const fresh = await summary();
  expect(fresh.current_stage).toBe('prototype');
  expect(fresh.history.find(r => r.id === second.id)?.stale).toBe(true);
  const detail = await api(env, 'GET', path + '/' + second.id);
  expect(detail.data.changes).toContain('The storyboard approval for this cut no longer applies.');
  expect((await submit('prototype')).parent_id).toBe(replacement.id);
});

it('withdraws pending descendants when an editor reopens their parent', async () => {
  const board = await approve('storyboard');
  const child = await submit('prototype');
  expect((await decide(board, 'reopen', 'Adjust the framing.')).status).toBe(200);
  expect((await decide(child, 'approve')).status).toBe(409);
  const state = await summary();
  expect(state.history.find(r => r.id === child.id)).toMatchObject({ stale: true, status: 'withdrawn' });
});

it('keeps both approvals as history when the board changes, even on a delivered project', async () => {
  const [before] = await sql`SELECT count(*) FROM jobs`;
  const board = await approve('storyboard');
  const cut = await approve('prototype');
  await sql`UPDATE projects SET status = 'delivered' WHERE id = ${id}`;
  await sql`UPDATE shots SET prompt = 'Daylight' WHERE project_id = ${id} AND number = '2.1'`;
  const state = await summary();
  expect(state.current_stage).toBe('storyboard');
  expect(state.history.map(r => r.id)).toEqual([cut.id, board.id]);
  expect(state.history.every(r => r.stale && r.status === 'approved')).toBe(true);
  expect((await api(env, 'POST', path, { stage: 'prototype', key: state.stages.prototype.key })).status).toBe(409);
  expect((await sql`SELECT count(*) FROM jobs`)[0]).toEqual(before);
});
