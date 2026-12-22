// Settings, Media providers and the real providers (Gemini and OpenAI images, ElevenLabs narration and sound),
// against local fakes of each company's API. Nothing here reaches the network.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LocalMediaKeys, previewAllowed, readCapped } from '../src/server/media';
import { FileSecretStore } from '../src/server/store';
import { api, db, makeEnv, resetDb } from './helpers';
import { ELEVEN_GOOD, ELEVEN_LIMITED, GEMINI_GOOD, OPENAI_GOOD, fakeMedia, pngOf, type FakeMedia } from './fakes';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'noor-media-'));
let fake: FakeMedia;
const sql = db();

function mediaKeys(o: { dir?: string; secret?: Buffer; openai?: string | null; openaiReady?: Promise<void> } = {}) {
  const dir = o.dir ?? tmp();
  return new LocalMediaKeys({
    stateDir: dir, secrets: new FileSecretStore(path.join(dir, 'secrets.json'), o.secret ?? randomBytes(32)),
    openai: () => ({ key: o.openai ?? null, ok: true }), openaiReady: o.openaiReady,
    baseUrls: { gemini: fake.base, openai: fake.base, elevenlabs: fake.base },
  });
}

let lhk: { id: string; workspace_id: string };
let cave: { id: string; workspace_id: string };

beforeAll(async () => {
  fake = await fakeMedia();
  await resetDb();
  [lhk] = (await sql`SELECT id, workspace_id FROM projects WHERE key = 'LHK'`) as unknown as typeof lhk[];
  [cave] = (await sql`SELECT id, workspace_id FROM projects WHERE key = 'CAVE'`) as unknown as typeof cave[];
});
afterAll(async () => { await fake.close(); await sql.end(); });
beforeEach(() => { fake.seen.length = 0; fake.geminiSays = null; fake.revoked = []; });

describe('media keys on this computer', () => {
  it('checks a Gemini key with Google before sealing it, and reads it back after a restart', async () => {
    const dir = tmp(), secret = randomBytes(32);
    const k = mediaKeys({ dir, secret });
    await expect(k.setKey('gemini_key', 'short')).rejects.toThrow(/does not look like an API key/);
    await expect(k.setKey('gemini_key', 'AIzaSy-wrong-key-0000000000000000000')).rejects.toThrow(/Google did not accept this key.*API key not valid/);
    const st = await k.setKey('gemini_key', GEMINI_GOOD);
    expect(st).toMatchObject({ id: 'gemini_key', provider: 'gemini', state: 'connected', keyHint: GEMINI_GOOD.slice(-4) });
    expect(fake.seen.at(-1)).toMatchObject({ method: 'GET', path: '/v1beta/models?pageSize=1' });
    expect(fs.readFileSync(path.join(dir, 'secrets.json'), 'utf8')).not.toContain(GEMINI_GOOD);
    expect(JSON.stringify(await k.overview())).not.toContain(GEMINI_GOOD);

    const again = mediaKeys({ dir, secret });
    await again.whenReady();
    expect(again.key('gemini_key')).toBe(GEMINI_GOOD);
    await again.removeKey('gemini_key');
    expect(again.key('gemini_key')).toBeNull();
    expect((await again.overview())[0].state).toBe('not_connected');
  });

  it('a key Google later refuses needs attention, and jobs stop using it', async () => {
    const k = mediaKeys();
    await k.setKey('gemini_key', GEMINI_GOOD);
    fake.revoked = [GEMINI_GOOD];
    const st = await k.recheck('gemini_key');
    expect(st.state).toBe('needs_attention');
    expect(st.detail).toMatch(/Google did not accept/);
    expect(k.key('gemini_key')).toBeNull();
  });

  it('reads the ElevenLabs plan, and accepts a key that may only use voices', async () => {
    const k = mediaKeys();
    await expect(k.setKey('elevenlabs_key', 'sk_wrong_eleven_key_000000000000000')).rejects.toThrow(/ElevenLabs did not accept this key/);
    expect((await k.setKey('elevenlabs_key', ELEVEN_GOOD)).detail).toMatch(/Creator plan, 12,000 of 100,000 credits used this month/);
    expect((await k.setKey('elevenlabs_key', ELEVEN_LIMITED)).detail).toMatch(/cannot read the plan/);
  });

  it('lists voices, picks a narration voice by default, and previews only voices from the account', async () => {
    const k = mediaKeys();
    expect(await k.voices()).toEqual([]);
    await k.setKey('elevenlabs_key', ELEVEN_GOOD);
    const voices = await k.voices();
    expect(voices.map(v => v.name)).toEqual(['Omar', 'Amina']);
    expect(JSON.stringify(voices)).not.toContain('preview_url');
    expect(await k.defaultVoice()).toEqual({ id: 'voice_narr', name: 'Amina' });
    const clip = await k.voicePreview('voice_narr');
    expect(clip?.type).toBe('audio/mpeg');
    expect(clip?.body.byteLength).toBeGreaterThan(10);
    expect(await k.voicePreview('voice_plain')).toBeNull();
    expect(await k.voicePreview('not-a-voice')).toBeNull();
  });

  it('fetches a voice preview only from ElevenLabs hosts, and only a short clip', async () => {
    const api_ = 'https://api.elevenlabs.io';
    expect(previewAllowed('https://storage.googleapis.com/eleven-public-prod/premade/voices/x/y.mp3', api_)).toBe(true);
    expect(previewAllowed('https://api.elevenlabs.io/v1/voices/x/preview', api_)).toBe(true);
    expect(previewAllowed('http://127.0.0.1:4545/preview/x.mp3', 'http://127.0.0.1:4545')).toBe(true); // the API's own address
    for (const bad of ['http://storage.googleapis.com/eleven-public-prod/a.mp3', 'https://storage.googleapis.com/other-bucket/a.mp3',
      'http://127.0.0.1:8545/clip', 'https://elevenlabs.io.evil.example/a.mp3', 'https://api.elevenlabs.io:8443/a.mp3',
      'https://user:pw@api.elevenlabs.io/a.mp3', 'file:///etc/hosts', 'not a url']) {
      expect(previewAllowed(bad, api_)).toBe(false);
    }
    expect(await readCapped(new Response(new Uint8Array(20)), 10)).toBeNull();
    expect((await readCapped(new Response(new Uint8Array(8)), 10))?.byteLength).toBe(8);
  });

  it('OpenAI images share the OpenAI key from Settings, Accounts', async () => {
    const k = mediaKeys({ openai: OPENAI_GOOD });
    const openai = (await k.overview()).find(s => s.id === 'openai_key')!;
    expect(openai).toMatchObject({ state: 'connected', keyHint: OPENAI_GOOD.slice(-4) });
    expect(openai.detail).toMatch(/Settings, Accounts/);
    expect(k.key('openai_key')).toBe(OPENAI_GOOD);
  });
});

