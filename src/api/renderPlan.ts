// What a render puts where, worked out from the timeline (the same one Play scene plays): every sound with its
// start, level and fades, every shot's picture with its camera move, the subtitles, and when someone speaks (for
// the dip under speech). Pure, so it can be tested without FFmpeg.
import type { Layer, Timeline } from '../shared/timeline';

export interface PlanClip {
  asset_id: string; layer: Layer;
  /** From the start of the story. */
  start_ms: number;
  /** Where the sound stops at the latest (null: a one-shot sound plays to its end). */
  end_ms: number | null;
  loop: boolean;
  /** Total level: the layer's level plus the scene's or cue's own. */
  gain_db: number;
  fade_in_ms: number; fade_out_ms: number;
  /** Dips under speech (ambience and music). */
  duck: boolean;
  /** Falls silent around recitation (ambience, effects and music). */
  hush: boolean;
  /** For a recitation recording: its reference, so a render that cannot read it can say which. */
  label?: string;
}
export interface PlanShot { asset_id: string | null; start_ms: number; duration_ms: number; move: string; label: string }
export interface SubCue { start_ms: number; end_ms: number; text: string }
export interface RenderPlan {
  language: string; duration_ms: number; width: number; height: number; fps: number;
  clips: PlanClip[]; shots: PlanShot[]; subtitles: SubCue[];
  speech: [number, number][]; duck_db: number;
  /** Recitation and the quiet either side of it, from the start of the story: nothing else sounds here. */
  hush: [number, number][];
}

export const FRAME: Record<string, [number, number]> = {
  '16:9': [1920, 1080], '9:16': [1080, 1920], '1:1': [1080, 1080], '4:5': [1080, 1350], '21:9': [2520, 1080],
};

/** Subtitle cues of at most two lines of 42 characters, timed across the line by their share of its characters. */
export function splitCue(text: string, start: number, end: number, max = 84): SubCue[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean || end <= start) return [];
  const parts: string[] = [];
  let rest = clean;
  while (rest.length > max) {
    const window = rest.slice(0, max + 1);
    // Prefer the end of a sentence, then a comma, then a space.
    const sentence = Math.max(window.lastIndexOf('. '), window.lastIndexOf('! '), window.lastIndexOf('? '));
    const comma = window.lastIndexOf(', ');
    const space = window.lastIndexOf(' ');
    const cut = sentence > max * 0.4 ? sentence + 1 : comma > max * 0.4 ? comma + 1 : space > 0 ? space : max;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out: SubCue[] = [];
  let t = start;
  parts.forEach((p, i) => {
    const e = i === parts.length - 1 ? end : Math.round(t + ((end - start) * p.length) / total);
    out.push({ start_ms: Math.round(t), end_ms: e, text: wrap(p) });
    t = e;
  });
  return out;
}

