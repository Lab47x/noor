// Rendering: the render plan from the timeline, the sound mix (levels, fades, loops, the dip under speech),
// subtitles, and a real render with FFmpeg when this computer has it (MP4 + WAV at -14 LUFS + SRT).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { duckCurve, hushCurve, mixBlock, type Pcm } from '../src/api/mix';
import { noiseBed } from '../src/api/providers/wav';
import { planRender, shotFrames, splitCue, srtTime, toSrt, type PlanClip } from '../src/api/renderPlan';
import { FileBucket } from '../src/server/files';
import { FfmpegRenderer } from '../src/server/render';
import { DEFAULT_LEVELS, type Timeline, type TimelineScene } from '../src/shared/timeline';
import { api, db, makeEnv, resetDb } from './helpers';

const scene = (o: Partial<TimelineScene> & { start_ms: number; duration_ms: number; number: number }): TimelineScene => ({
  id: `s${o.number}`, title: '', slug: '', ambience: '', ambience_db: 0, bed: null, lines: [], effects: [], shots: [], speech: [], hush: [],
  missing: { voice: 0, recitation: 0, bed: false, effects: 0, images: 0 }, ...o,
});
const tl = (scenes: TimelineScene[], over: Partial<Timeline> = {}): Timeline => ({
  project_id: 'p', language: 'en', levels: DEFAULT_LEVELS, duration_ms: scenes.reduce((n, s) => n + s.duration_ms, 0), crossfade_ms: 1000,
  music: null, music_allowed: false, scenes, ...over,
});

describe('the render plan', () => {
  const two = tl([
    scene({ number: 1, start_ms: 0, duration_ms: 8000, bed: { asset_id: 'bed1', duration_ms: 30000, gain_db: -10, imported: false, credit: null },
      lines: [{ id: 'l1', kind: 'narration', ord: 10, text: 'The café opens at seven.', speaker: '', source_ref: '', start_ms: 600, duration_ms: 2000, asset_id: 'v1', estimated: false, gain_db: 0 },
              { id: 'r1', kind: 'recitation', ord: 20, text: '', speaker: '', source_ref: '18:25', start_ms: 3000, duration_ms: 4000, asset_id: 'rec', estimated: false, gain_db: 0 }],
      effects: [{ line_id: 'c1', text: 'Door bell', asset_id: 'bell', start_ms: 2900, duration_ms: 1000, gain_db: -8, cue_gain_db: 0, offset_ms: -100, credit: null, imported: false }],
      shots: [{ id: 'a', number: '1.1', start_ms: 0, duration_ms: 3000, asset_id: 'img1', picked: true, move: 'push', description: '' },
              { id: 'b', number: '1.2', start_ms: 3000, duration_ms: 5000, asset_id: null, picked: false, move: 'pan-l', description: '' }],
      hush: [[2600, 7400]] }),
    scene({ number: 2, start_ms: 8000, duration_ms: 4000, bed: { asset_id: 'bed2', duration_ms: 30000, gain_db: -7, imported: true, credit: 'x' },
      lines: [{ id: 'l2', kind: 'dialogue', ord: 10, text: 'One flat white, please.', speaker: 'Maya', source_ref: '', start_ms: 600, duration_ms: 1500, asset_id: null, estimated: true, gain_db: 0 }] }),
  ], { music: { asset_id: 'm', duration_ms: 60000, gain_db: -12, credit: 'c' } });

  it('places each sound in story time, with beds cross-fading between scenes and music under everything', () => {
    const p = planRender(two, { aspect: '16:9' });
    expect([p.width, p.height, p.fps, p.duration_ms]).toEqual([1920, 1080, 30, 12000]);
    const beds = p.clips.filter(c => c.layer === 'ambience');
    expect(beds.map(b => [b.asset_id, b.start_ms, b.end_ms, b.fade_in_ms, b.fade_out_ms, b.gain_db])).toEqual([
      ['bed1', 0, 8500, 600, 1000, -10], ['bed2', 7500, 12000, 1000, 800, -7]]);
    // An effect stops with its scene, as in Play scene.
    expect(p.clips.find(c => c.asset_id === 'bell')).toMatchObject({ layer: 'effects', start_ms: 2900, end_ms: 8000, loop: false, duck: false, hush: true });
    expect(p.clips.find(c => c.asset_id === 'rec')).toMatchObject({ layer: 'recitation', start_ms: 3000, hush: false, label: '18:25' });
    expect(p.clips.find(c => c.layer === 'music')).toMatchObject({ start_ms: 0, end_ms: 12000, loop: true, duck: true, hush: true, gain_db: -12 });
    // Nothing else sounds around a recitation line: its window moves into story time.
    expect(p.hush).toEqual([[2600, 7400]]);
    expect(p.clips.filter(c => c.hush).map(c => c.layer).sort()).toEqual(['ambience', 'ambience', 'effects', 'music']);
    // Speech is every spoken line, voiced or not; the unvoiced one makes no clip.
    expect(p.speech).toEqual([[600, 2600], [3000, 7000], [8600, 10100]]);
    expect(p.clips.some(c => c.asset_id === 'l2')).toBe(false);
  });

  it('fills the picture end to end and gives each shot a whole number of frames', () => {
    const p = planRender(two, { aspect: '9:16' });
    expect([p.width, p.height]).toEqual([1080, 1920]);
    // Scene 2 has no shots: a dark gap holds its picture.
    expect(p.shots.map(s => [s.label, s.start_ms, s.duration_ms, s.asset_id])).toEqual([['1.1', 0, 3000, 'img1'], ['1.2', 3000, 5000, null], ['', 8000, 4000, null]]);
    expect(shotFrames(p)).toEqual([90, 150, 120]);
    expect(shotFrames({ ...p, shots: [{ asset_id: null, start_ms: 0, duration_ms: 1010, move: 'push', label: '' }, { asset_id: null, start_ms: 1010, duration_ms: 1010, move: 'push', label: '' }] }))
      .toEqual([30, 31]);
  });

  it('subtitles: narration and dialogue, recitation only with its words, in cues of two short lines', () => {
    const p = planRender(two, { aspect: '16:9' });
    expect(p.subtitles.map(s => s.text)).toEqual(['The café opens at seven.', 'One flat white, please.']);
    const long = splitCue('The café opens at seven. By ten past, the line already reaches the door, and the windows are fogged with steam from the machines.', 0, 6000);
    expect(long.length).toBe(2);
    expect(long[0].text.split('\n').every(l => l.length <= 42)).toBe(true);
    expect(long[0].end_ms).toBe(long[1].start_ms);
    expect(long[1].end_ms).toBe(6000);
    expect(srtTime(3723004)).toBe('01:02:03,004');
    expect(toSrt([{ start_ms: 600, end_ms: 2600, text: 'Hi.' }])).toBe('1\n00:00:00,600 --> 00:00:02,600\nHi.\n');
  });
});

