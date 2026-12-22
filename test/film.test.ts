import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { frameRanges, frameMs, toFrames, type TimingSheet } from '../src/shared/film';
import type { Sql } from '../src/api/context';
import { DEFAULT_LEVELS, type Timeline } from '../src/shared/timeline';
import { layoutScene, type LineIn } from '../src/api/timeline';
import { planRender, shotFrames } from '../src/api/renderPlan';
import { api, db, makeEnv, resetDb } from './helpers';

const project = { id: 'sc', number: 1, title: '', slug: '', ambience: '', mix: null, bed: null };
function timedScene(lengths: number[], lines: LineIn[] = []) {
  const shots = lengths.map((_, i) => ({
    id: String(i), number: String(i + 1), description: '', move: null, keyframe_asset_id: null, playing: null,
    line_ids: lines[i] ? [lines[i].id] : [],
  }));
  return layoutScene(project, lines, shots, DEFAULT_LEVELS,
    { fps: 24, start: 0, frames: new Map(shots.map((s, i) => [s.id, lengths[i]])) });
}

describe('authored picture clock', () => {
  it('trades twelve frames between neighbours without shifting shot five or adding a tail', () => {
    const frames = [5, 4, 6, 4, 5, 5, 4, 5, 7].map(s => s * 24);
    const original = timedScene(frames);
    frames[2] += 12;
    frames[3] -= 12;
    const recut = timedScene(frames);
    expect(recut.shots[4].start_ms).toBe(original.shots[4].start_ms);
    expect(recut.shots[4].start_ms).toBe(frameMs(456, 24));
    expect(recut.duration_ms).toBe(45000);
    expect(frameRanges(toFrames(recut.shots, 24)).at(-1)?.end).toBe(1080);
    const tl: Timeline = { project_id: 'p', language: 'en', fps: 24, music: null, music_allowed: false,
      duration_ms: recut.duration_ms, levels: DEFAULT_LEVELS, crossfade_ms: 0, scenes: [{ ...recut, start_ms: 0 }] };
    expect(shotFrames(planRender(tl, { aspect: '16:9' }))).toEqual(frames);
  });

  it('keeps a 20-frame reaction and lets speech continue over the cut without overlapping the next line', () => {
    const line = (id: string): LineIn => ({ id, ord: Number(id), kind: 'dialogue', text: 'Wait!', speaker: 'M', source_ref: '',
      mix: null, asset_id: 'voice', asset_ms: 1750, license: null, credit: null });
    const scene = timedScene([20, 120], [line('1'), line('2')]);
    expect(scene.shots[1].start_ms).toBe(833);
    expect(scene.lines[1].start_ms).toBeGreaterThan(scene.speech[0][1]);
    expect(scene.overflow_ms).toBeUndefined();
    expect(timedScene([20], [line('1')]).overflow_ms).toBeGreaterThan(1000);
    expect(timedScene([68, 60, 32, 51, 20, 55, 53, 53, 21, 58, 129]).duration_ms).toBe(25000);
  });
});

const sql = db(), env = makeEnv({ SQL: sql as Sql });
let id: string, timing: string, review: string, thread: string;
beforeAll(async () => {
  await resetDb();
  [{ id }] = await sql`SELECT id FROM projects WHERE key = 'LHK'`;
  timing = '/api/projects/' + id + '/timing';
  const t = await api(env, 'GET', '/api/workspaces/tidewater/threads/LHK-3');
  thread = t.data.id;
  review = t.data.decisions[0].id;
});
afterAll(() => sql.end());

