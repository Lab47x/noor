// Sound design per scene: the timeline (narration sets the clock, shots hold three seconds, effects land on their
// lines), ambience beds and cue effects made again or imported, choosing between versions, and saved levels.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { layoutScene, type LineIn, type SceneIn, type ShotIn } from '../src/api/timeline';
import { DEFAULT_LEVELS, TIMING, WORDS_PER_MINUTE, levelsOf } from '../src/shared/timeline';
import { api, db, makeEnv, resetDb } from './helpers';
import { MP3 } from './fakes';

const line = (id: string, ord: number, kind: string, text: string, o: Partial<LineIn> = {}): LineIn =>
  ({ id, ord, kind, text, speaker: '', source_ref: kind === 'recitation' ? '18:25' : '', mix: null, asset_id: null, asset_ms: null, license: null, credit: null, ...o });
const shot = (id: string, number: string, line_ids: string[], o: Partial<ShotIn> = {}): ShotIn =>
  ({ id, number, line_ids, description: '', move: 'push', keyframe_asset_id: null, playing: null, ...o });
const scene: SceneIn = { id: 's1', number: 1, title: 'Morning rush', slug: 'INT. CAFÉ', ambience: 'chatter', mix: null, bed: { id: 'bed', duration_ms: 30000, license: 'generated', credit: null } };