describe('the mix', () => {
  const ones = (frames: number): Pcm => ({ data: new Float32Array(frames * 2).fill(1), frames });
  const clip = (o: Partial<PlanClip>): PlanClip => ({ asset_id: 'x', layer: 'effects', start_ms: 0, end_ms: null, loop: false, gain_db: 0, fade_in_ms: 0, fade_out_ms: 0, duck: false, hush: false, ...o });
  const sr = 1000; // one frame per millisecond keeps the numbers readable

  it('plays a sound from its start at its level, and loops a bed until it stops', () => {
    const out = new Float32Array(100 * 2);
    mixBlock(out, 0, 100, [{ clip: clip({ start_ms: 10, gain_db: -6.0206 }), pcm: ones(20) }], new Float32Array(20).fill(1), sr);
    expect(out[2 * 9]).toBe(0);
    expect(out[2 * 10]).toBeCloseTo(0.5, 3);
    expect(out[2 * 29 + 1]).toBeCloseTo(0.5, 3);
    expect(out[2 * 30]).toBe(0);
    const loop = new Float32Array(100 * 2);
    mixBlock(loop, 0, 100, [{ clip: clip({ loop: true, end_ms: 70 }), pcm: ones(20) }], new Float32Array(20).fill(1), sr);
    expect(loop[2 * 65]).toBe(1);
    expect(loop[2 * 70]).toBe(0);
  });

  it('fades in and out, and works the same in blocks as in one go', () => {
    const c = { clip: clip({ loop: true, end_ms: 100, fade_in_ms: 20, fade_out_ms: 20 }), pcm: ones(30) };
    const whole = new Float32Array(100 * 2);
    mixBlock(whole, 0, 100, [c], new Float32Array(20).fill(1), sr);
    expect(whole[0]).toBe(0);
    expect(whole[2 * 10]).toBeCloseTo(0.5, 5);
    expect(whole[2 * 50]).toBe(1);
    expect(whole[2 * 90]).toBeCloseTo(0.5, 5);
    const parts = new Float32Array(100 * 2);
    for (let f = 0; f < 100; f += 33) {
      const n = Math.min(33, 100 - f), b = new Float32Array(n * 2);
      mixBlock(b, f, n, [c], new Float32Array(20).fill(1), sr);
      parts.set(b, f * 2);
    }
    expect(Array.from(parts)).toEqual(Array.from(whole));
  });

  it('dips ambience under speech, ahead of the line, and comes back after it', () => {
    const curve = duckCurve([[1000, 2000]], 4000, 8);
    const at = (ms: number) => curve[Math.round(ms / 10)];
    expect(at(500)).toBe(1);
    expect(at(1500)).toBeCloseTo(Math.pow(10, -8 / 20), 2);
    expect(at(950)).toBeLessThan(0.8); // already dipping before the line starts
    expect(at(3500)).toBeGreaterThan(0.97);
    expect(duckCurve([[0, 1000]], 2000, 0).every(v => v === 1)).toBe(true);
  });

  it('silences everything but the recitation itself around a recitation line', () => {
    const curve = hushCurve([[1000, 2000]], 4000);
    const at = (ms: number) => curve[Math.round(ms / 10)];
    expect(at(500)).toBe(1);
    expect(at(1200)).toBeLessThan(0.01); // falling fast in the quiet before the recitation
    expect(at(1400)).toBe(0);
    expect(at(1990)).toBe(0);
    expect(at(3500)).toBeGreaterThan(0.99);
    expect(hushCurve([], 2000).every(v => v === 1)).toBe(true);
    const out = new Float32Array(4000 * 2);
    const flat = new Float32Array(500).fill(1);
    mixBlock(out, 0, 4000, [
      { clip: clip({ layer: 'ambience', loop: true, end_ms: 4000, hush: true }), pcm: ones(100) },
      { clip: clip({ layer: 'recitation', start_ms: 1000 }), pcm: ones(1000) },
    ], flat, 1000, curve);
    expect(out[2 * 500]).toBe(1); // ambience alone
    expect(out[2 * 1500]).toBe(1); // the recitation alone: the ambience is silent
    expect(out[2 * 3500]).toBeGreaterThan(0.99); // ambience back
  });
});

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-hide_banner', '-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();

