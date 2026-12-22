import { frameMs, MAX_SHOT_FRAMES, type FrameRate, type TimedShot } from './film';
import type { Timeline } from './timeline';

// Local editing has a deliberately small vocabulary. Never interpret a question, a
// negation, a request for another shot, or an additional creative task as a cut.
export function parsePictureEdit(message: string, fps: number): number | string | null {
  const body = message.toLowerCase().trim().replace(/\s+/g, ' ');
  const match = /^(?:please )?(hold|extend|lengthen|shorten|trim) (?:this|the current|the selected) shot\b(.*)$/.exec(body);
  if (!match) return null;
  const amount = /^ (?:(longer|shorter) )?(?:(?:for|by|another|an extra) )?(half(?: a)?|½|one|two|\d+(?:\.\d+)?|\.\d+)\s*(seconds?|secs?|s|frames?|f)(?: (longer|shorter|more))?(.*)$/.exec(match[2]);
  // Open-ended direction such as "hold this shot until the rain stops" belongs
  // to the selected frame. Let the normal note workflow keep the entire message.
  if (!amount) return null;
  const [, prefix, raw, unit, direction, extra] = amount;
  const shorter = match[1] === 'shorten' || match[1] === 'trim';
  if ([prefix, direction].some(d => d && shorter !== (d === 'shorter'))) return null;
  const keep = extra.replace(/^[.,! ]+|[.! ]+$/g, '');
  if (keep) {
    const item = /^(?:the )?(?:music|audio|sound|full duration|duration|overall duration|total duration|runtime|running time)(?: (?:unchanged|the same|in place))?$/;
    if (!/^(and )?keep /.test(keep) || !keep.replace(/^(and )?keep /, '').split(' and ').every(s => item.test(s))) return null;
  }
  const count = raw.startsWith('half') || raw === '½' ? 0.5 : raw === 'one' ? 1 : raw === 'two' ? 2 : Number(raw);
  const frames = unit.startsWith('s') ? Math.round(count * fps) : count;
  if (!Number.isSafeInteger(frames) || frames < 1) return 'Choose at least one whole frame.';
  return shorter ? -frames : frames;
}

/** Keep the sound clock and all scene boundaries, including automatic sub-frame times.
 * Return null if upstream changes would require moving an edit into another scene. */
export function applyPicture(tl: Timeline, fps: FrameRate, shots: TimedShot[]): Timeline | null {
  let cursor = 0, index = 0;
  const scenes = [];
  for (const sc of tl.scenes) {
    let start = 0;
    const pictures = [];
    for (const shot of sc.shots) {
      const cut = shots[index++];
      if (cut?.id !== shot.id) return null;
      cursor += cut.frames;
      const before = shot.start_ms + shot.duration_ms;
      const end = Math.round((sc.start_ms + before) * fps / 1000) === cursor
        ? before : frameMs(cursor, fps) - sc.start_ms;
      if (end <= start) return null;
      pictures.push({ ...shot, start_ms: start, duration_ms: end - start });
      start = end;
    }
    if (!sc.shots.length) {
      const gap = shots[index++];
      if (gap?.id !== sc.id) return null;
      cursor += gap.frames;
    }
    if (cursor !== Math.round((sc.start_ms + sc.duration_ms) * fps / 1000)) return null;
    scenes.push({ ...sc, shots: pictures });
  }
  return shots.length === index ? { ...tl, scenes, fps } : null;
}

/** Shift just the selected shot's outgoing cut by borrowing frames from its neighbour. */
export function pictureEdit(tl: Timeline, frame: number, body: string) {
  const fps = tl.fps ?? 30;
  const delta = parsePictureEdit(body, fps);
  if (delta === null) return null;
  if (typeof delta === 'string') return { error: delta };
  if (tl.conflicts?.length) return { error: 'Resolve the timing conflicts before previewing a cut.' };
  const at = (ms: number) => Math.round(ms * fps / 1000);
  const scene = tl.scenes.find(s => at(s.start_ms) <= frame && frame < at(s.start_ms + s.duration_ms));
  const index = scene?.shots.findIndex(s => at(scene.start_ms + s.start_ms + s.duration_ms) > frame) ?? -1;
  const left = scene?.shots[index], right = scene?.shots[index + 1];
  if (!scene || !left) return { error: 'Move to a shot with a storyboard first.' };
  if (!right) return { error: 'Choose a shot followed by another in this scene. Moving a scene boundary could shift the soundtrack.' };
  const start = at(scene.start_ms + left.start_ms);
  const cut = at(scene.start_ms + right.start_ms);
  const end = at(scene.start_ms + right.start_ms + right.duration_ms);
  const next = cut + delta;
  if (next <= start || next >= end) return { error: 'Each shot needs at least one frame. Try a smaller change.' };
  const shots = tl.scenes.flatMap(sc => (sc.shots.length ? sc.shots : [{ ...sc, start_ms: 0 }])
    .map(s => {
      const from = sc.start_ms + s.start_ms;
      return { id: s.id, frames: at(from + s.duration_ms) - at(from) + (s.id === left.id ? delta : s.id === right.id ? -delta : 0) };
    }));
  if (shots.some(s => s.frames < 1 || s.frames > MAX_SHOT_FRAMES) || shots.length > 10000 || at(tl.duration_ms) > fps * 86400)
    return { error: 'This edit exceeds the film timing limits.' };
  const preview = applyPicture(tl, fps, shots);
  if (!preview) return { error: 'The picture cannot move without shifting the sound.' };
  // An unsaved preview has no review key. Frame notes and tasks belong to the saved cut.
  delete preview.review_key;
  const count = Math.abs(delta) + (Math.abs(delta) === 1 ? ' frame' : ' frames');
  const summary = 'Shot ' + left.number + (delta > 0 ? ' gains ' : ' loses ') + count +
    ' and ' + right.number + (delta > 0 ? ' loses ' : ' gains ') + count + '. Sound and total duration stay fixed.';
  return { edit: { frame, body, preview, fps, shots, summary, cut, next,
    range: { start: Math.max(start, Math.min(cut, next) - fps), end: Math.min(end, Math.max(cut, next) + fps) } } };
}
export type PictureEdit = NonNullable<NonNullable<ReturnType<typeof pictureEdit>>['edit']>;