/** Breaks a cue into two lines near the middle when it is longer than 42 characters. */
function wrap(s: string, width = 42): string {
  if (s.length <= width) return s;
  const mid = s.length / 2;
  let best = -1;
  for (let i = 0; i < s.length; i++) if (s[i] === ' ' && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i;
  return best > 0 ? `${s.slice(0, best)}\n${s.slice(best + 1)}` : s;
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
export const srtTime = (ms: number) => {
  const t = Math.max(0, Math.round(ms));
  return `${pad(Math.floor(t / 3600000))}:${pad(Math.floor(t / 60000) % 60)}:${pad(Math.floor(t / 1000) % 60)},${pad(t % 1000, 3)}`;
};
export const toSrt = (cues: SubCue[]) => cues.map((c, i) => `${i + 1}\n${srtTime(c.start_ms)} --> ${srtTime(c.end_ms)}\n${c.text}\n`).join('\n');

export function planRender(tl: Timeline, o: { aspect: string; fps?: number }): RenderPlan {
  const [width, height] = FRAME[o.aspect] ?? FRAME['16:9'];
  const fps = o.fps ?? 30;
  const clips: PlanClip[] = [];
  const shots: PlanShot[] = [];
  const subtitles: SubCue[] = [];
  const speech: [number, number][] = [];
  const hush: [number, number][] = [];
  const total = tl.duration_ms;
  const xf = tl.crossfade_ms;
  const last = tl.scenes.length - 1;

  let covered = 0;
  const gap = (until: number) => {
    if (until - covered >= 1) shots.push({ asset_id: null, start_ms: covered, duration_ms: until - covered, move: 'static', label: '' });
    covered = Math.max(covered, until);
  };
  tl.scenes.forEach((sc, i) => {
    const at = sc.start_ms;
    // The ambience bed runs a little into the next scene so the two beds cross-fade.
    if (sc.bed) {
      clips.push({
        asset_id: sc.bed.asset_id, layer: 'ambience', loop: true, duck: true, hush: true, gain_db: sc.bed.gain_db,
        start_ms: i === 0 ? 0 : Math.max(0, at - xf / 2), end_ms: i === last ? at + sc.duration_ms : Math.min(total, at + sc.duration_ms + xf / 2),
        fade_in_ms: i === 0 ? 600 : xf, fade_out_ms: i === last ? 800 : xf,
      });
    }
    for (const l of sc.lines) {
      if (l.kind === 'narration' || l.kind === 'dialogue' || l.kind === 'recitation') {
        speech.push([at + l.start_ms, at + l.start_ms + l.duration_ms]);
        if (l.asset_id) {
          clips.push({ asset_id: l.asset_id, layer: l.kind === 'recitation' ? 'recitation' : 'narration', loop: false, duck: false, hush: false, gain_db: l.gain_db,
            start_ms: at + l.start_ms, end_ms: null, fade_in_ms: 0, fade_out_ms: 0, ...(l.kind === 'recitation' ? { label: l.source_ref } : {}) });
        }
      }
      const words = l.kind === 'recitation' ? (l.text ? `(${l.source_ref}) ${l.text}` : '') : l.text;
      if (l.kind !== 'recitation' || l.text) subtitles.push(...splitCue(words, at + l.start_ms, at + l.start_ms + l.duration_ms));
    }
    for (const e of sc.effects) {
      if (!e.asset_id) continue;
      // An effect stops with its scene, as in Play scene.
      clips.push({ asset_id: e.asset_id, layer: 'effects', loop: false, duck: false, hush: true, gain_db: e.gain_db,
        start_ms: at + e.start_ms, end_ms: at + sc.duration_ms, fade_in_ms: 0, fade_out_ms: 0 });
    }
    for (const [a, b] of sc.hush ?? []) hush.push([at + a, at + b]);
    for (const s of sc.shots) {
      gap(at + s.start_ms);
      shots.push({ asset_id: s.asset_id, start_ms: at + s.start_ms, duration_ms: s.duration_ms, move: s.move, label: s.number });
      covered = at + s.start_ms + s.duration_ms;
    }
    gap(at + sc.duration_ms);
  });
  if (tl.music) {
    clips.push({ asset_id: tl.music.asset_id, layer: 'music', loop: true, duck: true, hush: true, gain_db: tl.music.gain_db,
      start_ms: 0, end_ms: total, fade_in_ms: 1000, fade_out_ms: Math.min(2000, total / 2) });
  }
  subtitles.sort((a, b) => a.start_ms - b.start_ms);
  return { language: tl.language, duration_ms: total, width, height, fps, clips, shots, subtitles, speech, duck_db: tl.levels.duck, hush };
}

/** Frame boundaries for each shot, from cumulative times, so rounding never drifts. */
export function shotFrames(plan: RenderPlan): number[] {
  return plan.shots.map(s => {
    const a = Math.round((s.start_ms * plan.fps) / 1000);
    const b = Math.round(((s.start_ms + s.duration_ms) * plan.fps) / 1000);
    return Math.max(0, b - a);
  });
}