describe('the library folder', () => {
  it('reads part of a file for video seeking, and moves a finished file in', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'noor-bucket-'));
    const b = new FileBucket(root);
    await b.put('ws/a/b/render/x.mp4', new TextEncoder().encode('0123456789'));
    const part = await b.get('ws/a/b/render/x.mp4', { range: { offset: 2, length: 4 } });
    expect(part?.range).toEqual({ offset: 2, length: 4 });
    expect(await new Response(part!.body).text()).toBe('2345');
    const tail = await b.get('ws/a/b/render/x.mp4', { range: { offset: 7 } });
    expect(await new Response(tail!.body).text()).toBe('789');
    expect(b.existing('ws/a/b/render/x.mp4')).toBe(path.join(root, 'ws/a/b/render/x.mp4'));
    expect(b.existing('ws/a/b/render/none.mp4')).toBeNull();
    const tmp = path.join(root, 'done.wav');
    fs.writeFileSync(tmp, 'RIFF');
    await b.putFile('ws/a/b/render/y.wav', tmp);
    expect(fs.existsSync(tmp)).toBe(false);
    expect(fs.readFileSync(path.join(root, 'ws/a/b/render/y.wav'), 'utf8')).toBe('RIFF');
    fs.rmSync(root, { recursive: true, force: true });
  });
});

