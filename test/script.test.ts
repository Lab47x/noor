// Script to scenes: reading a script's layout, planning shots, the model's breakdown, importing versions, and
// editing scenes, lines and shots by hand.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LlmRequest, Provider } from '../src/api/providers/types';
import { REFERENCE_NEEDED, parseModelBreakdown, parsePlainScript, planShots, scriptToText, splitSentences } from '../src/api/script';
import { api, db, makeEnv, resetDb } from './helpers';
import { MP3, scriptedProviders } from './fakes';

const CAFE = `Title: The Corner Café

## Morning rush
INT. CORNER CAFÉ - MORNING
AMBIENCE: Murmured conversation, an espresso machine hissing, cups on saucers, footsteps on tiles.

The café opens at seven. By ten past, the line already reaches the door, and the windows are fogged with steam.

[SFX: The door bell rings]
Maya comes in from the rain and shakes out her umbrella.

MAYA (breathless): One flat white, please.
BARISTA: Coming right up.

[A cup is set down on a saucer]

RECITATION (18:25): And they stayed in their cave three hundred years.

## Closing time
EXT. STREET - NIGHT
NARRATOR (softly): The last customer leaves, and the lights go out one by one.
MUSIC: A soft oud enters.
FADE OUT.
`;

describe('reading a script by its layout', () => {
  it('turns the coffee shop script into scenes, ambience, lines and cues', () => {
    const d = parsePlainScript(CAFE, { characters: ['Maya'] });
    expect(d.title).toBe('The Corner Café');
    expect(d.scenes.map(s => [s.title, s.slug, s.time_of_day])).toEqual([
      ['Morning rush', 'INT. CORNER CAFÉ - MORNING', 'morning'],
      ['Closing time', 'EXT. STREET - NIGHT', 'night'],
    ]);
    const [cafe, street] = d.scenes;
    expect(cafe.ambience).toMatch(/^Murmured conversation, an espresso machine/);
    expect(cafe.lines.map(l => l.kind)).toEqual(['narration', 'sfx_cue', 'narration', 'dialogue', 'dialogue', 'sfx_cue', 'recitation']);
    expect(cafe.lines[3]).toMatchObject({ speaker: 'Maya', text: 'One flat white, please.', direction: 'breathless' });
    expect(cafe.lines[5].text).toBe('A cup is set down on a saucer');
    expect(cafe.lines[6]).toMatchObject({ kind: 'recitation', source_ref: '18:25' });
    expect(cafe.characters).toEqual(['Maya', 'Barista']);
    expect(street.lines.map(l => [l.kind, l.direction])).toEqual([['narration', 'softly'], ['music_cue', '']]);
  });

  it('plain paragraphs become narration in one scene; scene headings and screenplay names also work', () => {
    const plain = parsePlainScript('The rain started at noon. Nobody had an umbrella.\n\nBy evening the streets were rivers.');
    expect(plain.scenes).toHaveLength(1);
    expect(plain.scenes[0].lines.map(l => l.text)).toEqual(['The rain started at noon. Nobody had an umbrella.', 'By evening the streets were rivers.']);
    const screenplay = parsePlainScript('Scene 1: The harbour\n\nBoats knock together.\n\nOMAR\n(quietly)\nThe tide is turning.\n\nScene 2 - Home\n\nThe kettle sings.');
    expect(screenplay.scenes.map(s => s.title)).toEqual(['The harbour', 'Home']);
    expect(screenplay.scenes[0].lines[1]).toMatchObject({ kind: 'dialogue', speaker: 'Omar', direction: 'quietly', text: 'The tide is turning.' });
    const md = parsePlainScript('# A Story\n\n## One\n\nFirst.\n\n## Two\n\nSecond.');
    expect(md.title).toBe('A Story');
    expect(md.scenes.map(s => s.title)).toEqual(['One', 'Two']);
  });

  it('a recitation without a reference is kept as one that needs a reference, never as narration', () => {
    const d = parsePlainScript('[RECITATION]\n\nRECITATION 18:9-12: text the creator wrote\n\n[Recitation: Al-Kahf 18:25]');
    expect(d.scenes[0].lines.map(l => [l.kind, l.source_ref, l.text])).toEqual([
      ['recitation', REFERENCE_NEEDED, ''],
      ['recitation', '18:9-12', 'text the creator wrote'],
      ['recitation', 'Al-Kahf 18:25', ''],
    ]);
  });

  it('long paragraphs split at sentence ends', () => {
    const long = Array.from({ length: 12 }, (_, i) => `Sentence number ${i + 1} is here and it is long enough.`).join(' ');
    const parts = splitSentences(long);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every(p => p.length <= 330 && /\.$/.test(p))).toBe(true);
    expect(parts.join(' ')).toBe(long);
  });

  it('a line longer than a sentence can hold keeps every word: split between words, and long speech too', () => {
    const run = Array.from({ length: 900 }, (_, i) => `word${i}`).join(' ');
    const parts = splitSentences(run);
    expect(parts.every(p => p.length <= 320)).toBe(true);
    expect(parts.join(' ')).toBe(run);
    const d = parsePlainScript(`MAYA: ${run}`);
    expect(d.scenes[0].lines.every(l => l.kind === 'dialogue' && l.speaker === 'Maya' && l.text.length <= 4000)).toBe(true);
    expect(d.scenes[0].lines.map(l => l.text).join(' ')).toBe(run);
  });

  it('speakers in any script: capitals where the script has them, known names where it does not', () => {
    const d = parsePlainScript('ÉLISE: Bonjour.\nأحمد: مرحبا\n\nNarration here: with a colon.\n', { characters: ['أحمد'] });
    expect(d.scenes[0].lines.map(l => [l.kind, l.speaker, l.text])).toEqual([
      ['dialogue', 'Élise', 'Bonjour.'], ['dialogue', 'أحمد', 'مرحبا'], ['narration', '', 'Narration here: with a colon.']]);
    const text = scriptToText({ title: 'T', logline: '' }, [{ number: 1, title: 'One', slug: '', ambience: '', lines: d.scenes[0].lines }]);
    expect(parsePlainScript(text, { characters: ['أحمد'] }).scenes[0].lines).toEqual(d.scenes[0].lines);
  });

  it('writing a script back as text and reading it again keeps every line', () => {
    const d = parsePlainScript(CAFE);
    const text = scriptToText(d, d.scenes.map((s, i) => ({ number: i + 1, ...s })));
    const again = parsePlainScript(text);
    expect(again.title).toBe(d.title);
    expect(again.scenes.map(s => ({ t: s.title, slug: s.slug, amb: s.ambience, lines: s.lines }))).toEqual(d.scenes.map(s => ({ t: s.title, slug: s.slug, amb: s.ambience, lines: s.lines })));
  });
});

