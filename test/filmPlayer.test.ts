import { afterEach, describe, expect, it, vi } from 'vitest';
import { shotFrames } from '../src/api/renderPlan';
import { SAMPLE_RATE, duckCurve, hushCurve, mixBlock } from '../src/api/mix';
import { FilmAudio } from '../src/client/lib/filmAudio';
import { filmPosition, filmSequence, playbackPosition, timecode } from '../src/shared/filmPlayback';
import { DEFAULT_LEVELS, type Timeline, type TimelineScene } from '../src/shared/timeline';

vi.mock('../src/client/lib/api', () => ({ mediaUrl: (id: string) => 'fixture/' + id }));

function scene(number: number, start_ms: number, duration_ms: number): TimelineScene {
  return {
    id: 'scene' + number, number, title: 'Act ' + number, slug: '', start_ms, duration_ms,
    ambience: '', ambience_db: 0, bed: { asset_id: 'bed' + number, duration_ms: 1000, gain_db: 0, imported: false, credit: null },
    shots: [{ id: 'shot' + number, number: number + '.1', start_ms: 0, duration_ms, asset_id: null, description: '', move: 'pull', picked: false }],
    effects: [], lines: [], speech: [], hush: [], missing: { voice: 0, recitation: 0, bed: false, effects: 0, images: 1 },
  };
}
function fixture(): Timeline {
  const scenes = [scene(1, 0, 3333), scene(2, 3333, 834), scene(3, 4167, 1833)];
  scenes[1].lines.push({
    id: 'voice', ord: 1, text: 'Hello', kind: 'dialogue', speaker: 'M', source_ref: '',
    start_ms: 0, duration_ms: 500, estimated: true, gain_db: 0, asset_id: null,
  });
  scenes[2].hush.push([100, 200]);
  return { project_id: 'project', language: 'en', levels: DEFAULT_LEVELS, fps: 24, duration_ms: 6000,
    crossfade_ms: 1000, music: null, music_allowed: false, scenes };
}

describe('whole film', () => {
  it('steps through a twenty-frame reaction at the same absolute boundaries as export', () => {
    const film = filmSequence(fixture(), '16:9');
    expect(film.frames).toBe(144);
    expect(shotFrames(film.plan!)).toEqual([80, 20, 44]);
    expect(filmPosition(film, 79)).toMatchObject({ index: 0, progress: 1 });
    expect(filmPosition(film, 80)).toMatchObject({ index: 1, shot: { id: 'shot2' }, caption: 'Hello', progress: 0 });
    expect(filmPosition(film, 99).progress).toBe(1);
    expect(filmPosition(film, 100).index).toBe(2);
    expect(() => filmPosition(film, 144)).toThrow(RangeError);
    expect(timecode(143, 24)).toBe('00:00:05:23');
    expect(timecode(24 * 3600, 24)).toBe('01:00:00:00');
  });

  it('allows silent inspection of gaps and conflicting drafts without showing the previous shot', () => {
    const tl = fixture();
    tl.scenes[1].shots = [];
    const gap = filmSequence(tl, '16:9');
    expect(filmPosition(gap, 90).shot).toBeUndefined();
    expect(filmPosition(gap, 100).shot?.id).toBe('shot3');
    tl.conflicts = ['Scene overflows'];
    const conflict = filmSequence(tl, '16:9');
    expect(conflict.plan).toBeNull();
    expect(filmPosition(conflict, 80).caption).toBe('Hello');
  });

  it('rounds automatic shot boundaries once and loops a join without repeating the out frame', () => {
    const tl = fixture();
    delete tl.fps;
    const auto = filmSequence(tl, '9:16');
    expect(auto.fps).toBe(30);
    expect(auto.frames).toBe(180);
    const range = { start: 95, end: 104 };
    expect([0, 4, 5, 13, 14].map(t => playbackPosition(99, t, range))).toEqual([99, 103, 95, 103, 95]);
    expect(playbackPosition(99, 14, null)).toBe(113);
  });
});

afterEach(() => vi.unstubAllGlobals());

