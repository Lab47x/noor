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
} as const;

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
