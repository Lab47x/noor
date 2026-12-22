// The timeline: where every line, shot, ambience bed and spot effect sits in time. By default narration sets the clock:
// each spoken line plays for its voiced length (or an estimate from its word count until it is voiced), then a
// short breath of air. A shot starts with its first line and stays at least three seconds. A sound cue's effect
// plays when the next spoken line starts, moved by the cue's offset. The ambience bed loops under the scene.
// An authored cut fixes picture boundaries instead. The player and renderer use the same layout.
import { playingAsset } from './assets';
import { frameMs, type FrameRate, type TimingRevision } from '../shared/film';
import { applyPicture } from '../shared/pictureEdit';
import type { Query } from './context';
import {
  TIMING, estimateLineMs, levelsOf, readingMs, type Levels, type Timeline, type TimelineEffect, type TimelineLine, type TimelineScene, type TimelineShot,
} from '../shared/timeline';

const SPOKEN = new Set(['narration', 'dialogue', 'recitation']);
const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

export interface LineIn {
  id: string; ord: number; kind: string; text: string; speaker: string; source_ref: string;
  mix: { gain_db?: number; offset_ms?: number } | null;
  asset_id: string | null; asset_ms: number | null; license: string | null; credit: string | null;
}
export interface ShotIn { id: string; number: string; line_ids: string[]; description: string; move: string | null; keyframe_asset_id: string | null; playing: string | null }
export interface SceneIn {
  id: string; number: number; title: string; slug: string; ambience: string; mix: { ambience_db?: number } | null;
  bed: { id: string; duration_ms: number | null; license: string; credit: string | null } | null;
}

export interface PictureClock { fps: FrameRate; start: number; frames: Map<string, number> }

/**
 * Lays out one scene from its start: lines, shots, effects and when someone is speaking. Pure, for tests.
 * With `quietRecitation` (a project rule) the other sounds fall silent around recitation; otherwise they dip, as under any voice.
 */