describe('laying out a scene', () => {
  it('narration sets the clock: voiced lengths, then estimates, with air between lines', () => {
    const lines = [line('a', 10, 'narration', 'The café opens at seven.', { asset_id: 'v1', asset_ms: 2000 }), line('b', 20, 'narration', 'one two three four five six seven eight nine ten eleven twelve')];
    const out = layoutScene(scene, lines, [shot('x', '1.1', ['a', 'b'])], DEFAULT_LEVELS);
    expect(out.lines.map(l => [l.id, l.start_ms, l.estimated])).toEqual([['a', TIMING.leadIn, false], ['b', TIMING.leadIn + 2000 + TIMING.air, true]]);
    const b = out.lines[1];
    expect(b.duration_ms).toBe(Math.round((12 / WORDS_PER_MINUTE) * 60000));
    expect(out.duration_ms).toBe(b.start_ms + b.duration_ms + TIMING.air + TIMING.tail);
    expect(out.speech).toEqual(out.lines.map(l => [l.start_ms, l.start_ms + l.duration_ms]));
    expect(out.missing).toMatchObject({ voice: 1, bed: false, images: 1 });
    expect(out.bed).toMatchObject({ asset_id: 'bed', gain_db: DEFAULT_LEVELS.ambience });
  });

  it('a shot without lines holds three seconds, and lines not in any shot go with the line before them', () => {
    const lines = [line('a', 10, 'narration', 'Short.', { asset_id: 'v', asset_ms: 1000 }), line('added', 15, 'narration', 'Added by hand.', { asset_id: 'v2', asset_ms: 1000 })];
    const out = layoutScene(scene, lines, [shot('est', '1.1', [], { playing: 'img' }), shot('two', '1.2', ['a'], { keyframe_asset_id: 'kf' })], DEFAULT_LEVELS);
    expect(out.shots.map(s => [s.number, s.start_ms])).toEqual([['1.1', 0], ['1.2', TIMING.minShot]]);
    expect(out.shots[0]).toMatchObject({ duration_ms: TIMING.minShot, asset_id: 'img', picked: false });
    expect(out.lines.map(l => l.start_ms)).toEqual([TIMING.minShot, TIMING.minShot + 1000 + TIMING.air]);
    // The last shot holds to the end of the scene.
    expect(out.shots[1].start_ms + out.shots[1].duration_ms).toBe(out.duration_ms);
    expect(out.missing.images).toBe(0);
  });

  it('a sound cue plays when the next line starts, moved by its offset, at the effects level plus its own', () => {
    const lines = [
      line('a', 10, 'narration', 'The door opens.', { asset_id: 'v', asset_ms: 1500 }),
      line('cue', 20, 'sfx_cue', 'Door bell', { asset_id: 'bell', asset_ms: 1200, mix: { offset_ms: -300, gain_db: 4 }, license: 'licensed_import', credit: 'Bell, CC0' }),
      line('b', 30, 'dialogue', 'One flat white, please.', { asset_id: 'v2', asset_ms: 1800, speaker: 'Maya' }),
      line('end', 40, 'sfx_cue', 'Cup on saucer'),
    ];
    const out = layoutScene(scene, lines, [shot('x', '1.1', ['a', 'cue', 'b', 'end'])], DEFAULT_LEVELS);
    const b = out.lines.find(l => l.id === 'b')!;
    expect(out.effects[0]).toMatchObject({ line_id: 'cue', start_ms: b.start_ms - 300, gain_db: DEFAULT_LEVELS.effects + 4, imported: true, credit: 'Bell, CC0' });
    // A cue after the last line plays as that line ends; it has no sound yet.
    expect(out.effects[1]).toMatchObject({ line_id: 'end', start_ms: b.start_ms + b.duration_ms, asset_id: null });
    expect(out.missing.effects).toBe(1);
    expect(out.lines.map(l => l.id)).toEqual(['a', 'b']);
  });

  it('a recitation line without a recording holds eight seconds of quiet and is counted as missing', () => {
    const out = layoutScene({ ...scene, bed: null }, [line('r', 10, 'recitation', '')], [], DEFAULT_LEVELS);
    expect(out.lines[0]).toMatchObject({ kind: 'recitation', start_ms: TIMING.leadIn, duration_ms: TIMING.recitationFallback, asset_id: null });
    expect(out.missing).toMatchObject({ recitation: 1, bed: true });
    expect(out.bed).toBeNull();
  });

  it('where the project asks for silence, nothing else sounds under a recitation line, with quiet either side', () => {
    const lines = [line('a', 10, 'narration', 'Then they said.', { asset_id: 'v', asset_ms: 1000 }), line('r', 20, 'recitation', '', { asset_id: 'rec', asset_ms: 5000 })];
    expect(layoutScene(scene, lines, [], DEFAULT_LEVELS).hush).toEqual([]);
    const out = layoutScene(scene, lines, [], DEFAULT_LEVELS, { quietRecitation: true });
    const r = out.lines[1];
    expect(out.hush).toEqual([[r.start_ms - TIMING.recitationQuiet, r.start_ms + 5000 + TIMING.recitationQuiet]]);
    expect(out.speech).toHaveLength(2);
  });

  it('a sound cue after the last line keeps the scene open until it ends', () => {
    const out = layoutScene(scene, [line('a', 10, 'narration', 'The last customer leaves.', { asset_id: 'v', asset_ms: 2000 }),
      line('end', 20, 'sfx_cue', 'The door closes', { asset_id: 'door', asset_ms: 4000 })], [], DEFAULT_LEVELS);
    const e = out.effects[0];
    expect(out.duration_ms).toBeGreaterThanOrEqual(e.start_ms + 4000);
    const long = layoutScene(scene, [line('a', 10, 'narration', 'Night.', { asset_id: 'v', asset_ms: 1000 }),
      line('end', 20, 'sfx_cue', 'Rain', { asset_id: 'rain', asset_ms: 60000 })], [], DEFAULT_LEVELS);
    expect(long.duration_ms).toBeLessThanOrEqual(long.effects[0].start_ms + TIMING.maxEffectTail + 300);
  });

  it('levels fall back to the defaults one by one', () => {
    expect(levelsOf(null)).toEqual(DEFAULT_LEVELS);
    expect(levelsOf({ ambience: -14, music: 'loud', duck: 99 })).toEqual({ ...DEFAULT_LEVELS, ambience: -14 });
  });
});

const env = makeEnv();
const sql = db();
let projectId = '';
let cafe: { id: string } = { id: '' };
let cues: { id: string; text: string }[] = [];

