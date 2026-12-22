import { afterAll, beforeAll, expect, it } from 'vitest';
import { api, db, makeEnv, MemoryBucket, resetDb } from './helpers';
import { MP3 } from './fakes';
import { runRender } from '../src/api/render';

const sql = db();
const bucket = new MemoryBucket();
const env = makeEnv({ MEDIA: bucket });

beforeAll(async () => { await resetDb(); });
afterAll(() => sql.end());

async function movie(key: string) {
  const { data: { id } } = await api(env, 'POST', '/api/workspaces/tidewater/projects', { key, name: key, mode: 'stills_audio' });
  const url = '/api/projects/' + id;
  async function read(path: string) {
    const response = await api(env, 'GET', url + path);
    expect(response.status).toBe(200);
    return response.data;
  }
  return {
    id, read,
    async save(text: string) {
      const response = await api(env, 'POST', url + '/script/import', { text, mode: 'layout' });
      expect(response.status).toBe(201);
      return { ...response.data, scenes: (await read('/script')).scenes, boards: await read('/storyboard') };
    },
    async speak(line: { id: string; text: string }) {
      const response = await api(env, 'POST', '/api/jobs', { project_id: id, capability: 'speech', line_id: line.id, request: { text: line.text } });
      expect(response.status).toBe(201);
      return response.data.assetIds[0];
    },
    async draw(shot: { id: string }) {
      const { data: { assetIds } } = await api(env, 'POST', '/api/shots/' + shot.id + '/draw', {});
      expect(assetIds).toHaveLength(2);
      expect((await api(env, 'POST', '/api/shots/' + shot.id + '/keyframe', { asset_id: assetIds[0] })).status).toBe(200);
      return assetIds[0];
    },
  };
}

it('offers only uniquely matched lengths from the previous draft without applying them automatically', async () => {
  const film = await movie('PACE');
  await film.save('## Port\nA bell rings.\n\n## Tower\nA keeper wakes.');
  const first = await film.read('/timing');
  const result = await api(env, 'POST', '/api/projects/' + film.id + '/timing', {
    script_id: first.script_id, expected_revision: null, fps: 24,
    shots: first.shots.map((s: { id: string }, i: number) => ({ id: s.id, frames: 100 + i })),
  });
  expect(result.status).toBe(201);
  await film.save('## Tower\nHe sees lightning.\n\n## Port\nA bell rings.');
  const next = await film.read('/timing');
  expect(next.revisions).toEqual([]);
  expect(next.previous).toEqual({ script_version: 1, version: 1, fps: 24, matched: [{ id: next.shots[1].id, frames: 100 }] });
});

it('keeps selections, files and logical IDs through renumbering, without copying a changed shot or billing again', async () => {
  const film = await movie('KEEP');
  const first = await film.save('## Port\nA bell rings.\n\n## Tower\nA keeper wakes.');
  const original = first.boards[0].shots[0];
  const image = await film.draw(original);
  const voice = await film.speak(first.scenes[0].lines[0]);
  await film.draw(first.boards[1].shots[0]);
  await film.speak(first.scenes[1].lines[0]);
  const files = bucket.store.size;
  const second = await film.save('## Tower\nA keeper sleeps.\n\n## Port\nA bell rings.');
  expect(second.continuity).toEqual({ reused_assets: 3, ambiguous: 0, matched_lines: 1, matched_shots: 1 });
  expect(second.scenes[0].lines[0].voice).toBeNull();
  expect(second.boards[0].shots[0]).toMatchObject({ status: 'planned', candidates: [], keyframe_asset_id: null });
  const shot = second.boards[1].shots[0];
  expect(shot.id).not.toBe(original.id);
  expect(shot).toMatchObject({ logical_id: original.id, number: '2.1', status: 'approved', continuity_state: 'matched' });
  expect(second.scenes[1].lines[0].logical_id).toBe(first.scenes[0].lines[0].id);
  expect(shot.keyframe_asset_id).not.toBe(image);
  expect(second.boards[1].scene_duration_ms).toBe(second.scenes[1].duration_ms);
  for (const [current, old] of [[shot.keyframe_asset_id, image], [second.scenes[1].lines[0].voice.id, voice]]) {
    const [copied] = await sql`SELECT a.*, src.r2_key AS original_key FROM assets a JOIN assets src ON src.id = a.parent_asset_id WHERE a.id = ${current}`;
    expect(copied.reused_from_asset_id).toBe(old);
    expect(copied.r2_key).toBe(copied.original_key);
    expect(copied.provenance).not.toHaveProperty('cost_usd');
    expect(copied.provenance).not.toHaveProperty('job_id');
    expect((await api(env, 'GET', '/api/assets/' + current + '/file')).status).toBe(200);
  }
  const other = shot.candidates.find((c: { id: string }) => c.id !== shot.keyframe_asset_id);
  await api(env, 'POST', '/api/shots/' + shot.id + '/keyframe', { asset_id: other.id });
  const third = await film.save('## Port\nA bell rings.');
  expect(third.boards[0].shots[0].logical_id).toBe(original.id);
  const [chosen] = await sql`SELECT parent_asset_id FROM assets WHERE id = ${third.boards[0].shots[0].keyframe_asset_id}`;
  expect(chosen.parent_asset_id).toBe(other.id);
  const [old] = await sql`SELECT sh.keyframe_asset_id, a.status FROM shots sh JOIN assets a ON a.id = sh.keyframe_asset_id WHERE sh.id = ${original.id}`;
  expect(old).toMatchObject({ keyframe_asset_id: image, status: 'selected' });
  expect(bucket.store.size).toBe(files);
  expect(await film.read('/assets')).toHaveLength(6);
  expect(await sql`SELECT id FROM jobs WHERE project_id = ${film.id}`).toHaveLength(4);
  await expect(sql`DELETE FROM assets WHERE id = ${image}`).rejects.toThrow(/foreign key/);
});