describe('source media in a render', () => {
  it.skipIf(!hasFfmpeg)('keeps picture and sound from library paths longer than 260 characters', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'noor-library-'));
    try {
      const folder = path.join(root, ...Array(4).fill('project-'.repeat(8)));
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, 'room.wav'), noiseBed(4000));
      fs.writeFileSync(path.join(folder, 'white.ppm'), Buffer.concat([Buffer.from('P6\n8 8\n255\n'), Buffer.alloc(8 * 8 * 3, 255)]));
      const plan = planRender(tl([scene({ number: 1, start_ms: 0, duration_ms: 4000,
        bed: { asset_id: 'room.wav', duration_ms: 4000, gain_db: -14, imported: true, credit: null },
        shots: [{ id: 'a', number: '1.1', start_ms: 0, duration_ms: 4000, asset_id: 'white.ppm', picked: true, move: 'static', description: '' }],
      })]), { aspect: '16:9' });
      const result = await new FfmpegRenderer().render({
        plan: { ...plan, width: 256, height: 144 }, title: 'Library',
        read: async id => ({ path: path.join(folder, id) }), onProgress: () => undefined,
      });
      try {
        expect(Number.isFinite(result.loudness_lufs)).toBe(true);
        // A failed image import previously substituted a dark frame without failing the render.
        const frame = execFileSync('ffmpeg', ['-v', 'error', '-ss', '1', '-i', result.mp4,
          '-frames:v', '1', '-vf', 'scale=2:2', '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1']);
        expect(frame[0]).toBeGreaterThan(220);
      } finally { await result.cleanup(); }
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it.skipIf(!hasFfmpeg)('reports the layer and time instead of silently dropping an unreadable imported cue', async () => {
    const plan = planRender(tl([scene({ number: 1, start_ms: 0, duration_ms: 3000,
      effects: [{ line_id: 'c1', text: 'Door bell', asset_id: 'bell', start_ms: 1200, duration_ms: 1000, gain_db: -8, cue_gain_db: 0, offset_ms: 0, credit: null, imported: true }],
    })]), { aspect: '16:9' });
    await expect(new FfmpegRenderer().render({ plan, title: 'Café', onProgress: () => undefined,
      read: async () => ({ ext: 'wav', bytes: new Uint8Array([1, 2, 3]) }),
    })).rejects.toThrow(/sound effect clip at 1.20 s is missing or cannot be read/);
  });

  it.skipIf(!hasFfmpeg)('stops the render instead of leaving silence where it belongs', async () => {
    const plan = planRender(tl([scene({ number: 1, start_ms: 0, duration_ms: 3000,
      lines: [{ id: 'r1', kind: 'recitation', ord: 10, text: '', speaker: '', source_ref: '18:25', start_ms: 600, duration_ms: 2000, asset_id: 'gone', estimated: false, gain_db: 0 }],
      hush: [[200, 3000]] })]), { aspect: '16:9' });
    await expect(new FfmpegRenderer().render({ plan, title: 'x', read: async () => null, onProgress: () => undefined }))
      .rejects.toThrow(/recitation recording for 18:25 is missing or cannot be read/);
  });
});

