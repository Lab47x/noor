// The Mix: a render plan's sound, block by block. Each sound plays at its start and level with its fades, ambience
// and music dip under speech, and every sound but the recitation itself falls silent around a recitation line. The
// rules (how far ahead the dip starts, how fast it moves, the fades) are data in shared/timeline.ts, which Play scene
// reads too. mixPlan owns the scheduling: which sounds are live in a block, when a loop or a one-shot stops, loading
// each sound once and letting go of it after its last clip, and refusing to leave silence where a recitation belongs.
// The FFmpeg renderer only decodes the sounds and encodes the blocks; tests hand in sounds from memory.
import { DUCK, HUSH, dbToGain } from '../shared/timeline';
import type { PlanClip, RenderPlan } from './renderPlan';

export const SAMPLE_RATE = 48000;
const STEP_MS = 10;

/** Decoded sound: interleaved stereo float samples. */
export interface Pcm { data: Float32Array; frames: number }

/** A recitation recording that could not be read: the mix stops rather than play silence where it belongs. */
export class RecitationUnreadable extends Error {
  readonly code = 'recitation_unreadable';
  constructor(readonly ref: string | undefined) {
    super(`The recitation recording${ref ? ` for ${ref}` : ''} is missing or cannot be read. Record or import it again, then render.`);
  }
}

export interface MixIo {
  /** The decoded sound of an Asset, or null when it is missing or cannot be read. Called once per Asset while it plays. */
  load(assetId: string): Promise<Pcm | null>;
  /** Takes each block of interleaved stereo samples, in order. The mix waits for it (back-pressure). */
  write(block: Float32Array): Promise<void> | void;
  onProgress?(pct: number): void;
  /** For tests: a lower rate keeps the numbers readable. */
  sampleRate?: number;
  /** Frames per block (one second by default). */
  blockFrames?: number;
}

/**
 * Mixes a render plan to `write`, block by block, so a long story never needs the whole mix in memory.
 * Throws RecitationUnreadable when a recitation clip's recording cannot be loaded; other missing sounds are left out.
 */
export async function mixPlan(plan: RenderPlan, io: MixIo): Promise<void> {
  const sr = io.sampleRate ?? SAMPLE_RATE;
  const block = io.blockFrames ?? sr;
  const total = Math.max(1, Math.round((plan.duration_ms * sr) / 1000));
  const duck = duckCurve(plan.speech, plan.duration_ms, plan.duck_db);
  const hush = hushCurve(plan.hush ?? [], plan.duration_ms);
  const clips = [...plan.clips].sort((a, b) => a.start_ms - b.start_ms);

  // Each sound is loaded once, when its first clip starts, and let go of after its last clip ends.
  const uses = new Map<string, number>();
  for (const c of clips) uses.set(c.asset_id, (uses.get(c.asset_id) ?? 0) + 1);
  const cache = new Map<string, Promise<Pcm | null>>();
  const load = (id: string) => {
    let p = cache.get(id);
    if (!p) { p = io.load(id); cache.set(id, p); }
    return p;
  };
  const release = (id: string) => { const left = (uses.get(id) ?? 1) - 1; uses.set(id, left); if (left <= 0) cache.delete(id); };

  const live: Live[] = [];
  let next = 0;
  for (let from = 0; from < total; from += block) {
    const frames = Math.min(block, total - from);
    while (next < clips.length && clipStartFrame(clips[next], sr) < from + frames) {
      const clip = clips[next++];
      const pcm = await load(clip.asset_id);
      if (!pcm) {
        if (clip.layer === 'recitation') throw new RecitationUnreadable(clip.label);
        release(clip.asset_id);
        continue;
      }
      live.push({ clip, pcm, end: Math.min(clipEndFrame(clip, sr), clip.loop ? Infinity : clipStartFrame(clip, sr) + pcm.frames) });
    }
    const buf = new Float32Array(frames * 2);
    mixBlock(buf, from, frames, live, duck, sr, hush);
    await io.write(buf);
    for (let i = live.length - 1; i >= 0; i--) {
      if (live[i].end <= from + frames) { release(live[i].clip.asset_id); live.splice(i, 1); }
    }
    io.onProgress?.(((from + frames) / total) * 100);
  }
}

interface Live { clip: PlanClip; pcm: Pcm; end: number }