describe('planning shots', () => {
  it('opens on the place, keeps each shot to two spoken lines, and covers every line once', () => {
    const [cafe] = parsePlainScript(CAFE).scenes;
    const shots = planShots(cafe, ['Maya']);
    expect(shots[0].camera.size).toBe('wide');
    expect(shots[0].prompt).toMatch(/^INT\. CORNER CAFÉ - MORNING\. Wide establishing shot\./);
    const spoken = (i: number) => ['narration', 'dialogue', 'recitation'].includes(cafe.lines[i].kind);
    for (const s of shots) expect(s.lines.filter(spoken).length).toBeLessThanOrEqual(2);
    expect(shots.flatMap(s => s.lines).sort((a, b) => a - b)).toEqual(cafe.lines.map((_, i) => i));
    expect(shots.find(s => s.lines.includes(3))!.characters).toContain('Maya');
    expect(shots.at(-1)!.description).toMatch(/18:25 is recited/);
  });
});

describe("the model's breakdown", () => {
  it('reads JSON inside prose, names unnamed recitations, and drops shot lines that do not exist', () => {
    const d = parseModelBreakdown(`Here you go:\n${JSON.stringify({
      title: 'Café', scenes: [{ title: 'Morning', ambience: 'Chatter', lines: [
        { kind: 'narration', text: 'It opens at seven.' }, { kind: 'recitation', text: '' }, { kind: 'shout', text: 'Odd kind' },
      ], shots: [{ description: 'The door', prompt: 'A café door', lines: [0, 9] }] }],
    })}\nDone.`);
    expect(d).not.toBeNull();
    expect(d!.scenes[0].lines.map(l => [l.kind, l.source_ref])).toEqual([['narration', ''], ['recitation', REFERENCE_NEEDED], ['narration', '']]);
    expect(d!.scenes[0].shots[0].lines).toEqual([0]);
    expect(parseModelBreakdown('I cannot help with that.')).toBeNull();
    // A line too long to keep makes the answer invalid (the layout is used instead), never a line quietly dropped.
    expect(parseModelBreakdown(JSON.stringify({ title: 't', scenes: [{ lines: [{ kind: 'narration', text: 'x'.repeat(4001) }] }] }))).toBeNull();
    // An empty line goes, and the shots' line numbers follow the lines that stay.
    const gap = parseModelBreakdown(JSON.stringify({ title: 't', scenes: [{ lines: [{ kind: 'narration', text: 'a' }, { kind: 'narration', text: '' }, { kind: 'narration', text: 'c' }],
      shots: [{ description: 'd', lines: [0, 2] }] }] }));
    expect(gap!.scenes[0].lines.map(l => l.text)).toEqual(['a', 'c']);
    expect(gap!.scenes[0].shots[0].lines).toEqual([0, 1]);
    expect(parseModelBreakdown('{"scenes": []}')).toBeNull();
  });
});