it('flags duplicates on either side and never assigns the same performance by position', async () => {
  const film = await movie('ECHO');
  const first = await film.save('## Pier\nELI: Hello.');
  await film.speak(first.scenes[0].lines[0]);
  const repeated = await film.save('## Pier\nELI: Hello.\nELI: Hello.');
  expect(repeated.continuity.ambiguous).toBe(2);
  for (const line of repeated.scenes[0].lines) {
    expect(line).toMatchObject({ continuity_state: 'ambiguous', voice: null, logical_id: line.id });
  }
  await film.speak(repeated.scenes[0].lines[0]);
  const collapsed = await film.save('## Pier\nELI: Hello.');
  expect(collapsed.continuity.ambiguous).toBe(1);
  expect(collapsed.scenes[0].lines[0].voice).toBeNull();
  const duplicateScene = await film.save('## Pier\nELI: Hello.\n\n## Pier\nELI: Hello.');
  expect(duplicateScene.continuity).toMatchObject({ ambiguous: 2, matched_lines: 0, matched_shots: 0 });
});

it('keeps a licensed recording tied to its exact reference and holds back changed directions', async () => {
  const film = await movie('READ');
  const script = '## Dawn\nELI (softly): Wake up.\nRECITATION (18:25)';
  const first = await film.save(script);
  await film.speak(first.scenes[0].lines[0]);
  const form = new FormData();
  form.set('file', new File([MP3], 'take.mp3', { type: 'audio/mpeg' }));
  form.set('source', 'imported');
  form.set('credit', 'Studio • permitted use');
  const line = first.scenes[0].lines[1];
  expect((await api(env, 'POST', '/api/lines/' + line.id + '/recording', form)).status).toBe(201);
  const revised = await film.save(script.replace('softly', 'louder'));
  expect(revised.scenes[0].lines[0].voice).toBeNull();
  expect(revised.scenes[0].lines[1].recording).toMatchObject({ license: 'licensed_import', credit: 'Studio • permitted use' });
  const changed = await film.save(script.replace('18:25', '18:26'));
  expect(changed.scenes[0].lines[1].recording).toBeNull();
  expect(changed.continuity.reused_assets).toBe(0);
});

it('excludes takes that predate a direction edit in place and retains new takes', async () => {
  const film = await movie('EDIT');
  const first = await film.save('## Pier\nELI: Go.');
  const line = first.scenes[0].lines[0];
  await film.speak(line);
  await film.draw(first.boards[0].shots[0]);
  expect((await api(env, 'PATCH', '/api/lines/' + line.id, { direction: 'hushed' })).status).toBe(200);
  const later = await film.speak(line);
  const next = await film.save('## Pier\nELI (hushed): Go.');
  expect(next.continuity.reused_assets).toBe(1);
  const [voice] = await sql`SELECT parent_asset_id FROM assets WHERE id = ${next.scenes[0].lines[0].voice.id}`;
  expect(voice.parent_asset_id).toBe(later);
  expect(next.boards[0].shots[0]).toMatchObject({ status: 'planned', candidates: [] });
});