/**
 * The dip under speech, one value per 10 ms: the target is down by `duckDb` from DUCK.before ms ahead of each line
 * until DUCK.after ms past it; the gain follows with the DUCK attack and release, as Play scene does.
 */
export function duckCurve(speech: [number, number][], durationMs: number, duckDb: number): Float32Array {
  const steps = Math.ceil(durationMs / STEP_MS) + 2;
  const out = new Float32Array(steps).fill(1);
  if (!duckDb || !speech.length) return out;
  const target = new Uint8Array(steps);
  for (const [s, e] of speech) {
    const a = Math.max(0, Math.floor((s - DUCK.before) / STEP_MS)), b = Math.min(steps, Math.ceil((e + DUCK.after) / STEP_MS));
    for (let i = a; i < b; i++) target[i] = 1;
  }
  const down = dbToGain(-duckDb);
  const att = 1 - Math.exp(-STEP_MS / DUCK.attack), rel = 1 - Math.exp(-STEP_MS / DUCK.release);
  let g = 1;
  for (let i = 0; i < steps; i++) {
    const t = target[i] ? down : 1;
    g += (t - g) * (t < g ? att : rel);
    out[i] = g;
  }
  return out;
}

/** Silence around recitation, one value per 10 ms: 0 inside each window, 1 outside, moving with the HUSH times. */
export function hushCurve(hush: [number, number][], durationMs: number): Float32Array {
  const steps = Math.ceil(durationMs / STEP_MS) + 2;
  const out = new Float32Array(steps).fill(1);
  if (!hush.length) return out;
  const target = new Uint8Array(steps);
  for (const [s, e] of hush) {
    const a = Math.max(0, Math.floor(s / STEP_MS)), b = Math.min(steps, Math.ceil(e / STEP_MS));
    for (let i = a; i < b; i++) target[i] = 1;
  }
  const down = 1 - Math.exp(-STEP_MS / HUSH.down), up = 1 - Math.exp(-STEP_MS / HUSH.up);
  let g = 1;
  for (let i = 0; i < steps; i++) {
    const t = target[i] ? 0 : 1;
    g += (t - g) * (t < g ? down : up);
    out[i] = g < 1e-4 ? 0 : g;
  }
  return out;
}

/** The frame (in samples) a clip stops at, or Infinity for a one-shot that plays to its end. */
const clipEndFrame = (c: PlanClip, sr: number) => (c.end_ms === null ? Infinity : Math.round((c.end_ms * sr) / 1000));
const clipStartFrame = (c: PlanClip, sr: number) => Math.round((c.start_ms * sr) / 1000);

/** Adds every live clip that sounds in [from, from + frames) to `out` (interleaved stereo). */
function mixBlock(out: Float32Array, from: number, frames: number, items: Live[], duck: Float32Array, sr: number, hush: Float32Array) {
  const stepFrames = (sr * STEP_MS) / 1000;
  const to = from + frames;
  for (const { clip, pcm, end } of items) {
    if (!pcm.frames) continue;
    const start = clipStartFrame(clip, sr);
    const a = Math.max(from, start), b = Math.min(to, end);
    if (b <= a) continue;
    const base = dbToGain(clip.gain_db);
    const fin = (clip.fade_in_ms * sr) / 1000, fout = (clip.fade_out_ms * sr) / 1000;
    const finite = Number.isFinite(end);
    const d = pcm.data;
    for (let f = a; f < b; f++) {
      let g = base;
      const into = f - start;
      if (fin > 0 && into < fin) g *= into / fin;
      if (finite && fout > 0 && end - f < fout) g *= (end - f) / fout;
      if (clip.duck) {
        const pos = f / stepFrames, i = Math.floor(pos), k = pos - i;
        const d0 = duck[Math.min(i, duck.length - 1)], d1 = duck[Math.min(i + 1, duck.length - 1)];
        g *= d0 + (d1 - d0) * k;
      }
      if (clip.hush) {
        const pos = f / stepFrames, i = Math.floor(pos), k = pos - i;
        const h0 = hush[Math.min(i, hush.length - 1)], h1 = hush[Math.min(i + 1, hush.length - 1)];
        g *= h0 + (h1 - h0) * k;
      }
      const src = clip.loop ? into % pcm.frames : into;
      const o = (f - from) * 2, s = src * 2;
      out[o] += d[s] * g;
      out[o + 1] += d[s + 1] * g;
    }
  }
}