const CAFE = `Title: The Corner Café

## Morning rush
INT. CORNER CAFÉ - MORNING
AMBIENCE: Murmured conversation, an espresso machine hissing, cups on saucers, footsteps on tiles.

The café opens at seven.

[SFX: The door bell rings]
MAYA: One flat white, please.

[A cup is set down on a saucer]

## Closing time
EXT. STREET - NIGHT
The last customer leaves.
`;

beforeAll(async () => {
  await resetDb();
  const p = await api(env, 'POST', '/api/workspaces/tidewater/projects', { key: 'SND', name: 'Café sound', mode: 'stills_audio' });
  projectId = p.data.id;
  await api(env, 'POST', `/api/projects/${projectId}/script/import`, { text: CAFE });
  [cafe] = await sql<{ id: string }[]>`SELECT sc.id FROM scenes sc JOIN current_scripts cs ON cs.id = sc.script_id WHERE cs.project_id = ${projectId} AND sc.number = 1`;
  cues = await sql<{ id: string; text: string }[]>`SELECT id, text FROM lines WHERE scene_id = ${cafe.id} AND kind = 'sfx_cue' ORDER BY ord`;
});
afterAll(() => sql.end());

const timeline = (q = '') => api(env, 'GET', `/api/projects/${projectId}/timeline${q}`);
const upload = (o: { source?: string; credit?: string; type?: string }) => {
  const fd = new FormData();
  fd.append('file', new File([MP3], 'cafe.mp3', { type: o.type ?? 'audio/mpeg' }));
  if (o.source) fd.append('source', o.source);
  if (o.credit) fd.append('credit', o.credit);
  fd.append('duration_ms', '12000');
  return fd;
};