it('reuses a selected AI recitation only while permitted and blocks queued footage with the old take', async () => {
  const film = await movie('VOICE');
  const path = '/api/projects/' + film.id;
  const script = '## Reading\nRECITATION (1:1): A sample line.';
  const first = await film.save(script);
  const original = await film.speak(first.scenes[0].lines[0]);
  const revised = await film.save(script);
  const take = revised.scenes[0].lines[0].recording;
  expect(take.license).toBe('generated');
  const [copy] = await sql`SELECT reused_from_asset_id FROM assets WHERE id = ${take.id}`;
  expect(copy.reused_from_asset_id).toBe(original);
  expect(await sql`SELECT id FROM jobs WHERE project_id = ${film.id}`).toHaveLength(1);
  const queued = await api(env, 'POST', path + '/renders', {});
  expect(queued.status).toBe(201);
  await api(env, 'PATCH', path, { rule_overrides: { recitation: 'recorded' } });
  const protectedDraft = await film.save(script);
  const current = protectedDraft.scenes[0].lines[0];
  expect(current.recording).toBeNull();
  expect(protectedDraft.continuity.reused_assets).toBe(0);
  const recording = new FormData();
  recording.set('file', new File([MP3], 'take.mp3', { type: 'audio/mpeg' }));
  expect((await api(env, 'POST', '/api/lines/' + current.id + '/recording', recording)).status).toBe(201);
  expect((await film.read('/readiness')).ready).toBe(true);
  // The database sees a valid new recording, but the pinned plan still contains the old voice.
  await runRender(env, queued.data.id);
  expect((await film.read('/renders')).renders[0]).toMatchObject({
    status: 'blocked', error: expect.stringMatching(/Sound rules changed/),
  });
});

it('checks sound rules again before storing an encode and cleans up temporary output', async () => {
  const film = await movie('VERIFY');
  const path = '/api/projects/' + film.id;
  await film.save('## Port\nAn evening at sea.');
  const queued = await api(env, 'POST', path + '/renders', {});
  expect(queued.status).toBe(201);
  let cleaned = false;
  await runRender({ ...env, RENDERER: {
    async status() { return { ok: true, ffmpeg: null, version: null, encoder: null, message: null }; },
    async render() {
      await api(env, 'PATCH', path, { rule_overrides: { recitation_quiet: true, music: 'none' } });
      return { mp4: 'unused', wav: 'unused', srt: null, encoder: 'mock', loudness_lufs: null, cleanup: async () => { cleaned = true; } };
    },
  } }, queued.data.id);
  expect(cleaned).toBe(true);
  expect((await film.read('/renders')).renders[0]).toMatchObject({
    status: 'blocked', error: expect.stringMatching(/Sound rules changed/),
  });
  expect(await film.read('/assets')).toEqual([]);
});

it('keeps cue timing and mix when an ambience change replaces only the bed', async () => {
  const film = await movie('BEDS');
  const text = '## Pier\nAMBIENCE: Waves\n[SFX: Bell]\nELI: Good morning.';
  const first = await film.save(text);
  const scene = '/api/scenes/' + first.scenes[0].id;
  const cue = '/api/lines/' + first.scenes[0].lines[0].id;
  for (const path of [scene, cue]) expect((await api(env, 'POST', path + '/sound/generate', {})).status).toBe(201);
  await api(env, 'PATCH', scene + '/mix', { ambience_db: -3 });
  await api(env, 'PATCH', cue + '/mix', { offset_ms: 320, gain_db: -2 });
  expect((await film.save(text)).continuity.reused_assets).toBe(2);
  const before = (await film.read('/timeline')).scenes[0];
  expect(before.bed.asset_id).toBeTruthy();
  expect(before.ambience_db).toBe(-3);
  expect((await film.save(text.replace('Waves', 'Wind'))).continuity.reused_assets).toBe(1);
  const after = (await film.read('/timeline')).scenes[0];
  expect(after.bed).toBeNull();
  expect(after.effects[0]).toMatchObject({ cue_gain_db: -2, offset_ms: 320 });
  expect(after.effects[0].asset_id).toBeTruthy();
});
