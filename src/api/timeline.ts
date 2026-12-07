// The timeline: where every line, shot, ambience bed and spot effect sits in time. Narration sets the clock:
// each spoken line plays for its voiced length (or an estimate from its word count until it is voiced), then a
// short breath of air. A shot starts with its first line and stays at least three seconds. A sound cue's effect
// plays when the next spoken line starts, moved by the cue's offset. The ambience bed loops under the scene.
// The Play scene preview plays this, and the render (next step) will write the same thing to a file.
import type { Sql } from './context';
import { speechMs } from './script';
import {
  TIMING, levelsOf, type Levels, type Timeline, type TimelineEffect, type TimelineLine, type TimelineScene, type TimelineShot,
} from '../shared/timeline';

const SPOKEN = new Set(['narration', 'dialogue', 'recitation']);
const readingMs = (s: string) => Math.max(2500, s.trim().split(/\s+/).filter(Boolean).length * 350);
const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

export interface LineIn {
  id: string; ord: number; kind: string; text: string; speaker: string; source_ref: string;
  mix: { gain_db?: number; offset_ms?: number } | null;
  asset_id: string | null; asset_ms: number | null; license: string | null; credit: string | null;
}
export interface ShotIn { id: string; number: string; line_ids: string[]; description: string; move: string | null; keyframe_asset_id: string | null; first_candidate: string | null }
export interface SceneIn {
  id: string; number: number; title: string; slug: string; ambience: string; mix: { ambience_db?: number } | null;
  bed: { id: string; duration_ms: number | null; license: string; credit: string | null } | null;
}

/** Lays out one scene from its start: lines, shots, effects and when someone is speaking. Pure, for tests. */
export function layoutScene(sc: SceneIn, lines: LineIn[], shots: ShotIn[], levels: Levels): Omit<TimelineScene, 'start_ms'> {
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
      const dur = cue.asset_ms ?? 4000;
      if (!cue.asset_id) missing.effects++;
      effects.push({
        line_id: cue.id, text: cue.text, asset_id: cue.asset_id, start_ms: start, duration_ms: dur,
        gain_db: levels.effects + cueGain, cue_gain_db: cueGain, offset_ms: offset,
        credit: cue.credit, imported: cue.license === 'licensed_import' || cue.license === 'user_recording',
      });
      end = Math.max(end, start + Math.min(dur, TIMING.maxEffectTail));
    }
  };

  let t = 0;
  groups.forEach((group, gi) => {
    const shotStart = t;
    let lt = shotStart + (gi === 0 ? TIMING.leadIn : 0);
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
      const d = voiced ?? (isRec ? TIMING.recitationFallback : Math.max(800, speechMs(l.text)));
      placeCues(lt);
      outLines.push({
        id: l.id, kind: l.kind, ord: l.ord, text: l.text, speaker: l.speaker, source_ref: l.source_ref,
        start_ms: lt, duration_ms: d, asset_id: l.asset_id, estimated: voiced === null, gain_db: isRec ? levels.recitation : levels.narration,
      });
      speech.push([lt, lt + d]);
      // Nothing sits under a recitation line: the other sounds fall silent around it.
      if (isRec) hush.push([Math.max(0, lt - TIMING.recitationQuiet), lt + d + TIMING.recitationQuiet]);
      lt += d + TIMING.air;
    }
    const shotEnd = Math.max(lt, shotStart + TIMING.minShot);
    if (shots[gi]) {
      const s = shots[gi];
      const art = s.keyframe_asset_id ?? s.first_candidate;
      if (!art) missing.images++;
      outShots.push({ id: s.id, number: s.number, start_ms: shotStart, duration_ms: shotEnd - shotStart, asset_id: art, picked: !!s.keyframe_asset_id, move: s.move || 'push', description: s.description });
    }
    t = shotEnd;
  });
  // Cues after the last spoken line play as the scene ends.
  placeCues(Math.max(0, t - TIMING.air));
  const duration = Math.max(t + TIMING.tail, end + 300, TIMING.minShot);
  // Hold the last shot to the end of the scene.
  if (outShots.length) { const lastShot = outShots[outShots.length - 1]; lastShot.duration_ms = duration - lastShot.start_ms; }
  const ambienceDb = num(sc.mix?.ambience_db);
  return {
    id: sc.id, number: sc.number, title: sc.title, slug: sc.slug, ambience: sc.ambience, duration_ms: duration, ambience_db: ambienceDb,
    bed: sc.bed ? { asset_id: sc.bed.id, duration_ms: sc.bed.duration_ms, gain_db: levels.ambience + ambienceDb,
      imported: sc.bed.license !== 'generated', credit: sc.bed.credit } : null,
    lines: outLines, effects, shots: outShots, speech, hush, missing,
  };
}

