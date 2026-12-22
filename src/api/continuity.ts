import type { Tx } from './context';

export interface ContinuitySummary {
  matched_lines: number;
  matched_shots: number;
  ambiguous: number;
  reused_assets: number;
}

interface Entity {
  id: string;
  script_id: string;
  logical_id: string;
  signature: string;
  scene_id?: string;
  line_ids?: string[];
}
type Owner = 'scene_id' | 'line_id' | 'shot_id';

/**
 * Match adjacent drafts only. The old row ID and its logical ID serve different purposes:
 * the former identifies the exact source revision, the latter survives multiple imports.
 * A changed or unrecognised item starts afresh. Never resolve a tie by sequence number.
 */
export async function carryForward(tx: Tx, previous: string, current: string, project: string, workspace: string, language: string): Promise<ContinuitySummary> {
  const result: ContinuitySummary = { matched_lines: 0, matched_shots: 0, ambiguous: 0, reused_assets: 0 };
  const matched = new Map<string, string>(); // new row ID -> previous row ID
  const links: { logical_id: string; previous_id: string | null; state: string; scene_id?: string; line_id?: string; shot_id?: string }[] = [];

  function match(owner: Owner, rows: Entity[]) {
    const groups = new Map<string, { before: Entity[]; after: Entity[] }>();
    for (const row of rows) {
      // Require the same scene and ordered coverage. An unresolved line makes the shot unsafe to inherit.
      const old = row.script_id === previous;
      const scope = [...(row.scene_id ? [row.scene_id] : []), ...(row.line_ids ?? [])];
      if (!old && scope.some(id => !matched.has(id))) continue;
      const key = JSON.stringify([old ? scope : scope.map(id => matched.get(id)), row.signature]);
      const group = groups.get(key) ?? { before: [], after: [] };
      (old ? group.before : group.after).push(row);
      groups.set(key, group);
    }
    for (const { before, after } of groups.values()) {
      if (!before.length) continue;
      const source = before.length === 1 && after.length === 1 ? before[0] : null;
      for (const row of after) {
        links.push({ [owner]: row.id, logical_id: source?.logical_id ?? row.id, previous_id: source?.id ?? null,
          state: source ? 'matched' : 'ambiguous' });
        if (!source) { result.ambiguous++; continue; }
        matched.set(row.id, source.id);
        if (owner === 'line_id') result.matched_lines++;
        if (owner === 'shot_id') result.matched_shots++;
      }
    }
  }

  // PostgreSQL compares a consistent JSONB representation even if camera keys were entered in a different order.
  match('scene_id', await tx<Entity[]>`
    SELECT s.id, s.script_id, coalesce(c.logical_id, s.id) AS logical_id,
           jsonb_build_array(s.title, s.slug, s.time_of_day, s.location_id)::text AS signature
    FROM scenes s LEFT JOIN script_continuity c ON c.scene_id = s.id
    WHERE s.script_id IN (${previous}, ${current})`);
  match('line_id', await tx<Entity[]>`
    SELECT l.id, s.script_id, l.scene_id, coalesce(c.logical_id, l.id) AS logical_id,
           jsonb_build_array(l.kind, l.speaker_character_id, l.speaker_label, l.text, l.direction, l.source_ref)::text AS signature
    FROM lines l JOIN scenes s ON s.id = l.scene_id LEFT JOIN script_continuity c ON c.line_id = l.id
    WHERE s.script_id IN (${previous}, ${current})`);
  match('shot_id', await tx<Entity[]>`
    SELECT sh.id, s.script_id, sh.scene_id, sh.line_ids, coalesce(c.logical_id, sh.id) AS logical_id,
           jsonb_build_array(sh.description, sh.prompt, sh.camera, sh.motion, sh.character_ids,
                             sh.location_id, sh.props, sh.continuity)::text AS signature
    FROM shots sh JOIN scenes s ON s.id = sh.scene_id LEFT JOIN script_continuity c ON c.shot_id = sh.id
    WHERE sh.project_id = ${project} AND s.script_id IN (${previous}, ${current})`);

  if (!links.length) return result;
  await tx`
    INSERT INTO script_continuity (script_id, logical_id, previous_id, state, scene_id, line_id, shot_id)
    SELECT ${current}, logical_id, previous_id, state, scene_id, line_id, shot_id
    FROM jsonb_to_recordset(${tx.json(links)}::jsonb) AS l(
      logical_id uuid, previous_id uuid, state text, scene_id uuid, line_id uuid, shot_id uuid)`;

  // The ambience prompt uses the summary only when the scene has no explicit sound direction.
  await tx`UPDATE scenes s SET mix = old.mix FROM script_continuity c JOIN scenes old ON old.id = c.previous_id
    WHERE c.script_id = ${current} AND c.scene_id = s.id AND s.ambience = old.ambience
      AND (s.ambience <> '' OR s.summary = old.summary)`;
  await tx`UPDATE lines l SET mix = old.mix FROM script_continuity c JOIN lines old ON old.id = c.previous_id
    WHERE c.script_id = ${current} AND c.line_id = l.id AND l.kind = 'sfx_cue'`;

  // Never create a job, duplicate a bill or attach a second output to the generating thread.
  // The parent links to the precise take. The root link protects the original across many imports.
  const copies = await tx`
    INSERT INTO assets (workspace_id, project_id, kind, role, r2_key, mime_type, bytes, duration_ms, width, height, language,
                        status, parent_asset_id, reused_from_asset_id, line_id, scene_id, shot_id, provenance,
                        license, license_credit, created_by, created_at)
    SELECT a.workspace_id, a.project_id, a.kind, a.role, a.r2_key, a.mime_type, a.bytes, a.duration_ms, a.width, a.height, a.language,
           a.status, a.id, coalesce(a.reused_from_asset_id, a.id), c.line_id, c.scene_id, c.shot_id,
           a.provenance - ARRAY['cost_usd', 'job_id', 'thread_id'], a.license, a.license_credit, a.created_by, a.created_at
    FROM script_continuity c
    JOIN assets a ON (a.line_id = c.previous_id AND c.line_id IS NOT NULL)
                  OR (a.scene_id = c.previous_id AND c.scene_id IS NOT NULL)
                  OR (a.shot_id = c.previous_id AND c.shot_id IS NOT NULL)
    LEFT JOIN lines l ON l.id = c.line_id
    LEFT JOIN scenes s ON s.id = c.scene_id
    LEFT JOIN scenes old ON old.id = c.previous_id
    WHERE c.script_id = ${current} AND c.state = 'matched' AND a.project_id = ${project} AND a.workspace_id = ${workspace}
      AND NOT a.owner_changed AND a.status <> 'rejected' AND a.r2_key IS NOT NULL AND a.r2_key <> ''
      AND (
        (l.kind IN ('narration','dialogue') AND a.kind = 'audio_voice' AND (a.language IS NULL OR a.language = ${language}))
        OR (l.kind = 'recitation' AND a.kind = 'audio_recitation' AND a.status = 'selected'
            AND l.source_ref <> 'Reference needed'
            AND (a.license IN ('user_recording','licensed_import')
                 OR (a.license = 'generated' AND NOT noor_recordings_only(a.project_id)
                     AND (a.language IS NULL OR a.language = ${language}))))
        OR (l.kind = 'sfx_cue' AND a.kind = 'audio_sfx')
        OR (s.id IS NOT NULL AND a.kind = 'audio_sfx' AND s.ambience = old.ambience AND (s.ambience <> '' OR s.summary = old.summary))
        OR (c.shot_id IS NOT NULL AND a.kind = 'image')
      )`;
  result.reused_assets = copies.count;

  // Inherit the exact human pick only when the original selection is still present.
  // Other images stay available to review, and a missing pick never becomes an approval.
  await tx`
    UPDATE shots sh SET keyframe_asset_id = picks.id, status = CASE WHEN picks.id IS NULL THEN 'keyframe' ELSE 'approved' END
    FROM script_continuity c JOIN shots old ON old.id = c.previous_id
    LEFT JOIN assets picks ON picks.shot_id = c.shot_id AND picks.parent_asset_id = old.keyframe_asset_id
      AND picks.status = 'selected' AND old.status IN ('approved','done')
    WHERE c.script_id = ${current} AND c.shot_id = sh.id
      AND EXISTS (SELECT 1 FROM assets a WHERE a.shot_id = sh.id AND a.kind = 'image')`;
  return result;
}
