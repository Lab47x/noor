// Stub providers: deterministic placeholder output with the same shape real providers return.
// Every output is marked as stub in its metadata so nothing is mistaken for a real generation.
import { WORDS_PER_MINUTE } from '../../shared/timeline';
import type { Provider, ProviderResult } from './types';
import { chordPad, noiseBed, wordTones } from './wav';

const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const SKIES = [['#1d2238', '#e5a03c'], ['#0f1a2e', '#55a7e8'], ['#2a1a2e', '#d77a5a'], ['#13201b', '#5fb37a'], ['#1b1b24', '#c9b04a'], ['#101820', '#4fa3a5']];

/** A painterly placeholder landscape, varied by prompt and seed. */
export function placeholderSvg(prompt: string, seed: number, w: number, h: number, label = ''): string {
  const k = hash(prompt + ':' + seed);
  const [top, glow] = SKIES[k % SKIES.length];
  const sunX = 15 + (k >> 3) % 70, sunY = 25 + (k >> 7) % 30;
  const ridge = (base: number, amp: number, phase: number) => {
    const pts: string[] = [];
    for (let i = 0; i <= 12; i++) {
      const x = (i / 12) * w;
      const y = h * base - Math.abs(Math.sin(i * 0.9 + phase + (k % 13))) * h * amp;
      pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    }
    return `M0,${h} L${pts.join(' L')} L${w},${h} Z`;
  };
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">
<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${glow}"/></linearGradient>
<radialGradient id="g" cx="${sunX}%" cy="${sunY}%" r="35%"><stop offset="0" stop-color="#fff6dc" stop-opacity=".9"/><stop offset="1" stop-color="#fff6dc" stop-opacity="0"/></radialGradient></defs>
<rect width="${w}" height="${h}" fill="url(#s)"/><rect width="${w}" height="${h}" fill="url(#g)"/>
<path d="${ridge(0.72, 0.22, 0.3)}" fill="${top}" opacity=".55"/>
<path d="${ridge(0.84, 0.16, 1.7)}" fill="${top}" opacity=".8"/>
<path d="${ridge(0.96, 0.1, 2.9)}" fill="#0b0d12" opacity=".9"/>
<text x="${w - 16}" y="${h - 14}" text-anchor="end" font-family="IBM Plex Mono, monospace" font-size="${Math.round(h / 28)}" fill="#ffffff" opacity=".7">STUB${label ? ' · ' + esc(label) : ''} · seed ${seed}</text>
</svg>`;
}

const ok = (outputs: Extract<ProviderResult, { status: 'succeeded' }>['outputs'], costUsd: number): ProviderResult =>
  ({ status: 'succeeded', outputs, costUsd, externalId: 'stub_' + crypto.randomUUID() });

export const stubImage: Provider<'image'> = {
  id: 'stub', capability: 'image', model: 'stub-image-v1',
  estimate: r => 0.04 * (r.count ?? 1),
  async run(r) {
    const w = r.width ?? 1280, h = r.height ?? 720, n = Math.min(r.count ?? 1, 8);
    const base = r.seed ?? (hash(r.prompt) % 1000);
    return ok(Array.from({ length: n }, (_, i) => ({
      kind: 'image' as const, role: 'keyframe', mime: 'image/svg+xml', ext: 'svg',
      body: placeholderSvg(r.prompt, base + i * 8, w, h, r.label), width: w, height: h,
      meta: { stub: true, seed: base + i * 8 },
    })), 0.04 * n);
  },
};

/** Video stub: a motion manifest (camera move over the keyframe) rather than encoded frames. */
export const stubVideo: Provider<'video'> = {
  id: 'stub', capability: 'video', model: 'stub-video-v1',
  estimate: r => 0.1 * Math.ceil(r.durationMs / 1000),
  async run(r) {
    const manifest = { stub: true, type: r.motion || 'ken_burns', keyframe_asset_id: r.keyframeAssetId ?? null, duration_ms: r.durationMs, prompt: r.prompt };
    return ok([{ kind: 'video', role: 'clip', mime: 'application/json', ext: 'json', body: JSON.stringify(manifest, null, 2), durationMs: r.durationMs, meta: { stub: true } }],
      0.1 * Math.ceil(r.durationMs / 1000));
  },
};

export const stubSpeech: Provider<'speech'> = {
  id: 'stub', capability: 'speech', model: 'stub-speech-v1',
  estimate: r => Math.max(0.01, r.text.length * 0.00018),
  async run(r) {
    const words = r.text.split(/\s+/).filter(Boolean);
    if (!words.length) return { status: 'failed', error: 'Nothing to voice' };
    const { audio, durationMs, timings } = wordTones(words, r.wordsPerMinute ?? WORDS_PER_MINUTE);
    return ok([{ kind: 'audio_voice', role: 'narration', mime: 'audio/wav', ext: 'wav', body: audio, durationMs, meta: { stub: true, timings, voice: r.voiceId ?? null } }],
      Math.max(0.01, r.text.length * 0.00018));
  },
};

export const stubSfx: Provider<'sfx'> = {
  id: 'stub', capability: 'sfx', model: 'stub-sfx-v1',
  estimate: () => 0.02,
  async run(r) {
    const ms = Math.min(r.durationMs, 30000);
    return ok([{ kind: 'audio_sfx', role: r.loop === false || (r.loop === undefined && ms <= 6000) ? 'effect' : 'ambience', mime: 'audio/wav', ext: 'wav',
      body: noiseBed(ms, hash(r.prompt) % 97), durationMs: ms, meta: { stub: true, loop: !!r.loop } }], 0.02);
  },
};

export const stubMusic: Provider<'music'> = {
  id: 'stub', capability: 'music', model: 'stub-music-v1',
  estimate: r => 0.05 * Math.ceil(r.durationMs / 10000),
  async run(r) {
    const ms = Math.min(r.durationMs, 30000);
    return ok([{ kind: 'audio_music', role: 'score', mime: 'audio/wav', ext: 'wav', body: chordPad(ms, hash(r.prompt) % 4), durationMs: ms, meta: { stub: true } }],
      0.05 * Math.ceil(r.durationMs / 10000));
  },
};

export const stubLlm: Provider<'llm'> = {
  id: 'stub', capability: 'llm', model: 'stub-llm-v1',
  estimate: () => 0,
  async run(r) {
    return ok([{ kind: 'subtitle', role: 'text', mime: 'text/plain', ext: 'txt', body: `[stub model] ${r.prompt.slice(0, 200)}`, meta: { stub: true } }], 0);
  },
};

/** Render stub: writes the edit decision list the FFmpeg container will consume. */
export const stubRender: Provider<'render'> = {
  id: 'stub', capability: 'render', model: 'stub-render-v1',
  estimate: () => 0.13,
  async run(r) {
    const edl = { stub: true, language: r.language, width: r.width, height: r.height, timeline: r.timeline };
    return ok([{ kind: 'render', role: 'render', mime: 'application/json', ext: 'json', body: JSON.stringify(edl, null, 2), meta: { stub: true } }], 0.13);
  },
};