// Deterministic Web Audio stand-in. No hardware, network or provider credentials.
class AudioFixture {
  static active: AudioFixture;
  currentTime = 0;
  state = 'running';
  blocks: { time: number; buffer: ReturnType<AudioFixture['createBuffer']> }[] = [];
  constructor() { AudioFixture.active = this; }
  close() { this.state = 'closed'; }
  createBuffer(_channels: number, length: number) {
    const pcm = [new Float32Array(length), new Float32Array(length)];
    return { length, getChannelData: (i: number) => pcm[i], numberOfChannels: 2 };
  }
  decodeAudioData(bytes: ArrayBuffer) {
    const buffer = this.createBuffer(2, SAMPLE_RATE);
    const value = new Uint8Array(bytes)[0] / 10;
    const left = buffer.getChannelData(0), right = buffer.getChannelData(1);
    for (let i = 0; i < SAMPLE_RATE; i++) {
      left[i] = value * (i / SAMPLE_RATE);
      right[i] = -left[i];
    }
    return buffer;
  }
  createBufferSource() {
    const node = {
      buffer: this.createBuffer(2, 0), connect() {},
      start: (time: number) => this.blocks.push({ time, buffer: node.buffer }),
    };
    return node;
  }
}

it('uses the export mix when looping across a join, including both beds and the speech dip', async () => {
  vi.stubGlobal('AudioContext', AudioFixture);
  const fetch = vi.fn(async (url: string) => new Response(new Uint8Array([Number(url.slice(-1))])));
  vi.stubGlobal('fetch', fetch);
  const film = filmSequence(fixture(), '16:9');
  const plan = film.plan!;
  const missing = vi.fn();
  const player = new FilmAudio(plan, 78, film.frames, { start: 78, end: 82 }, missing);
  await player.fill();
  await player.fill();
  const audio = AudioFixture.active;
  const [first, second] = audio.blocks;
  const samples = SAMPLE_RATE * 4 / film.fps;
  expect(first.buffer.length).toBe(samples);
  expect(second.time - first.time).toBeCloseTo(4 / film.fps);
  expect(missing).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledTimes(2);
  const expected = new Float32Array(samples * 2);
  const items = plan.clips.map((clip, i) => {
    const data = new Float32Array(SAMPLE_RATE * 2);
    for (let n = 0; n < data.length; n++)
      data[n] = (n % 2 ? -1 : 1) * (i + 1) / 10 * (Math.floor(n / 2) / SAMPLE_RATE);
    return { clip, pcm: { data, frames: SAMPLE_RATE } };
  });
  mixBlock(expected, 78 * SAMPLE_RATE / film.fps, samples, items,
    duckCurve(plan.speech, plan.duration_ms, plan.duck_db), SAMPLE_RATE, hushCurve(plan.hush, plan.duration_ms));
  for (let i = 0; i < samples; i += 199) for (const channel of [0, 1]) {
    expect(first.buffer.getChannelData(channel)[i]).toBe(expected[2 * i + channel]);
    expect(second.buffer.getChannelData(channel)[i]).toBe(expected[2 * i + channel]);
  }
  audio.currentTime = second.time + 0.001;
  expect(player.frame()).toBe(78);
  player.close();
  expect(audio.state).toBe('closed');
});

it('seeking past an early line keeps the later quiet interval and avoids fetching expired clips', async () => {
  vi.stubGlobal('AudioContext', AudioFixture);
  const fetch = vi.fn(async (url: string) => new Response(new Uint8Array([Number(url.slice(-1))])));
  vi.stubGlobal('fetch', fetch);
  const tl = fixture();
  tl.scenes[1].lines[0].asset_id = 'voice9';
  tl.scenes[2].hush = [[0, 900]];
  const film = filmSequence(tl, '16:9');
  const player = new FilmAudio(film.plan!, 114, film.frames, null, vi.fn());
  await player.fill();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][0]).toBe('fixture/bed3');
  const samples = AudioFixture.active.blocks[0].buffer.getChannelData(0);
  expect(samples[0]).toBe(0);
  expect(samples.at(-1)).toBeGreaterThan(0);
  player.close();
});

it('labels unavailable audio once, continues with silence and ignores late data after stop', async () => {
  vi.stubGlobal('AudioContext', AudioFixture);
  vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }));
  const film = filmSequence(fixture(), '16:9');
  const missing = vi.fn();
  const track = new FilmAudio(film.plan!, 0, film.frames, null, missing);
  await track.fill();
  await track.fill();
  expect(missing).toHaveBeenCalledTimes(1);
  expect(missing).toHaveBeenCalledWith('bed1');
  expect(AudioFixture.active.blocks[0].buffer.getChannelData(0).some(Boolean)).toBe(false);
  track.close();
  const next = new FilmAudio(film.plan!, 0, film.frames, null, missing);
  const pending = next.fill();
  next.close();
  await pending;
  expect(AudioFixture.active.blocks).toHaveLength(0);
  expect(missing).toHaveBeenCalledTimes(1);
});
