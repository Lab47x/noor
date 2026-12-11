// The mix: how a project's sound layers sit together. Narration sets the clock; ambience and music sit under it
// and dip (duck) while someone speaks; spot effects play at the line they belong to. Shared by the backend that
// builds the timeline and the Play scene preview that plays it, so both hear the same thing.
import { z } from 'zod';

export const LAYERS = ['narration', 'recitation', 'ambience', 'effects', 'music'] as const;
export type Layer = (typeof LAYERS)[number];
export const LAYER_LABEL: Record<Layer, string> = {
  narration: 'Narration and dialogue', recitation: 'Recitation', ambience: 'Ambience', effects: 'Effects', music: 'Music',
};

const Db = z.number().min(-40).max(6);
const Duck = z.number().min(0).max(24);
/** Level per layer in dB (0 = as recorded), and how far ambience and music dip under speech. */
export const LevelsSchema = z.object({
  narration: Db.default(0),
  recitation: Db.default(0),
  ambience: Db.default(-10),
  effects: Db.default(-8),
  music: Db.default(-12),
  duck: Duck.default(8),
});
/** A change to some levels: the ones left out keep their saved value (no defaults filled in). */
export const LevelsPatchSchema = z.object({ narration: Db, recitation: Db, ambience: Db, effects: Db, music: Db, duck: Duck }).partial();
export type Levels = z.infer<typeof LevelsSchema>;
export const DEFAULT_LEVELS: Levels = LevelsSchema.parse({});

/** Reads timelines.levels; anything missing or unreadable falls back to the defaults. */
export function levelsOf(raw: unknown): Levels {
  const r = LevelsSchema.safeParse(raw ?? {});
  if (r.success) return r.data;
  const out = { ...DEFAULT_LEVELS };
  if (raw && typeof raw === 'object') {
    for (const k of Object.keys(DEFAULT_LEVELS) as (keyof Levels)[]) {
      const one = LevelsSchema.shape[k].safeParse((raw as Record<string, unknown>)[k]);
      if (one.success) out[k] = one.data;
    }
  }
  return out;
}

// ---- the story clock: how long things take, until a voice, a recording or a sound says otherwise

/** Narration pace when a line has no voice yet; the placeholder voice reads at it too. */
export const WORDS_PER_MINUTE = 148;

/** Timing rules, in milliseconds. */
export const TIMING = {
  /** Quiet before the first line of a scene, so the ambience sets the place. */
  leadIn: 600,
  /** Air after each spoken line. */
  air: 400,
  /** Extra quiet after the last line of a scene. */
  tail: 600,
  /** The shortest time a shot stays on screen. */
  minShot: 3000,
  /** Ambience beds cross-fade between scenes. */
  crossfade: 1000,
  /** A recitation line without a recording (or without a known length) holds this long. */
  recitationFallback: 8000,
  /** Nothing else sounds from this long before a recitation line until this long after it. */
  recitationQuiet: 400,
  /** A sound cue after the last line keeps the scene open until it ends, up to this long. */
  maxEffectTail: 10000,
  /** A sound cue without its effect yet holds this long. */
  effectFallback: 4000,
  /** The shortest a spoken line lasts, however few its words. */
  minSpeech: 800,
  /** On-screen text stays up this long per word, and at least minReading. */
  readingPerWord: 350,
  minReading: 2500,
} as const;

const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/** How long words take to say at the narration pace. */
export const speechMs = (text: string) => Math.round((wordCount(text) / WORDS_PER_MINUTE) * 60_000);

/** How long on-screen text stays up to be read. */
export const readingMs = (text: string) => Math.max(TIMING.minReading, wordCount(text) * TIMING.readingPerWord);

/**
 * How long a line holds before it has a voice or a recording: a recitation line its fallback, narration and dialogue
 * their words at the narration pace. Other kinds (sound and music cues, on-screen text) take no speaking time.
 */
export function estimateLineMs(kind: string, text: string): number {
  if (kind === 'recitation') return TIMING.recitationFallback;
  if (kind === 'narration' || kind === 'dialogue') return Math.max(TIMING.minSpeech, speechMs(text));
  return 0;
}

type Size = { width: number; height: number };
/**
 * The picture for each aspect ratio: the frame a render writes, and the size images are drawn at (square and 4:5
 * images are drawn larger than the render and scaled down, which leaves room for the camera move).
 */
export const FRAMES: Record<string, { render: Size; draw: Size }> = {
  '16:9': { render: { width: 1920, height: 1080 }, draw: { width: 1920, height: 1080 } },
  '9:16': { render: { width: 1080, height: 1920 }, draw: { width: 1080, height: 1920 } },
  '1:1': { render: { width: 1080, height: 1080 }, draw: { width: 1440, height: 1440 } },
  '4:5': { render: { width: 1080, height: 1350 }, draw: { width: 1152, height: 1440 } },
  '21:9': { render: { width: 2520, height: 1080 }, draw: { width: 2520, height: 1080 } },
};
/** The frame for a project's aspect ratio (16:9 when it is not one Noor knows). */
export const frameFor = (aspect: string) => FRAMES[aspect] ?? FRAMES['16:9'];

// ---- how the mix and the picture move: the render and Play scene both read these

/**
 * Ambience and music dip under speech: from `before` ms ahead of a line until `after` ms past it, falling with an
 * `attack` time constant and coming back with a `release` one (ms).
 */
