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
  /** A recitation line without a voice or a recording (or without a known length) holds this long. */
  recitationFallback: 8000,
  /** Where a project asks for silence around recitation: from this long before the line until this long after it. */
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
  /** The picture is shorter than the sound or on-screen text. Never export a truncated performance. */
  overflow_ms?: number;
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
  /** Where the project asks for silence around recitation: ambience, effects and music fall silent here (from the scene's start). */
  hush: [number, number][];
  missing: { voice: number; recitation: number; bed: boolean; effects: number; images: number };
}
export interface Timeline {
  /** Identifies the actual picture and sound reviewed by the creator, including automatic timing. */
  review_key?: string;
  script_id?: string;
  timing_revision?: string;
  fps?: import('./film').FrameRate;
  conflicts?: string[];
  project_id: string; language: string; levels: Levels; duration_ms: number; crossfade_ms: number;
  music: { asset_id: string; duration_ms: number | null; gain_db: number; credit: string | null } | null;
  music_allowed: boolean;
  scenes: TimelineScene[];
}