describe('the timeline and sound design', () => {
  it('lays the scenes end to end, with what is still missing', async () => {
    const r = await timeline();
    expect(r.status).toBe(200);
    expect(r.data.scenes.map((s: any) => s.number)).toEqual([1, 2]);
    expect(r.data.scenes[1].start_ms).toBe(r.data.scenes[0].duration_ms);
    expect(r.data.duration_ms).toBe(r.data.scenes[0].duration_ms + r.data.scenes[1].duration_ms);
    const one = r.data.scenes[0];
    expect(one.effects.map((e: any) => e.text)).toEqual(cues.map(c => c.text));
    expect(one.missing).toMatchObject({ bed: true, effects: 2, voice: 2 });
    expect(r.data.music).toBeNull();
    const only = await timeline('?scene=2');
    expect(only.data.scenes).toHaveLength(1);
    expect(only.data.scenes[0].start_ms).toBe(one.duration_ms);
    expect((await timeline('?scene=9')).status).toBe(404);
  });

  it('makes a scene’s ambience bed, and making it again plays the new one', async () => {
    const first = await api(env, 'POST', `/api/scenes/${cafe.id}/sound/generate`);
    expect(first.status).toBe(201);
    const [a] = await sql`SELECT scene_id, role, status, license FROM assets WHERE id = ${first.data.assetIds[0]}`;
    expect(a).toMatchObject({ scene_id: cafe.id, role: 'ambience', status: 'selected', license: 'generated' });
    const [job] = await sql`SELECT request FROM jobs WHERE id = ${first.data.jobId}`;
    expect(job.request).toMatchObject({ loop: true, durationMs: 30000 });
    expect(job.request.prompt).toMatch(/espresso machine/);
    const again = await api(env, 'POST', `/api/scenes/${cafe.id}/sound/generate`);
    const t = await timeline('?scene=1');
    expect(t.data.scenes[0].bed.asset_id).toBe(again.data.assetIds[0]);
    expect(t.data.scenes[0].missing.bed).toBe(false);
    const list = await api(env, 'GET', `/api/scenes/${cafe.id}/sounds`);
    expect(list.data.beds.map((b: any) => b.status)).toEqual(['selected', 'candidate']);
    expect(list.data.beds[0].stub).toBe(true);
    // Back to the first one.
    expect((await api(env, 'POST', `/api/assets/${first.data.assetIds[0]}/use`)).status).toBe(200);
    expect((await timeline('?scene=1')).data.scenes[0].bed.asset_id).toBe(first.data.assetIds[0]);
  });

  it('makes the effect for a sound cue; other lines take no effects', async () => {
    const r = await api(env, 'POST', `/api/lines/${cues[0].id}/sound/generate`);
    expect(r.status).toBe(201);
    const [a] = await sql`SELECT line_id, role, status FROM assets WHERE id = ${r.data.assetIds[0]}`;
    expect(a).toMatchObject({ line_id: cues[0].id, role: 'effect', status: 'selected' });
    const t = await timeline('?scene=1');
    expect(t.data.scenes[0].effects[0].asset_id).toBe(r.data.assetIds[0]);
    expect(t.data.scenes[0].missing.effects).toBe(1);
    const [narration] = await sql`SELECT id FROM lines WHERE scene_id = ${cafe.id} AND kind = 'narration' LIMIT 1`;
    expect((await api(env, 'POST', `/api/lines/${narration.id}/sound/generate`)).data.code).toBe('not_a_cue');
    expect((await api(env, 'POST', `/api/lines/${narration.id}/sound`, upload({ source: 'recorded' }))).data.code).toBe('not_a_cue');
  });

  it('imports your own sound: a library sound needs a credit, your own recording does not', async () => {
    const noCredit = await api(env, 'POST', `/api/scenes/${cafe.id}/sound`, upload({ source: 'imported' }));
    expect(noCredit.status).toBe(422);
    expect(noCredit.data.code).toBe('needs_credit');
    expect((await api(env, 'POST', `/api/scenes/${cafe.id}/sound`, upload({ source: 'imported', credit: 'x', type: 'text/plain' }))).status).toBe(422);
    const lib = await api(env, 'POST', `/api/scenes/${cafe.id}/sound`, upload({ source: 'imported', credit: 'Café room tone, Freesound, CC0' }));
    expect(lib.status).toBe(201);
    expect(lib.data.license).toBe('licensed_import');
    let t = await timeline('?scene=1');
    expect(t.data.scenes[0].bed).toMatchObject({ asset_id: lib.data.id, imported: true, credit: 'Café room tone, Freesound, CC0', duration_ms: 12000 });
    const mine = await api(env, 'POST', `/api/lines/${cues[1].id}/sound`, upload({ source: 'recorded' }));
    expect(mine.data.license).toBe('user_recording');
    const [a] = await sql`SELECT license_credit, role, status FROM assets WHERE id = ${mine.data.id}`;
    expect(a).toMatchObject({ role: 'effect', status: 'selected' });
    expect(a.license_credit).toMatch(/^Recorded by /);
    t = await timeline('?scene=1');
    expect(t.data.scenes[0].missing.effects).toBe(0);
    // Set aside: the imported bed stops playing and the generated one plays again.
    expect((await api(env, 'POST', `/api/assets/${lib.data.id}/set-aside`)).status).toBe(200);
    t = await timeline('?scene=1');
    expect(t.data.scenes[0].bed.imported).toBe(false);
  });

  it('saves levels for the project, a scene’s ambience level, and a cue’s level and start', async () => {
    const lv = await api(env, 'PUT', `/api/projects/${projectId}/timeline/levels`, { levels: { ambience: -14, duck: 10 } });
    expect(lv.status).toBe(200);
    expect(lv.data.levels).toEqual({ ...DEFAULT_LEVELS, ambience: -14, duck: 10 });
    expect((await api(env, 'PUT', `/api/projects/${projectId}/timeline/levels`, { levels: { ambience: -90 } })).status).toBe(422);
    // A later change to one level keeps the others as saved.
    expect((await api(env, 'PUT', `/api/projects/${projectId}/timeline/levels`, { levels: { effects: -8 } })).data.levels).toMatchObject({ ambience: -14, duck: 10 });
    expect((await api(env, 'PUT', `/api/projects/${projectId}/timeline/levels`, { levels: { ambience: -2 } }, 'maryam@example.com')).status).toBe(403);
    expect((await api(env, 'PATCH', `/api/scenes/${cafe.id}/mix`, { ambience_db: 3 })).status).toBe(200);
    expect((await api(env, 'PATCH', `/api/lines/${cues[0].id}/mix`, { gain_db: -4, offset_ms: -250 })).status).toBe(200);
    const t = await timeline('?scene=1');
    const sc = t.data.scenes[0];
    expect(t.data.levels).toMatchObject({ ambience: -14, duck: 10 });
    expect(sc.ambience_db).toBe(3);
    expect(sc.bed.gain_db).toBe(-11);
    const next = sc.lines.find((l: any) => l.kind === 'dialogue');
    expect(sc.effects[0]).toMatchObject({ gain_db: DEFAULT_LEVELS.effects - 4, offset_ms: -250, start_ms: next.start_ms - 250 });
    const [row] = await sql`SELECT version FROM timelines WHERE project_id = ${projectId}`;
    expect(row.version).toBe(3);
  });

  it('voiced lines set the clock, and sound design still works on a locked script', async () => {
    const [n] = await sql<{ id: string }[]>`SELECT id FROM lines WHERE scene_id = ${cafe.id} AND kind = 'narration' ORDER BY ord LIMIT 1`;
    const v = await api(env, 'POST', '/api/jobs', { project_id: projectId, capability: 'speech', line_id: n.id, request: { text: 'The café opens at seven.', wordsPerMinute: 60 } });
    expect(v.status).toBe(201);
    const [a] = await sql`SELECT duration_ms FROM assets WHERE id = ${v.data.assetIds[0]}`;
    const t = await timeline('?scene=1');
    const l = t.data.scenes[0].lines.find((x: any) => x.id === n.id);
    expect(l).toMatchObject({ asset_id: v.data.assetIds[0], duration_ms: a.duration_ms, estimated: false });
    const [u] = await sql`SELECT id FROM users WHERE email = 'abu@example.com'`;
    await sql`UPDATE scripts SET status = 'locked', locked_at = now(), locked_by_user_id = ${u.id} WHERE project_id = ${projectId}`;
    expect((await api(env, 'PATCH', `/api/scenes/${cafe.id}/mix`, { ambience_db: 0 })).status).toBe(200);
    expect((await api(env, 'POST', `/api/lines/${cues[0].id}/sound/generate`)).status).toBe(201);
  });
});