// ---- the API

function withModel(answer: (req: LlmRequest) => string) {
  const calls: LlmRequest[] = [];
  const llm: Provider<'llm'> = {
    id: 'anthropic', capability: 'llm', model: 'claude-opus-5-5', estimate: () => 0.01,
    async run(req) {
      calls.push(req);
      return { status: 'succeeded', costUsd: 0.03, outputs: [{ kind: 'subtitle', role: 'text', mime: 'text/plain', ext: 'txt', body: answer(req) }] };
    },
  };
  return { env: makeEnv({ PROVIDERS: scriptedProviders({ llm }) }), calls };
}

const env = makeEnv();
const sql = db();
let cafeId = '';

beforeAll(async () => {
  await resetDb();
  const p = await api(env, 'POST', '/api/workspaces/tidewater/projects', { key: 'CAFE', name: 'The Corner Café', mode: 'stills_audio' });
  cafeId = p.data.id;
});
afterAll(() => sql.end());

const script = () => api(env, 'GET', `/api/projects/${cafeId}/script`);
const storyboard = () => api(env, 'GET', `/api/projects/${cafeId}/storyboard`);

describe('importing a script', () => {
  it('without a model, Noor breaks the script down by its layout and plans the shots', async () => {
    const r = await api(env, 'POST', `/api/projects/${cafeId}/script/import`, { text: CAFE });
    expect(r.status).toBe(201);
    expect(r.data).toMatchObject({ version: 1, scenes: 2, via: 'layout', recitations: 1 });
    const s = await script();
    expect(s.data.script).toMatchObject({ title: 'The Corner Café', status: 'draft', version: 1 });
    expect(s.data.scenes[0].ambience).toMatch(/espresso machine/);
    expect(s.data.scenes[0].lines.map((l: any) => l.kind)).toContain('sfx_cue');
    const sb = await storyboard();
    expect(sb.data[0].shots[0]).toMatchObject({ number: '1.1', status: 'planned' });
    const chat = await api(env, 'GET', `/api/projects/${cafeId}/messages`);
    expect(chat.data.at(-1).body).toMatch(/imported the script as version 1: 2 scenes, \d+ lines and \d+ shots, broken down by its layout\. 1 recitation line needs a voice or a recording\./);
    expect((await api(env, 'POST', `/api/projects/${cafeId}/script/import`, { text: '  ' })).status).toBe(422);
    expect((await api(env, 'POST', `/api/projects/${cafeId}/script/import`, { text: CAFE, mode: 'model' })).data.code).toBe('no_model');
  });

  it('with a model connected, the model breaks it down and the earlier version stays in the history', async () => {
    const { env: m, calls } = withModel(() => JSON.stringify({
      title: 'The Corner Café', logline: 'A morning in a café.',
      scenes: [{ title: 'Morning rush', slug: 'INT. CORNER CAFÉ - MORNING', summary: 'The café fills up.', time_of_day: 'morning',
        ambience: 'Busy café: chatter, espresso machine, cups.', characters: ['Maya'],
        lines: [{ kind: 'narration', text: 'The café opens at seven.' }, { kind: 'sfx_cue', text: 'Door bell' }, { kind: 'dialogue', speaker: 'Maya', text: 'One flat white, please.' }],
        shots: [{ description: 'The café at opening', prompt: 'A small café at 7am, warm light', lines: [0, 1], characters: [], camera: { size: 'wide', move: 'push' } },
                { description: 'Maya orders', prompt: 'A young woman at the counter', lines: [2], characters: ['Maya'], camera: { size: 'medium', move: 'static' } }] }],
    }));
    const r = await api(m, 'POST', `/api/projects/${cafeId}/script/import`, { text: CAFE });
    expect(r.status).toBe(201);
    expect(r.data).toMatchObject({ version: 2, scenes: 1, lines: 3, shots: 2, via: 'model', model: 'claude-opus-5-5' });
    expect(calls[0].system).toMatch(/Keep the creator's words exactly/);
    // A verse from the model's memory would be saved as the creator's script, and could be voiced.
    expect(calls[0].system).toMatch(/never write verse text yourself/);
    const sb = await storyboard();
    expect(sb.data).toHaveLength(1);
    expect(sb.data[0].shots.map((s: any) => s.number)).toEqual(['1.1', '1.2']);
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM shots WHERE project_id = ${cafeId}`;
    expect(n).toBeGreaterThan(2); // version 1's shots are kept with version 1
    const [old] = await sql`SELECT status FROM scripts WHERE project_id = ${cafeId} AND version = 1`;
    expect(old.status).toBe('superseded');
    const ready = await api(env, 'GET', `/api/projects/${cafeId}/readiness`);
    expect(ready.data.shots.total).toBe(2);
  });

  it('falls back to the layout, and says so, when the model answers with something else', async () => {
    const { env: m } = withModel(() => 'Sorry, I would rather write a poem.');
    const r = await api(m, 'POST', `/api/projects/${cafeId}/script/import`, { text: CAFE });
    expect(r.data).toMatchObject({ version: 3, via: 'layout', scenes: 2 });
    expect(r.data.note).toMatch(/could not break the script down .* so Noor used the script's layout/);
  });

  it('a locked script is only replaced when the person says so', async () => {
    const [u] = await sql`SELECT id FROM users WHERE email = 'abu@example.com'`;
    await sql`UPDATE scripts SET status = 'locked', locked_at = now(), locked_by_user_id = ${u.id} WHERE project_id = ${cafeId} AND version = 3`;
    const [line] = await sql`SELECT l.id FROM lines l JOIN scenes sc ON sc.id = l.scene_id JOIN current_scripts cs ON cs.id = sc.script_id WHERE cs.project_id = ${cafeId} LIMIT 1`;
    expect((await api(env, 'PATCH', `/api/lines/${line.id}`, { text: 'Changed' })).data.code).toBe('script_locked');
    const no = await api(env, 'POST', `/api/projects/${cafeId}/script/import`, { text: CAFE });
    expect(no.status).toBe(409);
    expect(no.data.error).toMatch(/Version 3 is locked\. Importing makes version 4/);
    const yes = await api(env, 'POST', `/api/projects/${cafeId}/script/import`, { text: CAFE, replace_locked: true });
    expect(yes.data.version).toBe(4);
    expect((await api(env, 'PATCH', `/api/lines/${line.id}`, { text: 'Changed' })).data.code).toBe('old_version');
    const viewer = await api(env, 'POST', `/api/projects/${cafeId}/script/import`, { text: CAFE }, 'maryam@example.com');
    expect(viewer.status).toBe(403);
  });

  it('gives the script back as text that imports to the same lines', async () => {
    const t = await api(env, 'GET', `/api/projects/${cafeId}/script/text`);
    expect(t.data.version).toBe(4);
    expect(t.data.text).toMatch(/^Title: The Corner Café/);
    expect(t.data.text).toMatch(/AMBIENCE: Murmured conversation/);
    expect(t.data.text).toMatch(/RECITATION \(18:25\): And they stayed/);
    const before = (await script()).data.scenes.map((s: any) => s.lines.map((l: any) => [l.kind, l.text]));
    await api(env, 'POST', `/api/projects/${cafeId}/script/import`, { text: t.data.text });
    const after = (await script()).data.scenes.map((s: any) => s.lines.map((l: any) => [l.kind, l.text]));
    expect(after).toEqual(before);
  });
});

describe('editing by hand', () => {
  const lines = async () => (await script()).data.scenes[0].lines as any[];

  it('edits a line, and narration voiced from the old words is set aside', async () => {
    const run = await api(env, 'POST', `/api/projects/${cafeId}/threads`, { title: 'Narration', type: 'voice' });
    await api(env, 'POST', `/api/threads/${run.data.id}/run`);
    const first = (await lines())[0];
    expect(first.voice).toBeTruthy();
    const r = await api(env, 'PATCH', `/api/lines/${first.id}`, { text: 'The café opens at six.' });
    expect(r.data).toEqual({ ok: true, revoice: true, rerecord: false });
    const now = (await lines())[0];
    expect(now.text).toBe('The café opens at six.');
    expect(now.voice).toBeNull();
    expect((await api(env, 'PATCH', `/api/lines/${first.id}`, { kind: 'recitation', source_ref: '' })).data.code).toBe('needs_reference');
  });

  it('adds a line after another and deletes one, keeping shots in step', async () => {
    const before = await lines();
    const add = await api(env, 'POST', `/api/scenes/${(await script()).data.scenes[0].id}/lines`, { kind: 'sfx_cue', text: 'Steam wand screams', after_id: before[0].id });
    expect(add.status).toBe(201);
    const after = await lines();
    expect(after[1]).toMatchObject({ id: add.data.id, kind: 'sfx_cue', text: 'Steam wand screams' });
    expect(after).toHaveLength(before.length + 1);
    const victim = before[2];
    await sql`UPDATE shots SET line_ids = array_append(line_ids, ${victim.id}::uuid) WHERE scene_id = ${(await script()).data.scenes[0].id}`;
    expect((await api(env, 'DELETE', `/api/lines/${victim.id}`)).status).toBe(200);
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM shots WHERE ${victim.id}::uuid = ANY (line_ids)`;
    expect(n).toBe(0);
    const rec = (await lines()).find(l => l.kind === 'recitation');
    expect(rec).toBeTruthy();
    // Lines can be added at the start of a scene many times without running out of room.
    const sceneId = (await script()).data.scenes[0].id;
    for (let i = 0; i < 6; i++) expect((await api(env, 'POST', `/api/scenes/${sceneId}/lines`, { kind: 'narration', text: `Opening ${i}`, after_id: null })).status).toBe(201);
    expect((await lines()).slice(0, 2).map(l => l.text)).toEqual(['Opening 5', 'Opening 4']);
  });

  it('a scene keeps its ambience, which the sound thread uses for the bed', async () => {
    const sceneId = (await script()).data.scenes[0].id;
    expect((await api(env, 'PATCH', `/api/scenes/${sceneId}`, { ambience: 'Rainy café, low chatter, espresso machine, spoons on cups.' })).status).toBe(200);
    const t = await api(env, 'POST', `/api/projects/${cafeId}/threads`, { title: 'Sound for scene 1', type: 'sound' });
    await api(env, 'POST', `/api/threads/${t.data.id}/run`);
    const [job] = await sql`SELECT request FROM jobs WHERE project_id = ${cafeId} AND capability = 'sfx' AND (request->>'loop')::boolean ORDER BY created_at DESC LIMIT 1`;
    expect(job.request.prompt).toMatch(/Rainy café, low chatter, espresso machine/);
    expect(job.request.durationMs).toBe(30000);
  });

  it('edits a shot prompt and draws it again', async () => {
    const shot = (await storyboard()).data[0].shots[0];
    expect((await api(env, 'PATCH', `/api/shots/${shot.id}`, { prompt: 'A rainy café window at dawn, warm light inside', camera: { move: 'pull' } })).status).toBe(200);
    const d = await api(env, 'POST', `/api/shots/${shot.id}/draw`);
    expect(d.status).toBe(201);
    expect(d.data.assetIds).toHaveLength(2);
    const [row] = await sql`SELECT status, prompt, camera, motion FROM shots WHERE id = ${shot.id}`;
    expect(row).toMatchObject({ status: 'keyframe', prompt: 'A rainy café window at dawn, warm light inside' });
    expect(row.camera.move).toBe('pull');
    expect(row.motion.params.move).toBe('pull');
    const [job] = await sql`SELECT request FROM jobs WHERE shot_id = ${shot.id} ORDER BY created_at DESC LIMIT 1`;
    expect(job.request.prompt).toMatch(/^A rainy café window at dawn/);
  });
});

describe('round trips and recitation', () => {
  it('a speaker in a script without capitals survives Edit as text', async () => {
    const sceneId = (await script()).data.scenes[0].id;
    expect((await api(env, 'POST', `/api/scenes/${sceneId}/lines`, { kind: 'dialogue', speaker: 'أحمد', text: 'مرحبا', after_id: null })).status).toBe(201);
    const t = await api(env, 'GET', `/api/projects/${cafeId}/script/text`);
    expect(t.data.text).toMatch(/أحمد: مرحبا/);
    await api(env, 'POST', `/api/projects/${cafeId}/script/import`, { text: t.data.text, mode: 'layout' });
    const first = (await script()).data.scenes[0].lines[0];
    expect([first.kind, first.speaker_label ?? first.speaker, first.text]).toEqual(['dialogue', 'أحمد', 'مرحبا']);
  });

  it('a recitation recording belongs to its reference: changing the reference needs a new recording', async () => {
    const rec = (await script()).data.scenes.flatMap((s: any) => s.lines).find((l: any) => l.kind === 'recitation');
    const form = new FormData();
    form.set('file', new File([MP3], 'r.mp3', { type: 'audio/mpeg' }));
    form.set('source', 'recorded');
    expect((await api(env, 'POST', `/api/lines/${rec.id}/recording`, form)).status).toBe(201);
    expect((await api(env, 'PATCH', `/api/lines/${rec.id}`, { direction: 'Slowly' })).data.rerecord).toBe(false);
    const r = await api(env, 'PATCH', `/api/lines/${rec.id}`, { source_ref: '18:26' });
    expect(r.data).toMatchObject({ ok: true, rerecord: true });
    const [a] = await sql`SELECT status FROM assets WHERE line_id = ${rec.id} AND kind = 'audio_recitation'`;
    expect(a.status).toBe('candidate');
    const ready = await api(env, 'GET', `/api/projects/${cafeId}`);
    expect(JSON.stringify(ready.data.readiness)).toMatch(/18:26/);
  });

  it('AI voices a recitation line, a recording takes its place, and recordings only sets the AI voice aside', async () => {
    const recited = async () => (await script()).data.scenes.flatMap((s: any) => s.lines).filter((l: any) => l.kind === 'recitation') as any[];
    const readiness = async () => (await api(env, 'GET', `/api/projects/${cafeId}/readiness`)).data;
    const sceneId = (await script()).data.scenes[0].id;
    const add = async (o: object) => (await api(env, 'POST', `/api/scenes/${sceneId}/lines`, { kind: 'recitation', after_id: null, ...o })).data.id as string;
    const spoken = await add({ source_ref: '18:9', text: 'Or did you think the companions of the cave were a wonder?' });
    const wordless = await add({ source_ref: '18:10' });

    // The voice thread voices the line that has words, and says which one has none.
    const t = await api(env, 'POST', `/api/projects/${cafeId}/threads`, { title: 'Voice scene 1', type: 'voice' });
    const run = await api(env, 'POST', `/api/threads/${t.data.id}/run`);
    expect(run.data.outcomes.every((o: any) => o.status === 'succeeded')).toBe(true);
    const [voiced] = await sql`SELECT id, kind, role, status, license FROM assets WHERE line_id = ${spoken}`;
    expect(voiced).toMatchObject({ kind: 'audio_recitation', role: 'recitation', status: 'selected', license: 'generated' });
    expect(await sql`SELECT 1 FROM assets WHERE line_id = ${wordless}`).toHaveLength(0);
    expect(JSON.stringify((await api(env, 'GET', `/api/threads/${t.data.id}`)).data)).toMatch(/18:10/);

    // New words put the old voice aside.
    expect((await api(env, 'PATCH', `/api/lines/${spoken}`, { text: 'Did you think they were a wonder?' })).data).toMatchObject({ revoice: true, rerecord: false });
    expect((await recited()).find(l => l.id === spoken).recording).toBeNull();
    const again = await api(env, 'POST', '/api/jobs', { project_id: cafeId, capability: 'speech', line_id: spoken, request: { text: 'Did you think they were a wonder?' } });
    expect(again.status).toBe(201);
    expect((await recited()).find(l => l.id === spoken).recording).toMatchObject({ id: again.data.assetIds[0] });
    expect((await readiness()).blockers).toEqual([]);

    // Recordings only: the AI voice stays in the library but no longer counts, and the render waits.
    await api(env, 'PATCH', `/api/projects/${cafeId}`, { rule_overrides: { recitation: 'recorded' } });
    expect((await recited()).find(l => l.id === spoken).recording).toBeNull();
    expect((await readiness()).blockers.map((b: any) => b.source_ref)).toContain('18:9');
    await api(env, 'PATCH', `/api/projects/${cafeId}`, { rule_overrides: {} });
    expect((await recited()).find(l => l.id === spoken).recording).toBeTruthy();

    // A person's recording plays instead of the AI voice, and keeps the line from being deleted.
    const form = new FormData();
    form.set('file', new File([MP3], 'r.mp3', { type: 'audio/mpeg' }));
    form.set('source', 'recorded');
    const rec = await api(env, 'POST', `/api/lines/${spoken}/recording`, form);
    expect(rec.status).toBe(201);
    const [now] = await sql`SELECT license FROM assets WHERE line_id = ${spoken} AND status = 'selected'`;
    expect(now.license).toBe('user_recording');
    expect((await api(env, 'DELETE', `/api/lines/${spoken}`)).status).toBe(409);
    expect((await api(env, 'DELETE', `/api/lines/${wordless}`)).status).toBe(200);
  });
});