/** The whole story's timeline in one language, from the working script and the media chosen for it. */
export async function buildTimeline(sql: Sql, projectId: string, o: { language?: string } = {}): Promise<Timeline | null> {
  const [p] = await sql<{ source_language: string; music: string | null }[]>`
    SELECT pr.source_language, r.rules->>'music' AS music FROM projects pr LEFT JOIN project_effective_rules r ON r.project_id = pr.id WHERE pr.id = ${projectId}`;
  if (!p) return null;
  const language = o.language || p.source_language;
  const [tl] = await sql<{ levels: unknown }[]>`SELECT levels FROM timelines WHERE project_id = ${projectId} AND language = ${language}`;
  const levels = levelsOf(tl?.levels);
  const musicAllowed = !!p.music && p.music !== 'none';
  const [cs] = await sql<{ id: string }[]>`SELECT id FROM current_scripts WHERE project_id = ${projectId}`;
  const base: Timeline = { project_id: projectId, language, levels, duration_ms: 0, crossfade_ms: TIMING.crossfade, music: null, music_allowed: musicAllowed, scenes: [] };
  if (!cs) return base;

  const scenes = await sql<(Omit<SceneIn, 'bed'> & { bed_id: string | null; bed_ms: number | null; bed_license: string | null; bed_credit: string | null })[]>`
    SELECT sc.id, sc.number, sc.title, sc.slug, sc.ambience, sc.mix,
           b.id AS bed_id, b.duration_ms AS bed_ms, b.license AS bed_license, b.license_credit AS bed_credit
    FROM scenes sc
    LEFT JOIN LATERAL (
      SELECT a.id, a.duration_ms, a.license, a.license_credit FROM assets a
      WHERE a.scene_id = sc.id AND a.kind = 'audio_sfx' AND a.status <> 'rejected'
      ORDER BY (a.status = 'selected') DESC, a.created_at DESC LIMIT 1) b ON true
    WHERE sc.script_id = ${cs.id} ORDER BY sc.number`;
  const lines = await sql<(LineIn & { scene_id: string })[]>`
    SELECT l.id, l.scene_id, l.ord, l.kind, l.text, l.speaker_label AS speaker, l.source_ref, l.mix,
           a.id AS asset_id, a.duration_ms AS asset_ms, a.license, a.license_credit AS credit
    FROM lines l JOIN scenes sc ON sc.id = l.scene_id
    LEFT JOIN LATERAL (
      SELECT x.id, x.duration_ms, x.license, x.license_credit FROM assets x
      WHERE x.line_id = l.id AND x.status <> 'rejected'
        AND x.kind = CASE l.kind WHEN 'recitation' THEN 'audio_recitation' WHEN 'sfx_cue' THEN 'audio_sfx' ELSE 'audio_voice' END
        AND (l.kind <> 'recitation' OR x.status = 'selected')
        AND (x.kind <> 'audio_voice' OR x.language IS NULL OR x.language = ${language})
      ORDER BY (x.status = 'selected') DESC, x.created_at DESC LIMIT 1) a ON true
    WHERE sc.script_id = ${cs.id} ORDER BY sc.number, l.ord`;
  const shots = await sql<(ShotIn & { scene_id: string })[]>`
    SELECT sh.id, sh.scene_id, sh.number, sh.line_ids, sh.description, sh.camera->>'move' AS move, sh.keyframe_asset_id,
           (SELECT a.id FROM assets a WHERE a.shot_id = sh.id AND a.kind = 'image' AND a.status <> 'rejected' ORDER BY a.created_at LIMIT 1) AS first_candidate
    FROM shots sh JOIN scenes sc ON sc.id = sh.scene_id
    WHERE sc.script_id = ${cs.id} ORDER BY sc.number, string_to_array(sh.number, '.')::int[]`;

  let at = 0;
  for (const sc of scenes) {
    const laid = layoutScene(
      { ...sc, bed: sc.bed_id ? { id: sc.bed_id, duration_ms: sc.bed_ms, license: sc.bed_license ?? 'generated', credit: sc.bed_credit } : null },
      lines.filter(l => l.scene_id === sc.id), shots.filter(s => s.scene_id === sc.id), levels);
    base.scenes.push({ ...laid, start_ms: at });
    at += laid.duration_ms;
  }
  base.duration_ms = at;
  if (musicAllowed) {
    const [m] = await sql<{ id: string; duration_ms: number | null; license_credit: string | null }[]>`
      SELECT id, duration_ms, license_credit FROM assets WHERE project_id = ${projectId} AND kind = 'audio_music' AND status <> 'rejected'
        AND (${p.music} <> 'imported' OR license <> 'generated')
      ORDER BY (status = 'selected') DESC, created_at DESC LIMIT 1`;
    if (m) base.music = { asset_id: m.id, duration_ms: m.duration_ms, gain_db: levels.music, credit: m.license_credit };
  }
  return base;
}