describe('music', () => {
  it('a project set to imported tracks only never plays a generated track', async () => {
    const [p] = await sql<{ workspace_id: string }[]>`SELECT workspace_id FROM projects WHERE id = ${projectId}`;
    await sql`UPDATE projects SET rule_overrides = rule_overrides || '{"music": "generated"}'::jsonb WHERE id = ${projectId}`;
    const [made] = await sql<{ id: string }[]>`INSERT INTO assets (workspace_id, project_id, kind, role, license, status, duration_ms)
      VALUES (${p.workspace_id}, ${projectId}, 'audio_music', 'music', 'generated', 'selected', 60000) RETURNING id`;
    expect((await timeline()).data.music).toMatchObject({ asset_id: made.id });
    await sql`UPDATE projects SET rule_overrides = rule_overrides || '{"music": "imported"}'::jsonb WHERE id = ${projectId}`;
    expect((await timeline()).data.music).toBeNull();
    const [mine] = await sql<{ id: string }[]>`INSERT INTO assets (workspace_id, project_id, kind, role, license, license_credit, status, duration_ms)
      VALUES (${p.workspace_id}, ${projectId}, 'audio_music', 'music', 'licensed_import', 'Oud loop, CC0', 'candidate', 60000) RETURNING id`;
    expect((await timeline()).data.music).toMatchObject({ asset_id: mine.id, credit: 'Oud loop, CC0' });
    await sql`UPDATE projects SET rule_overrides = rule_overrides - 'music' WHERE id = ${projectId}`;
  });
});