describe('media providers through the API', () => {
  it('without keys every media job uses a placeholder and says how to fix it', async () => {
    const env = makeEnv({ MEDIA_KEYS: mediaKeys() });
    const r = await api(env, 'GET', '/api/workspaces/tidewater/media');
    expect(r.status).toBe(200);
    expect(r.data.settings).toEqual({ image: 'auto', speech: 'auto', sfx: 'auto', narrator_voice: null, candidates: 2 });
    const image = r.data.providers.find((p: any) => p.capability === 'image');
    expect(image).toMatchObject({ stub: true, reason: expect.stringMatching(/Gemini or OpenAI key in Settings, Media providers/) });
    expect(r.data.models.length).toBeGreaterThan(5);
    const j = await api(env, 'POST', '/api/jobs', { project_id: lhk.id, capability: 'sfx', request: { prompt: 'Rain', durationMs: 3000 } });
    expect(j.status).toBe(201);
    expect(fake.seen).toHaveLength(0);
  });

  it('keys go in through the API and never come back out', async () => {
    const env = makeEnv({ MEDIA_KEYS: mediaKeys() });
    const bad = await api(env, 'PUT', '/api/media/keys/gemini_key', { key: 'AIzaSy-wrong-key-0000000000000000000' });
    expect(bad.status).toBe(422);
    expect(bad.data.error).toMatch(/Google did not accept/);
    const ok = await api(env, 'PUT', '/api/media/keys/gemini_key', { key: GEMINI_GOOD });
    expect(ok.status).toBe(200);
    expect(ok.data.state).toBe('connected');
    const list = await api(env, 'GET', '/api/media/keys');
    expect(list.data.keys.map((k: any) => k.id)).toEqual(['gemini_key', 'elevenlabs_key', 'openai_key']);
    expect(JSON.stringify(list.data)).not.toContain(GEMINI_GOOD);
    const openai = await api(env, 'PUT', '/api/media/keys/openai_key', { key: OPENAI_GOOD });
    expect(openai.status).toBe(404);
    expect(openai.data.error).toMatch(/Settings, Accounts/);
    expect((await api(env, 'DELETE', '/api/media/keys/gemini_key')).status).toBe(200);
    expect((await api(env, 'GET', '/api/media/keys')).data.keys[0].state).toBe('not_connected');
    expect((await api(makeEnv(), 'GET', '/api/media/keys')).status).toBe(501);
  });

  it('a workspace picks its models; only admins change them, and other model settings stay', async () => {
    const env = makeEnv({ MEDIA_KEYS: mediaKeys() });
    await sql`UPDATE workspaces SET default_models = default_models || '{"llm": "kept"}'::jsonb WHERE slug = 'tidewater'`;
    const r = await api(env, 'PUT', '/api/workspaces/tidewater/media', { image: 'openai/gpt-image-2.6-sunburst', candidates: 1 });
    expect(r.status).toBe(200);
    expect(r.data.settings).toMatchObject({ image: 'openai/gpt-image-2.6-sunburst', speech: 'auto', candidates: 1 });
    expect(r.data.providers.find((p: any) => p.capability === 'image').reason).toMatch(/^Add an OpenAI key in Settings, Media providers\.$/);
    const [w] = await sql`SELECT default_models FROM workspaces WHERE slug = 'tidewater'`;
    expect(w.default_models.llm).toBe('kept');
    expect((await api(env, 'PUT', '/api/workspaces/tidewater/media', { image: 'elevenlabs/eleven_v4' })).data.code).toBe('unknown_model');
    expect((await api(env, 'PUT', '/api/workspaces/tidewater/media', { image: 'midjourney/v9' })).status).toBe(422);
    expect((await api(env, 'PUT', '/api/workspaces/tidewater/media', { candidates: 2 }, 'maryam@example.com')).status).toBe(403);
    await api(env, 'PUT', '/api/workspaces/tidewater/media', { image: 'auto', candidates: 2 });
  });

  it('image jobs go to Gemini with the reference images, at the project frame, priced per image', async () => {
    const env = makeEnv({ MEDIA_KEYS: mediaKeys() });
    await api(env, 'PUT', '/api/media/keys/gemini_key', { key: GEMINI_GOOD });
    const refKey = `ws/${lhk.workspace_id}/${lhk.id}/image/ref.png`;
    await env.MEDIA.put(refKey, pngOf(512, 512), { httpMetadata: { contentType: 'image/png' } });
    const [ref] = await sql`
      INSERT INTO assets (workspace_id, project_id, kind, role, r2_key, mime_type, status, license)
      VALUES (${lhk.workspace_id}, ${lhk.id}, 'image', 'character_sheet', ${refKey}, 'image/png', 'selected', 'generated') RETURNING id`;
    fake.seen.length = 0;
    const j = await api(env, 'POST', '/api/jobs', { project_id: lhk.id, capability: 'image',
      request: { prompt: 'The keeper climbs the stairs', count: 2, aspect: '16:9', width: 1920, height: 1080, refs: [ref.id] } });
    expect(j.status).toBe(201);
    expect(j.data.assetIds).toHaveLength(2);
    const calls = fake.seen.filter(s => s.path === '/v1beta/interactions');
    expect(calls).toHaveLength(2);
    expect(calls[0].headers['api-revision']).toBe('2026-05-20');
    const body = JSON.parse(calls[0].body);
    expect(body).toMatchObject({ model: 'gemini-nano-banana-2.1', response_format: { type: 'image', aspect_ratio: '16:9', image_size: '2K' } });
    expect(body.input.map((i: any) => i.type)).toEqual(['text', 'image']);
    const assets = await sql`SELECT width, height, mime_type, provenance FROM assets WHERE id = ANY (${j.data.assetIds}::uuid[])`;
    expect(assets[0]).toMatchObject({ width: 1376, height: 768, mime_type: 'image/png' });
    expect(assets[0].provenance).toMatchObject({ provider: 'gemini', model_id: 'gemini-nano-banana-2.1', refs: 1 });
    const [job] = await sql`SELECT cost_usd::float8 AS cost FROM jobs WHERE id = ${j.data.jobId}`;
    expect(job.cost).toBeCloseTo(0.1008, 4);
  });

  it('when Gemini answers in words instead of an image, the job fails with what it said', async () => {
    const env = makeEnv({ MEDIA_KEYS: mediaKeys() });
    await api(env, 'PUT', '/api/media/keys/gemini_key', { key: GEMINI_GOOD });
    fake.geminiSays = 'I cannot draw that scene.';
    const j = await api(env, 'POST', '/api/jobs', { project_id: lhk.id, capability: 'image', request: { prompt: 'Something', count: 1 } });
    expect(j.status).toBe(502);
    expect(j.data.error).toMatch(/Gemini made no image\. It said: I cannot draw that scene\./);
  });

  it('a workspace that picks OpenAI gets OpenAI images with the Accounts key', async () => {
    const env = makeEnv({ MEDIA_KEYS: mediaKeys({ openai: OPENAI_GOOD }) });
    await api(env, 'PUT', '/api/workspaces/tidewater/media', { image: 'openai/gpt-image-2.6-flare' });
    const j = await api(env, 'POST', '/api/jobs', { project_id: lhk.id, capability: 'image', request: { prompt: 'Lighthouse at dusk', count: 2, aspect: '16:9' } });
    expect(j.status).toBe(201);
    const call = fake.seen.find(s => s.path === '/v1/images/generations')!;
    expect(JSON.parse(call.body)).toMatchObject({ model: 'gpt-image-2.6-flare', n: 2, size: '1536x1024', quality: 'medium', output_format: 'jpeg' });
    const [a] = await sql`SELECT width, height, mime_type FROM assets WHERE id = ${j.data.assetIds[0]}`;
    expect(a).toMatchObject({ width: 1536, height: 1024, mime_type: 'image/jpeg' });
    await api(env, 'PUT', '/api/workspaces/tidewater/media', { image: 'auto' });
  });

  it('a storyboard thread draws the workspace number of candidates with the real provider', async () => {
    const env = makeEnv({ MEDIA_KEYS: mediaKeys() });
    await api(env, 'PUT', '/api/media/keys/gemini_key', { key: GEMINI_GOOD });
    const t = await api(env, 'POST', `/api/projects/${lhk.id}/threads`, { title: 'Keyframes for scene 1', type: 'storyboard' });
    const run = await api(env, 'POST', `/api/threads/${t.data.id}/run`);
    expect(run.data.status).toBe('ready_for_review');
    const shots = run.data.outcomes.length;
    expect(shots).toBeGreaterThan(0);
    expect(fake.seen.filter(s => s.path === '/v1beta/interactions')).toHaveLength(shots * 2);
    const events = await sql`SELECT body FROM thread_events WHERE thread_id = ${t.data.id} ORDER BY id`;
    expect(events.map(e => e.body).join('\n')).toMatch(/Run started with Gemini Nano Banana 2\.1\.[\s\S]*Generating two candidates for shot/);
  });

  it('the first run after launch waits for the stored keys, and names the provider it really uses', async () => {
    const dir = tmp(), secret = randomBytes(32);
    await mediaKeys({ dir, secret }).setKey('gemini_key', GEMINI_GOOD);
    // Launch again: the stored keys load only once Accounts is ready, which here is held back until the run has asked.
    let release!: () => void;
    const env = makeEnv({ MEDIA_KEYS: mediaKeys({ dir, secret, openaiReady: new Promise<void>(r => { release = r; }) }) });
    const t = await api(env, 'POST', `/api/projects/${lhk.id}/threads`, { title: 'Keyframes right after launch', type: 'storyboard' });
    const running = api(env, 'POST', `/api/threads/${t.data.id}/run`);
    setTimeout(release, 50);
    expect((await running).data.status).toBe('ready_for_review');
    const [first] = await sql`SELECT body FROM thread_events WHERE thread_id = ${t.data.id} AND body LIKE 'Run started%' ORDER BY id LIMIT 1`;
    expect(first.body).toBe('Run started with Gemini Nano Banana 2.1.');
  });

  it('narration uses the picked ElevenLabs voice, with the lines around it and word timings', async () => {
    const env = makeEnv({ MEDIA_KEYS: mediaKeys() });
    await api(env, 'PUT', '/api/media/keys/elevenlabs_key', { key: ELEVEN_GOOD });
    const voices = await api(env, 'GET', '/api/media/voices');
    expect(voices.data.voices.map((v: any) => v.id)).toEqual(['voice_plain', 'voice_narr']);
    const preview = await api(env, 'GET', '/api/media/voices/voice_narr/preview');
    expect(preview.status).toBe(200);
    expect(preview.headers.get('content-type')).toBe('audio/mpeg');
    expect((await api(env, 'GET', '/api/media/voices/voice_plain/preview')).status).toBe(404);
    await api(env, 'PUT', '/api/workspaces/tidewater/media', { narrator_voice: { id: 'voice_plain', name: 'Omar' } });

    const t = await api(env, 'POST', `/api/projects/${lhk.id}/threads`, { title: 'Narration', type: 'voice' });
    const run = await api(env, 'POST', `/api/threads/${t.data.id}/run`);
    expect(run.data.outcomes.length).toBeGreaterThan(0);
    expect(run.data.outcomes.every((o: any) => o.status === 'succeeded')).toBe(true);
    const tts = fake.seen.filter(s => s.path.startsWith('/v1/text-to-speech/'));
    expect(tts).toHaveLength(run.data.outcomes.length);
    expect(tts[0].path).toBe('/v1/text-to-speech/voice_plain/with-timestamps?output_format=mp3_44100_128');
    expect(JSON.parse(tts[0].body)).toMatchObject({ model_id: 'eleven_v4' });
    if (tts.length > 1) expect(JSON.parse(tts[1].body).previous_text).toBeTruthy();
    const [a] = await sql`SELECT duration_ms, provenance FROM assets WHERE id = ${run.data.outcomes[0].assetIds[0]}`;
    expect(a.duration_ms).toBeGreaterThan(0);
    expect(a.provenance.voice).toBe('voice_plain');
    expect(a.provenance.timings.length).toBeGreaterThan(0);
    await api(env, 'PUT', '/api/workspaces/tidewater/media', { narrator_voice: null });
  });

  it('a project that takes recordings only never sends recitation to a provider', async () => {
    const env = makeEnv({ MEDIA_KEYS: mediaKeys() });
    await api(env, 'PUT', '/api/media/keys/elevenlabs_key', { key: ELEVEN_GOOD });
    const [line] = await sql`SELECT l.id FROM lines l JOIN scenes sc ON sc.id = l.scene_id JOIN current_scripts cs ON cs.id = sc.script_id
                             WHERE cs.project_id = ${cave.id} AND l.kind = 'recitation' LIMIT 1`;
    fake.seen.length = 0;
    const j = await api(env, 'POST', '/api/jobs', { project_id: cave.id, capability: 'speech', line_id: line.id, request: { text: 'Any text' } });
    expect(j.status).toBe(422);
    expect(j.data.status).toBe('refused');
    expect(fake.seen.filter(s => s.path.startsWith('/v1/text-to-speech/'))).toHaveLength(0);
  });

  it('scene sound: a looping ambience bed for the scene and a spot effect for each sound cue', async () => {
    const env = makeEnv({ MEDIA_KEYS: mediaKeys() });
    await api(env, 'PUT', '/api/media/keys/elevenlabs_key', { key: ELEVEN_GOOD });
    fake.seen.length = 0;
    const t = await api(env, 'POST', `/api/projects/${lhk.id}/threads`, { title: 'Sound for scene 2', type: 'sound' });
    const run = await api(env, 'POST', `/api/threads/${t.data.id}/run`);
    expect(run.data.status).toBe('ready_for_review');
    const calls = fake.seen.filter(s => s.path.startsWith('/v1/sound-generation')).map(s => JSON.parse(s.body));
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ duration_seconds: 30, loop: true, model_id: 'eleven_text_to_sound_v3' });
    expect(calls[0].text).toMatch(/Background ambience of/);
    expect(calls[1]).toMatchObject({ duration_seconds: 4, loop: false });
    expect(calls[1].text).toMatch(/The lamp sputters/);
    const roles = await sql`SELECT role, line_id FROM assets WHERE id = ANY (${run.data.outcomes.flatMap((o: any) => o.assetIds)}::uuid[]) ORDER BY role`;
    expect(roles.map(r => r.role)).toEqual(['ambience', 'effect']);
    expect(roles[1].line_id).toBeTruthy();
  });

  it('/providers names the models a workspace uses', async () => {
    const env = makeEnv({ MEDIA_KEYS: mediaKeys() });
    await api(env, 'PUT', '/api/media/keys/gemini_key', { key: GEMINI_GOOD });
    await api(env, 'PUT', '/api/media/keys/elevenlabs_key', { key: ELEVEN_GOOD });
    const r = await api(env, 'GET', '/api/providers?ws=tidewater');
    const by = (c: string) => r.data.providers.find((p: any) => p.capability === c);
    expect(by('image')).toMatchObject({ provider: 'gemini', label: 'Gemini Nano Banana 2.1', stub: false, reason: null });
    expect(by('speech')).toMatchObject({ provider: 'elevenlabs', label: 'ElevenLabs v4', stub: false });
    expect(by('sfx')).toMatchObject({ provider: 'elevenlabs', label: 'ElevenLabs Sound Effects v3' });
    expect(by('video')).toMatchObject({ stub: true, coming_soon: true });
  });
});
