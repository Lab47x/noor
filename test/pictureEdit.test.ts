import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Sql } from '../src/api/context';
import { planRender, shotFrames } from '../src/api/renderPlan';
import { filmPosition, filmSequence } from '../src/shared/filmPlayback';
import { parsePictureEdit, pictureEdit } from '../src/shared/pictureEdit';
import type { Timeline } from '../src/shared/timeline';
import type { TimingSheet } from '../src/shared/film';
import { api, db, makeEnv, resetDb } from './helpers';

const hold = 'Hold this shot half a second longer. Keep the music and the full duration.';
describe('a timing instruction in Play film', () => {
  it('accepts explicit frame counts and quantises durations to the film rate', () => {
    expect(parsePictureEdit(hold, 24)).toBe(12);
    expect(parsePictureEdit('Hold this shot ½s longer', 30)).toBe(15);
    expect(parsePictureEdit('Trim this shot by 8 frames', 24)).toBe(-8);
    expect(parsePictureEdit('Extend the current shot by 0.5 seconds', 25)).toBe(13);
  });
  it('does not treat ambiguous notes or unrelated creative requests as edits', () => {
    expect(parsePictureEdit('Could we hold this shot 3 s longer?', 30)).toBeNull();
    expect(parsePictureEdit('Never hold this shot any longer', 30)).toBeNull();
    expect(parsePictureEdit('Hold this shot until the rain stops', 30)).toBeNull();
    expect(parsePictureEdit('Trim this shot by 2.5 frames', 30)).toEqual(expect.any(String));
    expect(parsePictureEdit('Hold this shot shorter by 3s', 30)).toBeNull();
    expect(parsePictureEdit('Hold this shot 1s longer and change the music', 30)).toBeNull();
  });
});

const sql = db() as Sql, env = makeEnv({ SQL: sql });
let path: string;
beforeAll(async () => {
  await resetDb();
  const [project] = await sql`SELECT id FROM projects WHERE key = 'LHK'`;
  path = '/api/projects/' + project.id;
});
afterAll(() => sql.end());
const read = async (): Promise<Timeline> => (await api(env, 'GET', path + '/timeline')).data;
const sheet = async (): Promise<TimingSheet> => (await api(env, 'GET', path + '/timing')).data;
const accept = (tl: Timeline, body = hold, user?: string) =>
  api(env, 'POST', path + '/timing/picture', { cut_key: tl.review_key, frame: 0, body }, user);

it('targets the selected scene on a film with gaps and a quiet interval', async () => {
  const [project] = await sql`SELECT id FROM projects WHERE key = 'CAVE'`;
  const base = '/api/projects/' + project.id;
  const tl = (await api(env, 'GET', base + '/timeline')).data as Timeline;
  const scene = filmSequence(tl, '16:9').scenes[2];
  const body = { frame: scene.start, body: 'Hold this shot ½s longer', cut_key: tl.review_key };
  const accepted = await api(env, 'POST', base + '/timing/picture', body);
  expect(accepted.status).toBe(201);
  const edited = accepted.data.timeline as Timeline;
  expect(filmSequence(edited, '16:9').scenes[2].shots[0].end).toBe(scene.shots[0].end + 15);
  expect(edited.scenes.map(s => s.hush)).toEqual(tl.scenes.map(s => s.hush));
  expect(edited.duration_ms).toBe(tl.duration_ms);
  expect((await api(env, 'GET', base + '/messages')).data.at(-1).body).toContain('3.1 gains 15 frames');
});

function checkMove(before: Timeline, after: Timeline, shift: number) {
  const plan = (tl: Timeline) => planRender(tl, { aspect: '16:9' });
  const old = plan(before), next = plan(after);
  const lengths = shotFrames(old);
  lengths[0] += shift;
  lengths[1] -= shift;
  expect(shotFrames(next)).toEqual(lengths);
  expect({ ...next, shots: [] }).toEqual({ ...old, shots: [] });
  expect(after.scenes.map(s => ({ ...s, shots: [] }))).toEqual(before.scenes.map(s => ({ ...s, shots: [] })));
}

it('compares the same frame on both cuts, preserving automatic timing, audio and gaps', async () => {
  const tl = await read();
  const current = filmSequence(tl, '16:9');
  const proposal = pictureEdit(tl, 0, hold)!.edit!;
  expect(proposal.preview.review_key).toBeUndefined();
  expect(filmPosition(current, proposal.cut).shot?.number).toBe('1.2');
  expect(filmPosition(filmSequence(proposal.preview, '16:9'), proposal.cut).shot?.number).toBe('1.1');
  expect(pictureEdit(tl, proposal.cut, hold)?.error).toMatch(/another in this scene/);
  expect(pictureEdit(tl, current.frames - 1, hold)?.error).toMatch(/storyboard/);
  expect(pictureEdit(tl, 0, 'Hold this shot 999s longer')?.error).toMatch(/at least one/);
  checkMove(tl, proposal.preview, 15);
  expect((await accept(tl, hold, 'maryam@example.com')).status).toBe(403);
  expect((await accept(tl, 'Try another camera angle')).status).toBe(422);
  const jobs = await sql`SELECT id FROM jobs`;
  const saved = await accept(tl);
  expect(saved.status).toBe(201);
  expect(saved.data.timeline).toEqual(await read());
  checkMove(tl, saved.data.timeline, 15);
  expect((await accept(tl)).data.code).toBe('stale_cut');
  expect((await sheet()).revisions).toHaveLength(1);
  expect(await sql`SELECT id FROM jobs`).toHaveLength(jobs.length);
  const { data } = await api(env, 'GET', path + '/messages');
  expect(data.slice(-2).map((m: { body: string }) => m.body)).toEqual([hold, expect.stringContaining('Timing v1 saved')]);
});

it('rejects mix changes even when the timing revision is unchanged', async () => {
  const tl = await read();
  const levels = { ...tl.levels, effects: -4 };
  await api(env, 'PUT', path + '/timeline/levels', { levels });
  expect((await read()).timing_revision).toBe(tl.timing_revision);
  expect((await accept(tl)).data.code).toBe('stale_cut');
});

it('anchors repeated edits to the original 24 fps sound clock and restores it through Cut timing', async () => {
  const head = await sheet();
  const save = (b: object) => api(env, 'POST', path + '/timing', b);
  const initial = { script_id: head.script_id, expected_revision: head.revisions[0].id, fps: 24,
    shots: head.shots.map(s => ({ id: s.id, frames: 24 * 30 })) };
  expect((await save(initial)).status).toBe(201);
  const tl = await read();
  const first = (await accept(tl)).data.timeline;
  checkMove(tl, first, 12);
  const revision = (await sheet()).revisions[0];
  const second = (await accept(first, 'Trim this shot by 6 frames')).data.timeline;
  checkMove(tl, second, 6);
  const restore = { ...initial, expected_revision: second.timing_revision, restore_revision: revision.id };
  expect((await save(restore)).status).toBe(422);
  expect((await save({ ...restore, shots: revision.shots })).status).toBe(201);
  checkMove(tl, await read(), 12);
});
