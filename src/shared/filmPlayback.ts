import { planRender } from '../api/renderPlan';
import type { Timeline } from './timeline';

/** Start inclusive, end exclusive, in frames (or samples when working with the mix). */
export interface Range { start: number; end: number }

export function timecode(frame: number, fps: number): string {
  const s = Math.floor(frame / fps);
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60, frame % fps]
    .map(n => String(n).padStart(2, '0')).join(':');
}

/** Map both ends independently, the same rounding rule as shotFrames in the renderer. */
export function filmSequence(timeline: Timeline, aspect: string) {
  const plan = timeline.conflicts?.length ? null : planRender(timeline, { aspect });
  const fps = plan?.fps ?? timeline.fps ?? 30;
  const frame = (ms: number) => Math.round(ms * fps / 1000);
  const scenes = timeline.scenes.map(scene => {
    const at = scene.start_ms;
    const start = frame(at), end = frame(at + scene.duration_ms);
    const shots = scene.shots.map(shot => ({
      shot, start: frame(at + shot.start_ms), end: frame(at + shot.start_ms + shot.duration_ms),
    }));
    return { scene, start, end, shots };
  });
  return { fps, plan, scenes, frames: frame(timeline.duration_ms) };
}
export type FilmSequence = ReturnType<typeof filmSequence>;

export function filmPosition(film: FilmSequence, frame: number) {
  const index = film.scenes.findIndex(s => s.start <= frame && frame < s.end);
  const current = film.scenes[index];
  if (!current) throw new RangeError('Frame outside the film.');
  const cut = current.shots.find(s => s.start <= frame && frame < s.end);
  const ms = Math.round(frame * 1000 / film.fps);
  const caption = film.plan?.subtitles.find(s => s.start_ms <= ms && ms < s.end_ms);
  const line = current.scene.lines.find(l => current.scene.start_ms + l.start_ms <= ms &&
    ms < current.scene.start_ms + l.start_ms + l.duration_ms);
  const progress = cut ? (frame - cut.start) / Math.max(1, cut.end - cut.start - 1) : 0;
  return { index, scene: current.scene, shot: cut?.shot, progress, line, caption: caption?.text ?? line?.text };
}

/** Keep loop math identical for the picture and soundtrack. Only wrap after the first pass. */
export function playbackPosition(from: number, elapsed: number, loop: Range | null): number {
  const position = from + elapsed;
  return loop && position >= loop.end ? loop.start + (position - loop.end) % (loop.end - loop.start) : position;
}
