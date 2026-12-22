import { z } from 'zod';

export const FRAME_RATES = [24, 25, 30, 60] as const;
export type FrameRate = typeof FRAME_RATES[number];
export const MAX_SHOT_FRAMES = 216000;
export const TimingInput = z.strictObject({
  script_id: z.uuid(),
  expected_revision: z.uuid().nullable(),
  restore_revision: z.uuid().optional(),
  fps: z.literal(FRAME_RATES).nullable(),
  shots: z.array(z.strictObject({ id: z.uuid(), frames: z.int().min(1).max(MAX_SHOT_FRAMES) })).max(10000),
}).refine(v => v.fps === null ? !v.shots.length : !!v.shots.length, 'Automatic timing has no frame overrides');

export type TimedShot = z.infer<typeof TimingInput>['shots'][number];
export interface TimingRevision {
  id: string; version: number; parent_id: string | null; fps: FrameRate | null; shots: TimedShot[];
  picture_only?: boolean;
}
export interface TimingSheet {
  script_id: string; revisions: TimingRevision[];
  previous?: { script_version: number; version: number; fps: FrameRate; matched: TimedShot[] };
  shots: { id: string; number: string; description: string; duration_ms: number }[];
  conflicts: string[];
}

/** Frame ranges include their start, exclude their end. Never accumulate rounded shot durations. */
export function frameRanges(shots: readonly TimedShot[]) {
  let next = 0;
  return shots.map(({ id, frames }) => {
    const start = next;
    next += frames;
    return { id, start, end: next };
  });
}

export function frameMs(frame: number, fps: FrameRate) {
  return Math.round(frame * 1000 / fps);
}

/** Quantise the cut points, keeping the last cut on the nearest frame. */
export function toFrames(shots: TimingSheet['shots'], fps: FrameRate): TimedShot[] {
  let at = 0, prev = 0;
  return shots.map(({ id, duration_ms }) => {
    at += duration_ms;
    const end = Math.max(prev + 1, Math.round(at * fps / 1000));
    const frames = end - prev;
    prev = end;
    return { id, frames };
  });
}