export const DUCK = { before: 150, after: 120, attack: 60, release: 180 } as const;
/** Around recitation everything else falls silent, with these time constants (ms). */
export const HUSH = { down: 30, up: 120 } as const;
/** Fades at the story's start and end (ms). Between scenes, beds cross-fade over the timeline's crossfade_ms. */
export const FADES = { bedIn: 600, bedOut: 800, musicIn: 1000, musicOut: 2000 } as const;

/** When a sound plays on the story's clock, with linear fades at either end. */
export interface Span { start_ms: number; end_ms: number; fade_in_ms: number; fade_out_ms: number }

/** A scene's ambience bed: it runs half a cross-fade into the scenes either side, and fades at the story's ends. */
export function bedSpan(sc: { start_ms: number; duration_ms: number }, story: { duration_ms: number; crossfade_ms: number }): Span {
  const end = sc.start_ms + sc.duration_ms;
  const first = sc.start_ms <= 0, last = end >= story.duration_ms;
  const xf = story.crossfade_ms;
  return {
    start_ms: first ? 0 : Math.max(0, sc.start_ms - xf / 2), end_ms: last ? end : Math.min(story.duration_ms, end + xf / 2),
    fade_in_ms: first ? FADES.bedIn : xf, fade_out_ms: last ? FADES.bedOut : xf,
  };
}

/** The music track: under the whole story, fading in at the start and out at the end. */
export const musicSpan = (storyMs: number): Span => ({ start_ms: 0, end_ms: storyMs, fade_in_ms: FADES.musicIn, fade_out_ms: Math.min(FADES.musicOut, storyMs / 2) });

/** A span's level from 0 to 1 at a moment on the story's clock. */
export function spanGain(s: Span, t: number): number {
  if (t < s.start_ms || t >= s.end_ms) return 0;
  let g = 1;
  if (s.fade_in_ms > 0) g = Math.min(g, (t - s.start_ms) / s.fade_in_ms);
  if (s.fade_out_ms > 0) g = Math.min(g, (s.end_ms - t) / s.fade_out_ms);
  return g;
}

/**
 * A shot's slow camera move: the zoom from start to end, and where the view's centre sits (x across, y down) as a
 * share of the room the zoom leaves, from -1 (left or top) to 1 (right or bottom).
 */
export interface CameraMove { zoom: [number, number]; x: [number, number]; y: [number, number] }
export const CAMERA_MOVES: Record<string, CameraMove> = {
  push: { zoom: [1, 1.1], x: [0, 0], y: [0, 0] },
  pull: { zoom: [1.1, 1], x: [0, 0], y: [0, 0] },
  static: { zoom: [1.02, 1.02], x: [0, 0], y: [0, 0] },
  'pan-l': { zoom: [1.08, 1.08], x: [0.9, -0.9], y: [0, 0] },
  'pan-r': { zoom: [1.08, 1.08], x: [-0.9, 0.9], y: [0, 0] },
  tilt: { zoom: [1.08, 1.08], x: [0, 0], y: [-0.9, 0.9] },
};
/** The camera move for a shot (a slow push when the move is not one Noor knows). */
export const cameraMove = (move: string) => CAMERA_MOVES[move] ?? CAMERA_MOVES.push;

export const SceneMixSchema = z.object({ ambience_db: z.number().min(-24).max(12).optional() });
export const CueMixSchema = z.object({ gain_db: z.number().min(-24).max(12).optional(), offset_ms: z.number().int().min(-5000).max(10000).optional() });

export const dbToGain = (db: number) => Math.pow(10, db / 20);

export interface TimelineLine {
  id: string; kind: string; ord: number; text: string; speaker: string; source_ref: string;
  /** From the scene's start. */
  start_ms: number; duration_ms: number;
  /** The voice or recitation recording that plays, or null when there is none yet. */
  asset_id: string | null;
  /** True when the length is a guess from the word count (not voiced yet). */
  estimated: boolean;
  gain_db: number;
}
export interface TimelineEffect {
  line_id: string; text: string; asset_id: string | null; start_ms: number; duration_ms: number;
  gain_db: number; cue_gain_db: number; offset_ms: number; credit: string | null; imported: boolean;
}
export interface TimelineShot { id: string; number: string; start_ms: number; duration_ms: number; asset_id: string | null; picked: boolean; move: string; description: string }
export interface TimelineBed { asset_id: string; duration_ms: number | null; gain_db: number; imported: boolean; credit: string | null }
export interface TimelineScene {
  id: string; number: number; title: string; slug: string; ambience: string;
  /** From the start of the story. */
  start_ms: number; duration_ms: number;
  ambience_db: number;
  bed: TimelineBed | null;
  lines: TimelineLine[];
  effects: TimelineEffect[];
  shots: TimelineShot[];
  /** When someone speaks (narration, dialogue, recitation): ambience and music dip here. */
  speech: [number, number][];
  /** Recitation, with TIMING.recitationQuiet either side: ambience, effects and music fall silent (from the scene's start). */
  hush: [number, number][];
  missing: { voice: number; recitation: number; bed: boolean; effects: number; images: number };
}
export interface Timeline {
  project_id: string; language: string; levels: Levels; duration_ms: number; crossfade_ms: number;
  music: { asset_id: string; duration_ms: number | null; gain_db: number; credit: string | null } | null;
  music_allowed: boolean;
  scenes: TimelineScene[];
}
