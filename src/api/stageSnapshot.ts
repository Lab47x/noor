import { createHash } from 'node:crypto';
import type { Stage, StageSnapshot } from '../shared/handovers';
import type { RuleSet } from '../shared/rules';
import type { Timeline } from '../shared/timeline';
import type { MediaBucket, Query } from './context';
import { readCut } from './reviewCut';

interface Capture {
  key: string;
  blockers: string[];
  warnings: string[];
  snapshot: StageSnapshot;
}

// jsonb can reorder object keys on a round trip. Arrays (shots, lines, references) stay ordered.
function fingerprint(value: unknown) {
  const json = JSON.stringify(value, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
  return createHash('sha256').update(json).digest('hex');
}

function capture(snapshot: StageSnapshot, blockers: string[], warnings: string[]): Capture {
  return { key: fingerprint({ snapshot, blockers, warnings }), snapshot, blockers, warnings };
}

/** Explain the impact on an earlier signature. Only the complete input key can authorise a review. */
export function stageChanges(saved: StageSnapshot, live: StageSnapshot) {
  const reasons: string[] = [];
  const changed = (a: unknown, b: unknown) => fingerprint(a) !== fingerprint(b);
  if (changed(saved.script, live.script)) reasons.push('Script or scene order changed.');
  if (saved.aspect !== live.aspect) reasons.push('Frame changed from ' + saved.aspect + ' to ' + live.aspect + '.');
  if (changed([saved.directions, saved.instructions, saved.rules], [live.directions, live.instructions, live.rules]))
    reasons.push('Project instructions, pinned directions or rules changed.');
  if (changed([saved.cast, saved.style], [live.cast, live.style])) reasons.push('Cast or style references changed.');
  const shots = new Map(live.shots.map(shot => [shot.id, shot]));
  for (const old of saved.shots) {
    const now = shots.get(old.id);
    const label = 'Shot ' + old.number;
    if (!now) reasons.push(label + ' is no longer in the active script.');
    else if (changed(old, now)) {
      if (old.asset_id !== now.asset_id) reasons.push(label + ' has a different keyframe selection.');
      else reasons.push(label + ' changed. The keyframe selection is unchanged.');
    }
    shots.delete(old.id);
  }
  if (shots.size) reasons.push('New shots in the current script include ' + [...shots.values()].map(s => s.number).join(', ') + '.');
  if (changed(saved.guides, live.guides)) reasons.push('The set of applicable camera guides changed.');
  if (saved.timeline && live.timeline) {
    const picture = (t: Timeline) => [t.fps, t.scenes.flatMap(scene =>
      scene.shots.map(s => [s.id, scene.start_ms + s.start_ms, s.duration_ms]))];
    const audio = (t: Timeline) => [t.levels, t.music, t.crossfade_ms,
      t.scenes.map(s => [s.bed, s.ambience_db, s.lines, s.effects, s.hush])];
    if (changed(picture(saved.timeline), picture(live.timeline))) reasons.push('Shot timing or frame rate changed.');
    if (changed(audio(saved.timeline), audio(live.timeline))) reasons.push('The sound, mix or dialogue timing changed.');
  }
  if (!reasons.length && changed(saved, live)) reasons.push('Other captured project or media details changed.');
  return reasons;
}

type Guide = StageSnapshot['guides'][number];

/** A rehearsal is supporting evidence, never a replacement for the shot the player shows.
 * Keep the latest approval across later drafts, but only for the framing and duration it covered. */
async function approvedGuides(sql: Query, timeline: Timeline, aspect: string, warnings: string[]) {
  const rows = await sql<(Omit<Guide, 'approved_at'> & { approved_at: Date; source: unknown; details: Record<string, unknown> })[]>`
    SELECT r.id, r.shot_id, sh.number, r.version, r.settings, r.media_hash, r.approved_at, r.source,
      jsonb_build_object(
        'shot', sh.id, 'description', sh.description, 'prompt', sh.prompt, 'camera', sh.camera,
        'motion', sh.motion, 'cast', sh.character_ids, 'props', sh.props, 'location', sh.location_id,
        'continuity', sh.continuity, 'lines', (SELECT jsonb_agg(to_jsonb(l) - 'mix' ORDER BY l.ord)
          FROM lines l WHERE l.scene_id = sh.scene_id AND l.id = ANY(sh.line_ids))
      ) AS details
    FROM shots sh JOIN scenes sc ON sc.id = sh.scene_id
    JOIN LATERAL (
      SELECT v.*, a.approved_at FROM shot_guide_revisions v
      JOIN shot_guide_approvals a ON a.revision_id = v.id
      WHERE v.shot_id = sh.id ORDER BY v.version DESC LIMIT 1
    ) r ON true
    WHERE sc.script_id = ${timeline.script_id!} AND sh.project_id = ${timeline.project_id}`;
  const byShot = new Map(rows.map(row => [row.shot_id, row]));
  const guides: Guide[] = [];
  const fps = timeline.fps ?? 30;
  for (const scene of timeline.scenes) for (const shot of scene.shots) {
    const row = byShot.get(shot.id);
    if (!row) continue;
    const { source, details, approved_at, ...guide } = row;
    // Same absolute frame boundaries and inputs as the native shot guide inspector.
    const start = scene.start_ms + shot.start_ms;
    const frames = Math.round((start + shot.duration_ms) * fps / 1000) - Math.round(start * fps / 1000);
    const current = { script: timeline.script_id, ...details, fps, frames, aspect, keyframe: shot.asset_id };
    if (fingerprint(source) === fingerprint(current)) guides.push({ ...guide, approved_at: approved_at.toISOString() });
    else warnings.push(`Shot ${shot.number} changed. Its earlier camera guide is excluded.`);
  }
  return guides;
}

type Asset = StageSnapshot['assets'][number];

function soundtrack(timeline: Timeline | null) {
  const sounds = new Map<string, string>();
  if (timeline?.music) sounds.set(timeline.music.asset_id, 'the music track');
  for (const scene of timeline?.scenes ?? []) {
    if (scene.bed) sounds.set(scene.bed.asset_id, `the ambience in scene ${scene.number}`);
    for (const line of scene.lines) if (line.asset_id)
      sounds.set(line.asset_id, `the audio for scene ${scene.number}, line ${line.ord}`);
    for (const effect of scene.effects) if (effect.asset_id)
      sounds.set(effect.asset_id, `a sound effect in scene ${scene.number}`);
  }
  return sounds;
}

/** Preflight on submission and sign-off only. No reads for unselected takes or library references.
 * Limit open streams and read one byte so an empty or inaccessible file cannot pass on metadata alone. */
export async function checkStageMedia(sql: Query, bucket: MediaBucket | undefined, snapshot: StageSnapshot): Promise<string[]> {
  if (!bucket) return [];
  const inputs = soundtrack(snapshot.timeline);
  for (const shot of snapshot.shots) if (shot.asset_id) inputs.set(shot.asset_id, `the keyframe for shot ${shot.number}`);
  if (!inputs.size) return [];
  const expected = new Map(snapshot.assets.map(a => [a.id, a.storage]));
  const rows = await sql<{ id: string; r2_key: string | null; bytes: string | null }[]>`
    SELECT id, r2_key, bytes::text AS bytes FROM assets WHERE id = ANY(${[...inputs.keys()]}::uuid[])`;
  const files = new Map(rows.map(row => [row.id, row]));
  const blockers: string[] = [];
  const entries = [...inputs];
  for (let i = 0; i < entries.length; i += 8) {
    const results = await Promise.all(entries.slice(i, i + 8).map(async ([id, label]) => {
      const row = files.get(id);
      const error = `Restore or replace ${label}. Its file is missing, unreadable or has changed.`;
      if (!row?.r2_key || fingerprint(row.r2_key) !== expected.get(id)) return error;
      try {
        const file = await bucket.get(row.r2_key, { range: { offset: 0, length: 1 } });
        if (!file) return error;
        const reader = file.body.getReader();
        try {
          if (!file.size || (row.bytes !== null && file.size !== Number(row.bytes))) return error;
          const chunk = await reader.read();
          return chunk.done || !chunk.value?.byteLength ? error : null;
        } finally { await reader.cancel(); }
      } catch { return error; }
    }));
    for (const issue of results) if (issue) blockers.push(issue);
  }
  return blockers;
}

/** Record the identity and credit of the actual inputs without exposing private storage keys. */
async function media(sql: Query, projectId: string, ids: Set<string>) {
  if (!ids.size) return [];
  const rows = await sql<(Omit<Asset, 'storage'> & { r2_key: string | null; owner_changed: boolean })[]>`
    SELECT a.id, a.kind, a.license, a.license_credit, a.mime_type, a.bytes::text AS bytes, a.r2_key, a.owner_changed,
      a.width, a.height, a.duration_ms, a.reused_from_asset_id, a.parent_asset_id,
      coalesce(nullif(a.role,''), a.kind) AS label,
      coalesce(a.provenance->>'stub' = 'true' OR a.provenance->>'provider' = 'stub'
        OR a.mime_type = 'image/svg+xml', false) AS placeholder,
      a.provenance->>'provider' AS provider, a.provenance->>'model_id' AS model,
      a.provenance->>'prompt' AS prompt, a.provenance->>'seed' AS seed, j.loaded_reference_ids
    FROM assets a JOIN projects p ON p.workspace_id = a.workspace_id
    LEFT JOIN jobs j ON j.id::text = a.provenance->>'job_id' AND j.project_id = p.id
    WHERE p.id = ${projectId} AND a.id = ANY(${[...ids]}::uuid[]) ORDER BY a.id`;
  return rows.map(({ r2_key, ...asset }) => ({ ...asset, storage: r2_key ? fingerprint(r2_key) : null }));
}

/** Read both stages inside the caller's consistent transaction. This has no selection, approval
 * or generation side effects. The parent approval itself is bound by the handover record. */
export async function readStageSnapshots(sql: Query, projectId: string): Promise<Record<Stage, Capture>> {
  const [project] = await sql<(Pick<StageSnapshot, 'title' | 'version' | 'aspect' | 'script_id' | 'script_status' |
    'script' | 'directions' | 'instructions' | 'style'> & { rules: RuleSet })[]>`
    SELECT p.name AS title, p.aspect_ratio AS aspect, p.instructions, p.description, p.source_note,
      s.id AS script_id, s.version, s.status AS script_status, noor_script_snapshot(s.id) AS script,
      er.rules, to_jsonb(st) - ARRAY['workspace_id','created_at','updated_at'] AS style,
      ARRAY(SELECT body FROM coordinator_messages WHERE project_id = p.id AND pinned_at IS NOT NULL
        ORDER BY pinned_at, id) AS directions
    FROM projects p LEFT JOIN current_scripts s ON s.project_id = p.id
    JOIN project_effective_rules er ON er.project_id = p.id
    LEFT JOIN styles st ON st.id = p.style_id AND st.workspace_id = p.workspace_id
    WHERE p.id = ${projectId}`;
  const cast = await sql<StageSnapshot['cast']>`
    SELECT c.id, c.name, c.name_native, c.role, c.visual_description, c.wardrobe, c.depiction, c.depiction_rules,
      c.token, c.palette, c.reference_sheet_asset_ids, c.lora, c.do_not_change, pc.overrides - 'voice_ids' AS overrides
    FROM characters c JOIN projects p ON p.workspace_id = c.workspace_id
    LEFT JOIN project_cast pc ON pc.character_id = c.id AND pc.project_id = p.id
    WHERE p.id = ${projectId} AND (pc.character_id IS NOT NULL OR EXISTS (
      SELECT 1 FROM current_shots sh WHERE sh.project_id = p.id AND c.id = ANY(sh.character_ids)))
    ORDER BY c.id`;
  const boards = await sql<(Omit<StageSnapshot['shots'][number], 'placeholder'> & { scene_id: string })[]>`
    SELECT sh.id, sh.number, sc.id AS scene_id, coalesce(nullif(sc.title,''), 'Scene ' || sc.number) AS scene,
      sh.description, sh.prompt, coalesce(nullif(sh.camera->>'move',''), 'push') AS move, a.id AS asset_id,
      jsonb_build_object('camera', sh.camera, 'motion', sh.motion, 'cast', sh.character_ids, 'props', sh.props,
        'location', sh.location_id, 'continuity', sh.continuity, 'line_ids', sh.line_ids,
        'depends_on', sh.depends_on_shot_ids, 'logical_id', coalesce(link.logical_id, sh.id)) AS details
    FROM shots sh JOIN scenes sc ON sc.id = sh.scene_id
    LEFT JOIN script_continuity link ON link.shot_id = sh.id
    LEFT JOIN assets a ON a.id = sh.keyframe_asset_id AND a.shot_id = sh.id AND a.project_id = sh.project_id
      AND a.kind = 'image' AND a.status = 'selected' AND nullif(a.r2_key, '') IS NOT NULL
    WHERE sc.script_id = ${project.script_id} AND sh.project_id = ${projectId}
    ORDER BY sc.number, string_to_array(sh.number, '.')::int[], sh.id`;

  const blockers: string[] = [], warnings: string[] = [];
  const scenes = project.script?.scenes ?? [];
  if (!project.script_id) blockers.push('Write or import a script first.');
  else {
    if (project.script_status !== 'locked') blockers.push('Approve the current script first.');
    if (!scenes.length) blockers.push('Add scenes to the current script.');
    const covered = new Set(boards.map(b => b.scene_id));
    for (const { scene } of scenes) if (!covered.has(scene.id)) blockers.push(`Add storyboard shots to scene ${scene.number}.`);
  }
  const refs = new Set([...cast.flatMap(c => c.reference_sheet_asset_ids), ...project.style?.reference_asset_ids ?? []]);
  const ids = new Set([...refs, ...boards.flatMap(b => b.asset_id ? [b.asset_id] : [])]);
  const assets = await media(sql, projectId, ids);
  const byId = new Map(assets.map(a => [a.id, a]));
  const shots = boards.map(b => {
    const asset = b.asset_id && byId.get(b.asset_id);
    if (!asset) blockers.push(`Pick a keyframe for shot ${b.number}.`);
    else if (asset.owner_changed) warnings.push(`Shot ${b.number} has changed since its image was made. Check the pick.`);
    return { ...b, placeholder: !!asset && asset.placeholder };
  });
  if ([...refs].some(id => !byId.get(id)?.storage)) warnings.push('Some cast or style references are unavailable.');
  if (assets.some(a => a.placeholder)) warnings.push('Placeholder artwork is included for direction only.');
  if (project.rules.source_review?.enabled) warnings.push('Confirm the required source reviews separately. This handover does not approve sources.');

  // Audio choices belong to the playable prototype. Changing a mix, a take or a timing
  // revision must never invalidate the creator's visual approval.
  const { music, recitation, recitation_quiet, ...boardRules } = project.rules;
  const board: StageSnapshot = { ...project, rules: boardRules, cast, shots, assets, stage: 'storyboard', timeline: null, guides: [] };
  const storyboard = capture(board, blockers, warnings);
  const cut = await readCut(sql, projectId);
  const timeline = cut ? { ...cut.snapshot.timeline, review_key: cut.key } : null;
  const issues = [...blockers], risks = [...warnings];
  const sounds = new Set(soundtrack(timeline).keys());
  if (!timeline?.duration_ms || timeline.script_id !== project.script_id) issues.push('Build a playable cut of the current script.');
  if (timeline) {
    issues.push(...timeline.conflicts ?? []);
    if (timeline.music_allowed && !timeline.music && scenes.some(sc => sc.lines?.some(line => line.kind === 'music_cue')))
      risks.push('The script calls for music but the cut has no music track.');
    for (const scene of timeline.scenes) {
      const { voice, recitation, effects, bed } = scene.missing;
      const missing = [voice && 'speech', recitation && 'recitation', effects && 'effects',
        bed && scene.ambience.trim() && 'ambience'].filter(Boolean);
      if (missing.length) risks.push(`Scene ${scene.number} has missing audio (${missing.join(', ')}). Check the timing and silence.`);
    }
  }
  const audio = await media(sql, projectId, sounds);
  if (audio.length !== sounds.size || audio.some(a => !a.storage)) issues.push('Restore the unavailable audio or select another take.');
  if (audio.some(a => a.placeholder)) risks.push('The cut uses placeholder audio.');
  if (audio.some(a => a.owner_changed)) risks.push('Some audio predates script edits. Check that it still fits.');
  const guides = timeline ? await approvedGuides(sql, timeline, project.aspect, risks) : [];
  const prototype = capture({ ...board, stage: 'prototype', rules: project.rules,
    timeline, guides, assets: [...assets, ...audio] }, issues, risks);
  return { storyboard, prototype };
}
