// The sound mix, sample by sample, the way Play scene plays it: each sound at its start and level with its
// fades, ambience and music dipping under speech (down 150 ms before a line, back up after it), and, where the
// project asks for silence around recitation, every other sound falling silent around those lines. Works in blocks
// so a long story never needs the whole mix in memory. Pure: the FFmpeg side decodes and encodes.
import { dbToGain } from '../shared/timeline';
import type { PlanClip } from './renderPlan';

export const SAMPLE_RATE = 48000;
const STEP_MS = 10;

/** Decoded sound: interleaved stereo float samples. */
export interface Pcm { data: Float32Array; frames: number }

/**
 * The dip under speech, one value per 10 ms: the target is down by `duckDb` from 150 ms before each line until
 * 120 ms after it; the gain follows with a 60 ms attack and a 180 ms release, like the preview.
 */
export function duckCurve(speech: [number, number][], durationMs: number, duckDb: number): Float32Array {
  const steps = Math.ceil(durationMs / STEP_MS) + 2;
  const out = new Float32Array(steps).fill(1);
  if (!duckDb || !speech.length) return out;
  const target = new Uint8Array(steps);
  for (const [s, e] of speech) {
    const a = Math.max(0, Math.floor((s - 150) / STEP_MS)), b = Math.min(steps, Math.ceil((e + 120) / STEP_MS));
    for (let i = a; i < b; i++) target[i] = 1;
  }
  const down = dbToGain(-duckDb);
  const att = 1 - Math.exp(-STEP_MS / 60), rel = 1 - Math.exp(-STEP_MS / 180);
  let g = 1;
  for (let i = 0; i < steps; i++) {
    const t = target[i] ? down : 1;
    g += (t - g) * (t < g ? att : rel);
    out[i] = g;
  }
  return out;
}

/**
 * Silence around recitation (when the project's rules ask for it), one value per 10 ms: 0 inside each window,
 * 1 outside, with a 30 ms fade down and a 120 ms fade back up, like the preview.
 */
export function hushCurve(hush: [number, number][], durationMs: number): Float32Array {
  const steps = Math.ceil(durationMs / STEP_MS) + 2;
  const out = new Float32Array(steps).fill(1);
  if (!hush.length) return out;
  const target = new Uint8Array(steps);
  for (const [s, e] of hush) {
    const a = Math.max(0, Math.floor(s / STEP_MS)), b = Math.min(steps, Math.ceil(e / STEP_MS));
    for (let i = a; i < b; i++) target[i] = 1;
  }
  const down = 1 - Math.exp(-STEP_MS / 30), up = 1 - Math.exp(-STEP_MS / 120);
  let g = 1;
  for (let i = 0; i < steps; i++) {
    const t = target[i] ? 0 : 1;
    g += (t - g) * (t < g ? down : up);
    out[i] = g < 1e-4 ? 0 : g;
  }
  return out;
}

/** The frame (in samples) a clip stops at, or Infinity for a one-shot that plays to its end. */
export const clipEndFrame = (c: PlanClip, sr = SAMPLE_RATE) => (c.end_ms === null ? Infinity : Math.round((c.end_ms * sr) / 1000));
export const clipStartFrame = (c: PlanClip, sr = SAMPLE_RATE) => Math.round((c.start_ms * sr) / 1000);

/**
 * Adds every clip that sounds in [from, from + frames) to `out` (interleaved stereo, already zeroed or holding
 * earlier layers). `duck` is the curve from duckCurve, `hush` the one from hushCurve.
 */
export function mixBlock(out: Float32Array, from: number, frames: number, items: { clip: PlanClip; pcm: Pcm }[], duck: Float32Array,
  sr = SAMPLE_RATE, hush: Float32Array | null = null) {
  const stepFrames = (sr * STEP_MS) / 1000;
  const to = from + frames;
  for (const { clip, pcm } of items) {
    if (!pcm.frames) continue;
    const start = clipStartFrame(clip, sr);
    const end = Math.min(clipEndFrame(clip, sr), clip.loop ? Infinity : start + pcm.frames);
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
      if (hush && clip.hush) {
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