export function layoutScene(sc: SceneIn, lines: LineIn[], shots: ShotIn[], levels: Levels, o: { quietRecitation?: boolean } & (PictureClock | { fps?: undefined }) = {}): Omit<TimelineScene, 'start_ms'> {
  const clock = o.fps ? o : undefined;
  const sorted = [...lines].sort((a, b) => a.ord - b.ord);
  // Each line belongs to a shot: the shot that lists it, or else the shot of the line before it (lines added by hand).
  const owner = new Map<string, number>();
  shots.forEach((s, i) => s.line_ids.forEach(id => { if (!owner.has(id)) owner.set(id, i); }));
  const groups: LineIn[][] = shots.length ? shots.map(() => []) : [[]];
  let last = 0;
  for (const l of sorted) {
    const i = owner.get(l.id) ?? last;
    groups[i].push(l);
    last = i;
  }

  const outLines: TimelineLine[] = [];
  const effects: TimelineEffect[] = [];
  const outShots: TimelineShot[] = [];
  const speech: [number, number][] = [];
  const hush: [number, number][] = [];
  const pendingCues: LineIn[] = [];
  let end = 0;
  const missing = { voice: 0, recitation: 0, bed: !sc.bed, effects: 0, images: 0 };

  const placeCues = (at: number) => {
    for (const cue of pendingCues.splice(0)) {
      const offset = num(cue.mix?.offset_ms);
      const cueGain = num(cue.mix?.gain_db);
      const start = Math.max(0, at + offset);
      const dur = cue.asset_ms ?? TIMING.effectFallback;
      if (!cue.asset_id) missing.effects++;
      effects.push({
        line_id: cue.id, text: cue.text, asset_id: cue.asset_id, start_ms: start, duration_ms: dur,
        gain_db: levels.effects + cueGain, cue_gain_db: cueGain, offset_ms: offset,
        credit: cue.credit, imported: cue.license === 'licensed_import' || cue.license === 'user_recording',
      });
      end = Math.max(end, start + Math.min(dur, TIMING.maxEffectTail));
    }
  };

  let t = 0, frame = clock?.start ?? 0, free = 0;
  groups.forEach((group, gi) => {
    const shotStart = t;
    let lt = Math.max(free, shotStart + (gi === 0 ? TIMING.leadIn : 0));
    for (const l of group) {
      if (l.kind === 'sfx_cue') { if (l.text.trim() || l.asset_id) pendingCues.push(l); continue; }
      if (l.kind === 'music_cue') continue;
      if (l.kind === 'on_screen_text') {
        const d = readingMs(l.text);
        outLines.push({ id: l.id, kind: l.kind, ord: l.ord, text: l.text, speaker: '', source_ref: '', start_ms: lt, duration_ms: d, asset_id: null, estimated: false, gain_db: 0 });
        end = Math.max(end, lt + d);
        continue;
      }
      if (!SPOKEN.has(l.kind)) continue;
      const isRec = l.kind === 'recitation';
      if (!l.asset_id) { if (isRec) missing.recitation++; else if (l.text.trim()) missing.voice++; }
      if (!isRec && !l.text.trim() && !l.asset_id) continue;
      const voiced = l.asset_id && l.asset_ms ? l.asset_ms : null;
      const d = voiced ?? estimateLineMs(l.kind, l.text);
      placeCues(lt);
      outLines.push({
        id: l.id, kind: l.kind, ord: l.ord, text: l.text, speaker: l.speaker, source_ref: l.source_ref,
        start_ms: lt, duration_ms: d, asset_id: l.asset_id, estimated: voiced === null, gain_db: isRec ? levels.recitation : levels.narration,
      });
      speech.push([lt, lt + d]);
      if (isRec && o.quietRecitation) hush.push([Math.max(0, lt - TIMING.recitationQuiet), lt + d + TIMING.recitationQuiet]);
      lt += d + TIMING.air;
      free = lt;
    }
    let shotEnd = Math.max(lt, shotStart + TIMING.minShot);
    if (clock) {
      frame += clock.frames.get(shots[gi]?.id ?? sc.id)!;
      shotEnd = frameMs(frame, clock.fps) - frameMs(clock.start, clock.fps);
    }
    if (shots[gi]) {
      const s = shots[gi];
      const art = s.keyframe_asset_id ?? s.playing;
      if (!art) missing.images++;
      outShots.push({ id: s.id, number: s.number, start_ms: shotStart, duration_ms: shotEnd - shotStart, asset_id: art, picked: !!s.keyframe_asset_id, move: s.move || 'push', description: s.description });
    }
    t = shotEnd;
  });
  // Cues after the last spoken line play as the scene ends.
  placeCues(Math.max(0, t - TIMING.air));
  const duration = clock ? t : Math.max(t + TIMING.tail, end + 300, TIMING.minShot);
  const overflow = clock ? Math.max(end, speech.at(-1)?.[1] ?? 0, hush.at(-1)?.[1] ?? 0) - t : 0;
  // Hold the last shot to the end of the scene.
  if (outShots.length) { const lastShot = outShots[outShots.length - 1]; lastShot.duration_ms = duration - lastShot.start_ms; }
  const ambienceDb = num(sc.mix?.ambience_db);
  return {
    id: sc.id, number: sc.number, title: sc.title, slug: sc.slug, ambience: sc.ambience, duration_ms: duration, ambience_db: ambienceDb,
    bed: sc.bed ? { asset_id: sc.bed.id, duration_ms: sc.bed.duration_ms, gain_db: levels.ambience + ambienceDb,
      imported: sc.bed.license !== 'generated', credit: sc.bed.credit } : null,
    lines: outLines, effects, shots: outShots, speech, hush, missing,
    ...(overflow > 0 ? { overflow_ms: overflow } : {}),
  };
}