describe('rendering a story', () => {
  const tasks: Promise<unknown>[] = [];
  const env = makeEnv({ RENDERER: hasFfmpeg ? new FfmpegRenderer() : undefined, onBackground: t => { tasks.push(t); } });
  const sql = db();
  let projectId = '';
  beforeAll(async () => {
    await resetDb();
    const p = await api(env, 'POST', '/api/workspaces/tidewater/projects', { key: 'RND', name: 'Café render', mode: 'stills_audio' });
    projectId = p.data.id;
    await api(env, 'POST', `/api/projects/${projectId}/script/import`, { text: [
      'Title: The Corner Café', '', '## Morning rush', 'INT. CORNER CAFÉ - MORNING', 'AMBIENCE: Murmured conversation, cups on saucers.', '',
      'The café opens at seven.', '', '[SFX: The door bell rings]', 'MAYA: One flat white, please.', '', '## Closing time', 'The last customer leaves.',
    ].join('\n') });
  });
  afterAll(() => sql.end());

  it.skipIf(!hasFfmpeg)('renders the MP4, the WAV mix at -14 LUFS and the subtitles, and keeps them in the library', async () => {
    const scenes = await sql<{ id: string; number: number }[]>`SELECT sc.id, sc.number FROM scenes sc JOIN current_scripts cs ON cs.id = sc.script_id WHERE cs.project_id = ${projectId} ORDER BY sc.number`;
    for (const sc of scenes) await api(env, 'POST', `/api/scenes/${sc.id}/sound/generate`);
    const [cue] = await sql`SELECT l.id FROM lines l WHERE l.scene_id = ${scenes[0].id} AND l.kind = 'sfx_cue'`;
    await api(env, 'POST', `/api/lines/${cue.id}/sound/generate`);
    const spoken = await sql<{ id: string; text: string }[]>`SELECT l.id, l.text FROM lines l JOIN scenes sc ON sc.id = l.scene_id JOIN current_scripts cs ON cs.id = sc.script_id
      WHERE cs.project_id = ${projectId} AND l.kind IN ('narration','dialogue')`;
    for (const l of spoken) await api(env, 'POST', '/api/jobs', { project_id: projectId, capability: 'speech', line_id: l.id, request: { text: l.text } });
    const [shot] = await sql<{ id: string }[]>`SELECT id FROM current_shots WHERE project_id = ${projectId} ORDER BY string_to_array(number, '.')::int[] LIMIT 1`;
    await api(env, 'POST', `/api/shots/${shot.id}/draw`);

    const r = await api(env, 'POST', `/api/projects/${projectId}/renders`, {});
    expect(r.status).toBe(201);
    await Promise.all(tasks);
    const done = await api(env, 'GET', `/api/renders/${r.data.id}`);
    expect(done.data).toMatchObject({ status: 'succeeded', progress: 100, encoder: expect.any(String) });
    expect(done.data.error).toBeNull();
    expect(Math.abs(done.data.loudness_lufs + 14)).toBeLessThan(1.5);
    const { mp4, wav, srt } = done.data.outputs;
    const file = async (id: string) => {
      const [a] = await sql<{ r2_key: string; kind: string; mime_type: string }[]>`SELECT r2_key, kind, mime_type FROM assets WHERE id = ${id}`;
      const obj = await env.MEDIA.get(a.r2_key);
      return { ...a, bytes: new Uint8Array(await new Response(obj!.body).arrayBuffer()) };
    };
    const video = await file(mp4);
    expect(video.mime_type).toBe('video/mp4');
    expect(new TextDecoder().decode(video.bytes.slice(4, 8))).toBe('ftyp');
    const tmp = path.join(os.tmpdir(), `noor-test-${r.data.id}.mp4`);
    fs.writeFileSync(tmp, video.bytes);
    const probe = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height:format=duration', '-of', 'json', tmp]).toString();
    fs.rmSync(tmp);
    const info = JSON.parse(probe);
    expect(info.streams.map((s: any) => s.codec_type).sort()).toEqual(['audio', 'subtitle', 'video']);
    expect(info.streams.find((s: any) => s.codec_type === 'video')).toMatchObject({ width: 1920, height: 1080 });
    expect(Math.abs(Number(info.format.duration) * 1000 - done.data.duration_ms)).toBeLessThan(150);
    const mix = await file(wav);
    expect(new TextDecoder().decode(mix.bytes.slice(0, 4))).toBe('RIFF');
    const subs = await file(srt);
    expect(subs.kind).toBe('subtitle');
    expect(new TextDecoder().decode(subs.bytes)).toMatch(/^1\n00:00:00,600 --> [\s\S]*The café opens at seven\./);
    const list = await api(env, 'GET', `/api/projects/${projectId}/renders`);
    expect(list.data.renders[0]).toMatchObject({ id: r.data.id, status: 'succeeded' });
    expect(list.data.renderer).toMatchObject({ ok: true });
  }, 120_000);

  it('a recitation line without a recording blocks the render only where the project takes recordings only', async () => {
    const [sc] = await sql<{ id: string }[]>`SELECT sc.id FROM scenes sc JOIN current_scripts cs ON cs.id = sc.script_id WHERE cs.project_id = ${projectId} ORDER BY sc.number LIMIT 1`;
    await api(env, 'POST', `/api/scenes/${sc.id}/lines`, { kind: 'recitation', source_ref: '18:25' });
    const open = (await api(env, 'GET', `/api/projects/${projectId}/readiness`)).data;
    expect(open.blockers).toEqual([]);
    expect(JSON.stringify(open.warnings)).toMatch(/18:25/);
    await api(env, 'PATCH', `/api/projects/${projectId}`, { rule_overrides: { recitation: 'recorded' } });
    const r = await api(env, 'POST', `/api/projects/${projectId}/renders`, {});
    expect(r.status).toBe(409);
    expect(r.data.status).toBe('blocked');
  });
});