it('saves full ordered versions, refuses stale or foreign edits, blocks overflow and restores automatic timing', async () => {
  const read = await api(env, 'GET', timing);
  expect(read.status).toBe(200);
  const sheet: TimingSheet = read.data;
  expect(sheet.shots.length).toBeGreaterThan(0);
  const edit = { script_id: sheet.script_id, expected_revision: null, fps: 25, shots: toFrames(sheet.shots, 25) };
  expect((await api(env, 'POST', timing, edit, 'maryam@example.com')).status).toBe(403);
  expect((await api(env, 'POST', timing, { ...edit, shots: [{ id: sheet.script_id, frames: 20 }] })).status).toBe(422);
  for (const sh of edit.shots) sh.frames = 1;
  const saved = await api(env, 'POST', timing, edit);
  expect(saved.status).toBe(201);
  expect(saved.data.conflicts.length).toBeGreaterThan(0);
  expect((await api(env, 'POST', timing, edit)).status).toBe(409);
  const tl = await api(env, 'GET', '/api/projects/' + id + '/timeline');
  expect(tl.data.fps).toBe(25);
  expect(tl.data.duration_ms).toBe(40 * edit.shots.length);
  expect(() => planRender(tl.data, { aspect: '16:9' })).toThrow('more picture');
  expect((await api(env, 'POST', '/api/projects/' + id + '/renders', {})).status).toBe(409);
  const restored = await api(env, 'POST', timing, { ...edit, expected_revision: saved.data.id, fps: null, shots: [] });
  expect(restored.data.version).toBe(2);
  const after = (await api(env, 'GET', timing)).data;
  expect(after.shots).toEqual(sheet.shots);
  expect(after.revisions[0].parent_id).toBe(saved.data.id);
  expect(after.revisions[1].shots).toEqual(edit.shots);
});

it('pins the cut and rate when a render is queued, even if the editor revises it before the worker runs', async () => {
  const sheet: TimingSheet = (await api(env, 'GET', timing)).data;
  const edit = { script_id: sheet.script_id, expected_revision: sheet.revisions[0]?.id ?? null, fps: 24,
    shots: sheet.shots.map(s => ({ id: s.id, frames: 720 })) };
  const first = await api(env, 'POST', timing, edit);
  expect(first.data.conflicts).toEqual([]);
  const queued = await api(env, 'POST', '/api/projects/' + id + '/renders', {});
  expect(queued.status).toBe(201);
  await api(env, 'POST', timing, { ...edit, expected_revision: first.data.id, fps: 30 });
  const [row] = await sql`SELECT input_plan, timing_revision_id FROM renders WHERE id = ${queued.data.id}`;
  expect(row.timing_revision_id).toBe(first.data.id);
  expect(row.input_plan).toMatchObject({ fps: 24, duration_ms: 30000 * sheet.shots.length });
});

it('binds approval to reviewed words, refreshes a stale card and records one answer even when memory is full', async () => {
  const [line] = await sql`SELECT l.id FROM lines l JOIN scenes sc ON sc.id = l.scene_id
    JOIN current_scripts cs ON cs.id = sc.script_id WHERE cs.project_id = ${id} LIMIT 1`;
  await sql`UPDATE lines SET text = 'Revised line' WHERE id = ${line.id}`;
  const answer = (card: string, user?: string) => api(env, 'POST', '/api/decisions/' + card + '/answer', { option: 0 }, user);
  expect((await answer(review)).data.code).toBe('stale_review');
  const refresh = () => api(env, 'POST', '/api/threads/' + thread + '/script-review');
  const next = (await refresh()).data.id;
  expect(next).toBeTruthy();
  expect(next).not.toBe(review);
  expect((await refresh()).data.id).toBe(next);
  expect((await answer(next, 'maryam@example.com')).status).toBe(403);
  await sql`UPDATE memory_files SET content = repeat('x', 64000) WHERE project_id = ${id} AND path = 'decisions.md'`;
  const answers = await Promise.all([answer(next), answer(next)]);
  expect(answers.map(r => r.status).sort()).toEqual([200, 409]);
  expect(await sql`SELECT id FROM thread_events WHERE data->>'decision_id' = ${next} AND kind = 'decision'`).toHaveLength(1);
  const [script] = await sql`SELECT status FROM current_scripts WHERE project_id = ${id}`;
  expect(script.status).toBe('locked');
});