/** The whole story's timeline in one language, from the working script and the media chosen for it. */
export async function buildTimeline(sql: Query, projectId: string, o: { language?: string } = {}): Promise<Timeline | null> {
  const [p] = await sql<{ source_language: string; music: string | null; quiet: boolean | null }[]>`
    SELECT pr.source_language, r.rules->>'music' AS music, (r.rules->>'recitation_quiet')::boolean AS quiet FROM projects pr LEFT JOIN project_effective_rules r ON r.project_id = pr.id WHERE pr.id = ${projectId}`;
  if (!p) return null;
  const language = o.language || p.source_language;
  const [tl] = await sql<{ levels: unknown }[]>`SELECT levels FROM timelines WHERE project_id = ${projectId} AND language = ${language}`;
  const levels = levelsOf(tl?.levels);
  const musicAllowed = !!p.music && p.music !== 'none';
  const [cs] = await sql<{ id: string }[]>`SELECT id FROM current_scripts WHERE project_id = ${projectId}`;
  const base: Timeline = { project_id: projectId, language, levels, duration_ms: 0, crossfade_ms: TIMING.crossfade, music: null, music_allowed: musicAllowed, scenes: [] };
  if (!cs) return base;
  base.script_id = cs.id;
  const [timing] = await sql<(TimingRevision & { sound_shots: TimingRevision['shots'] | null })[]>`
    SELECT t.id, t.version, t.parent_id, t.fps, t.shots, t.picture_only, anchor.shots AS sound_shots
    FROM film_timing_revisions t LEFT JOIN film_timing_revisions anchor
      ON anchor.id = t.sound_revision_id AND anchor.script_id = t.script_id
    WHERE t.script_id = ${cs.id} ORDER BY t.version DESC LIMIT 1`;
  if (timing) base.timing_revision = timing.id;

  const scenes = await sql<(Omit<SceneIn, 'bed'> & { bed_id: string | null; bed_ms: number | null; bed_license: string | null; bed_credit: string | null })[]>`
    SELECT sc.id, sc.number, sc.title, sc.slug, sc.ambience, sc.mix,
           b.id AS bed_id, b.duration_ms AS bed_ms, b.license AS bed_license, b.license_credit AS bed_credit
    FROM scenes sc
    LEFT JOIN LATERAL (${playingAsset(sql, { owner: 'scene_id', id: sql`sc.id`, kind: 'audio_sfx' })}) b ON true
    WHERE sc.script_id = ${cs.id} ORDER BY sc.number`;
  const lines = await sql<(LineIn & { scene_id: string })[]>`
    SELECT l.id, l.scene_id, l.ord, l.kind, l.text, l.speaker_label AS speaker, l.source_ref, l.mix,
           a.id AS asset_id, a.duration_ms AS asset_ms, a.license, a.license_credit AS credit
    FROM lines l JOIN scenes sc ON sc.id = l.scene_id
    LEFT JOIN LATERAL (${playingAsset(sql, {
      owner: 'line_id', id: sql`l.id`, language,
      kind: sql`CASE l.kind WHEN 'recitation' THEN 'audio_recitation' WHEN 'sfx_cue' THEN 'audio_sfx' ELSE 'audio_voice' END`,
    })}) a ON true
    WHERE sc.script_id = ${cs.id} ORDER BY sc.number, l.ord`;
  const shots = await sql<(ShotIn & { scene_id: string })[]>`
    SELECT sh.id, sh.scene_id, sh.number, sh.line_ids, sh.description, sh.camera->>'move' AS move, sh.keyframe_asset_id,
           (SELECT a.id FROM (${playingAsset(sql, { owner: 'shot_id', id: sql`sh.id`, kind: 'image' })}) a) AS playing
    FROM shots sh JOIN scenes sc ON sc.id = sh.scene_id
    WHERE sc.script_id = ${cs.id} ORDER BY sc.number, string_to_array(sh.number, '.')::int[]`;

  let at = 0, frame = 0;
  // Recreate the original sound clock before overlaying a picture-only trim.
  // A NULL anchor means narration still drives the scene lengths and cues.
  const clock = timing?.picture_only ? timing.sound_shots : timing?.shots;
  const byId = new Map(clock?.map(s => [s.id, s.frames]));
  if (timing?.fps) {
    const ids = scenes.flatMap(sc => {
      const sceneShots = shots.filter(s => s.scene_id === sc.id);
      return sceneShots.length ? sceneShots.map(s => s.id) : [sc.id];
    });
    if (timing.shots.length !== ids.length || ids.some((id, i) => id !== timing.shots[i]?.id || (clock && !byId.has(id)))) {
      base.conflicts = ['The storyboard changed. Review the new shot order and save timing again.'];
    } else if (clock) base.fps = timing.fps;
  }
  for (const sc of scenes) {
    const sceneShots = shots.filter(s => s.scene_id === sc.id);
    const laid = layoutScene(
      { ...sc, bed: sc.bed_id ? { id: sc.bed_id, duration_ms: sc.bed_ms, license: sc.bed_license ?? 'generated', credit: sc.bed_credit } : null },
      lines.filter(l => l.scene_id === sc.id), sceneShots, levels,
      base.fps ? { fps: base.fps, start: frame, frames: byId, quietRecitation: !!p.quiet } : { quietRecitation: !!p.quiet });
    if (laid.overflow_ms) (base.conflicts ??= []).push(`Scene ${sc.number} needs ${laid.overflow_ms} ms more picture for sound or text. Extend the cut before export.`);
    if (base.fps) frame += sceneShots.length
      ? sceneShots.reduce((n, s) => n + byId.get(s.id)!, 0) : byId.get(sc.id)!;
    base.scenes.push({ ...laid, start_ms: at });
    at += laid.duration_ms;
  }
  base.duration_ms = at;
  if (musicAllowed) {
    const [m] = await sql<{ id: string; duration_ms: number | null; license_credit: string | null }[]>`
      SELECT id, duration_ms, license_credit FROM (${playingAsset(sql, {
        owner: 'project_id', id: projectId, kind: 'audio_music', where: p.music === 'imported' ? sql`AND x.license <> 'generated'` : undefined,
      })}) m`;
    if (m) base.music = { asset_id: m.id, duration_ms: m.duration_ms, gain_db: levels.music, credit: m.license_credit };
  }
  if (timing?.picture_only && timing.fps && !base.conflicts?.length) {
    const edited = applyPicture(base, timing.fps, timing.shots);
    if (edited) return edited;
    base.conflicts = ['The soundtrack changed length. Review the picture and save the timing again.'];
  }
  return base;
}
