// Tiny PCM WAV writer for stub audio. Mono, 16-bit, 16 kHz.

const RATE = 16000;

export function wav(samples: Float32Array): Uint8Array {
  const data = samples.length * 2;
  const buf = new ArrayBuffer(44 + data);
  const v = new DataView(buf);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + data, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, data, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Uint8Array(buf);
}

/** Soft tone bursts, one per word, so a stub narration has audible timing. */
export function wordTones(words: string[], wpm: number): { audio: Uint8Array; durationMs: number; timings: { word: string; startMs: number; endMs: number }[] } {
  const per = 60000 / Math.max(60, wpm);
  const durationMs = Math.round(words.length * per + 400);
  const n = Math.round((durationMs / 1000) * RATE);
  const out = new Float32Array(n);
  const timings = words.map((word, i) => {
    const startMs = Math.round(200 + i * per), endMs = Math.round(startMs + per * 0.7);
    const f = 180 + (word.length % 7) * 22;
    const a = Math.round((startMs / 1000) * RATE), b = Math.min(n, Math.round((endMs / 1000) * RATE));
    for (let j = a; j < b; j++) {
      const t = (j - a) / RATE, env = Math.sin(Math.PI * (j - a) / (b - a));
      out[j] = 0.08 * env * Math.sin(2 * Math.PI * f * t);
    }
    return { word, startMs, endMs };
  });
  return { audio: wav(out), durationMs, timings };
}

/** Filtered noise bed (wind, rain, room tone) for stub sound effects and ambience. */
export function noiseBed(durationMs: number, seed = 1, level = 0.05): Uint8Array {
  const n = Math.round((durationMs / 1000) * RATE);
  const out = new Float32Array(n);
  let s = seed * 7919 + 1, last = 0;
  for (let i = 0; i < n; i++) {
    s = (s * 16807) % 2147483647;
    const white = (s / 2147483647) * 2 - 1;
    last = last * 0.97 + white * 0.03;
    const swell = 0.6 + 0.4 * Math.sin((i / RATE) * 0.7 + seed);
    out[i] = last * 8 * level * swell;
  }
  return wav(out);
}

/** A few sustained notes for stub music. */
export function chordPad(durationMs: number, seed = 1): Uint8Array {
  const n = Math.round((durationMs / 1000) * RATE);
  const out = new Float32Array(n);
  const roots = [196, 220, 174.6, 164.8];
  const seg = Math.max(1, Math.floor(n / 4));
  for (let i = 0; i < n; i++) {
    const r = roots[(Math.floor(i / seg) + seed) % roots.length];
    const t = i / RATE, env = Math.min(1, (i % seg) / (RATE * 0.5)) * Math.min(1, (seg - (i % seg)) / (RATE * 0.5));
    out[i] = 0.05 * env * (Math.sin(2 * Math.PI * r * t) + 0.5 * Math.sin(2 * Math.PI * r * 1.5 * t) + 0.3 * Math.sin(2 * Math.PI * r * 2 * t));
  }
  return wav(out);
}
