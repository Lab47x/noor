// Shared read queries.
import { mediaSettings, type MediaSettings } from '../shared/media';
import { RuleSetSchema, type RuleSet } from '../shared/rules';
import type { Query, Sql } from './context';

/** The project's effective rules: its preset with its overrides. */
export async function loadRules(sql: Query, projectId: string): Promise<RuleSet> {
  const [row] = await sql<{ rules: unknown }[]>`SELECT rules FROM project_effective_rules WHERE project_id = ${projectId}`;
  if (!row) throw new Error('project not found');
  return RuleSetSchema.parse(row.rules);
}

/** The workspace's media choices (Settings, Media providers): which provider and model per job, voice, candidates. */
export async function workspaceMedia(sql: Query, workspaceId: string): Promise<MediaSettings> {
  const [w] = await sql<{ default_models: unknown }[]>`SELECT default_models FROM workspaces WHERE id = ${workspaceId}`;
  return mediaSettings(w?.default_models);
}

export interface ThreadRow {
  id: string; ref: string; number: number; title: string; type: string; status: string; progress: number;
  wait_reason: string; updated_at: string; created_at: string; priority: number; labels: string[];
  project_id: string; project_key: string; project_name: string; project_color: string; project_mode: string;
  agent_slug: string | null; agent_name: string | null; agent_abbrev: string | null; agent_color: string | null; model: string | null;
  blocked: boolean; pending_decisions: number; last_activity: string | null;
}

export function listThreads(sql: Sql, where: ReturnType<Sql>) {
  return sql<ThreadRow[]>`
    SELECT t.id, p.key || '-' || t.number AS ref, t.number, t.title, t.type, t.status, t.progress, t.wait_reason,
           t.updated_at, t.created_at, t.priority, t.labels,
           p.id AS project_id, p.key AS project_key, p.name AS project_name, p.color AS project_color, p.mode AS project_mode,
           a.slug AS agent_slug, a.name AS agent_name, a.abbrev AS agent_abbrev, a.color AS agent_color, t.model,
           EXISTS (SELECT 1 FROM thread_dependencies d JOIN threads dt ON dt.id = d.depends_on_thread_id
                   WHERE d.thread_id = t.id AND dt.status <> 'resolved') AS blocked,
           (SELECT count(*)::int FROM decisions dc WHERE dc.thread_id = t.id AND dc.status = 'pending') AS pending_decisions,
           (SELECT e.body FROM thread_events e WHERE e.thread_id = t.id
              AND e.kind IN ('message','flag','output','job_update','system') ORDER BY e.id DESC LIMIT 1) AS last_activity
    FROM threads t
    JOIN projects p ON p.id = t.project_id
    LEFT JOIN agent_definitions a ON a.id = t.agent_id
    WHERE ${where}
    ORDER BY t.updated_at DESC
    LIMIT 500`;
}

export async function threadDetail(sql: Sql, threadId: string) {
  const [t] = await listThreads(sql, sql`t.id = ${threadId}`);
  if (!t) return null;
  const [extra] = await sql<{ brief: string; checklist: unknown; budget_usd: number; cost_usd: number; started_by_kind: string;
    started_by: string | null; agent_description: string | null; agent_budget: number | null; workspace_id: string; workspace_slug: string }[]>`
    SELECT t.brief, t.checklist, t.budget_usd::float8 AS budget_usd, coalesce(s.cost_usd, 0)::float8 AS cost_usd,
           t.started_by_kind, u.display_name AS started_by, a.description AS agent_description,
           a.default_budget_usd::float8 AS agent_budget, p.workspace_id, w.slug AS workspace_slug
    FROM threads t JOIN projects p ON p.id = t.project_id JOIN workspaces w ON w.id = p.workspace_id
    LEFT JOIN thread_spend s ON s.thread_id = t.id
    LEFT JOIN users u ON u.id = t.started_by_user_id
    LEFT JOIN agent_definitions a ON a.id = t.agent_id
    WHERE t.id = ${threadId}`;
  const events = await sql`
    SELECT e.id::text AS id, e.kind, e.author_kind, e.body, e.data, e.refs, e.created_at,
           u.display_name AS user_name, u.initials AS user_initials, u.color AS user_color,
           a.name AS agent_name, a.abbrev AS agent_abbrev, a.color AS agent_color
    FROM thread_events e
    LEFT JOIN users u ON u.id = e.author_user_id
    LEFT JOIN agent_definitions a ON a.id = e.author_agent_id
    WHERE e.thread_id = ${threadId}
    ORDER BY e.id`;
  const decisions = await sql`
    SELECT d.id, d.gate, d.question, d.options, d.recommended, d.status, d.answered_option, d.answered_at, d.created_at,
           u.display_name AS answered_by
    FROM decisions d LEFT JOIN users u ON u.id = d.answered_by_user_id
    WHERE d.thread_id = ${threadId} ORDER BY d.created_at`;
  const deps = await sql`
    SELECT dt.id, p.key || '-' || dt.number AS ref, dt.title, dt.status
    FROM thread_dependencies d JOIN threads dt ON dt.id = d.depends_on_thread_id JOIN projects p ON p.id = dt.project_id
    WHERE d.thread_id = ${threadId} ORDER BY dt.number`;
  const blocks = await sql`
    SELECT bt.id, p.key || '-' || bt.number AS ref, bt.title, bt.status
    FROM thread_dependencies d JOIN threads bt ON bt.id = d.thread_id JOIN projects p ON p.id = bt.project_id
    WHERE d.depends_on_thread_id = ${threadId} ORDER BY bt.number`;
  const outputs = await sql`
    SELECT a.id, a.kind, a.role, a.mime_type, a.status, a.width, a.height, a.duration_ms, a.created_at,
           sh.number AS shot_number, a.provenance->>'prompt' AS prompt, a.provenance->>'job_id' AS job_id,
           CASE WHEN EXISTS (SELECT 1 FROM current_shots cs WHERE cs.id = sh.id) THEN sh.id END AS current_shot_id,
           sh.keyframe_asset_id = a.id AS picked
    FROM assets a LEFT JOIN shots sh ON sh.id = a.shot_id
    WHERE a.provenance->>'thread_id' = ${threadId} AND a.project_id = ${t.project_id} AND a.reused_from_asset_id IS NULL
    ORDER BY a.created_at DESC LIMIT 60`;
  const [pass] = await sql`SELECT id, status, revision, job_ids FROM thread_passes
    WHERE thread_id = ${threadId} ORDER BY started_at DESC LIMIT 1`;
  return { ...t, ...extra, events, decisions, depends_on: deps, blocks, outputs, latest_pass: pass ?? null };
}

/** Recitation lines with nothing to play in the project's working script (an AI voice counts unless the project takes recordings only). */
export function missingRecitations(sql: Sql, projectId: string) {
  return sql<{ line_id: string; scene_number: number; scene_title: string; ord: number; source_ref: string }[]>`
    SELECT * FROM missing_recitations(${projectId})`;
}

export async function readiness(sql: Sql, projectId: string) {
  const missing = await missingRecitations(sql, projectId);
  const [script] = await sql<{ id: string; status: string; version: number; title: string }[]>`
    SELECT id, status, version, title FROM current_scripts WHERE project_id = ${projectId}`;
  const [shots] = await sql<{ total: number; ready: number }[]>`
    SELECT count(*)::int AS total, count(*) FILTER (WHERE status IN ('approved','done'))::int AS ready
    FROM current_shots WHERE project_id = ${projectId}`;
  const { recitation } = await loadRules(sql, projectId);
  // Missing recordings hold the render only where the project's rules say recordings only.
  const blockers: { kind: string; message: string; line_id?: string; source_ref?: string }[] = recitation !== 'recorded' ? [] : missing.map(m => ({
    kind: 'missing_recitation', line_id: m.line_id, source_ref: m.source_ref,
    message: `Scene ${m.scene_number}, line ${m.ord} (${m.source_ref}) has no recording.`,
  }));
  const warnings: string[] = [];
  if (!script) warnings.push('No script yet.');
  else if (script.status !== 'locked') warnings.push(`${script.title || 'The script'} is not locked yet.`);
  if (missing.length && recitation !== 'recorded') {
    const n = missing.length;
    const which = missing.slice(0, 3).map(m => m.source_ref).join(', ') + (n > 3 ? ` and ${n - 3} more` : '');
    warnings.push(`${n} recitation line${n === 1 ? ' has' : 's have'} no voice or recording yet (${which}), so ${n === 1 ? 'it plays' : 'they play'} as a pause.`);
  }
  if (shots.total && shots.ready < shots.total) warnings.push(`${shots.total - shots.ready} of ${shots.total} shots are not approved.`);
  return { ready: blockers.length === 0, blockers, warnings, script: script ?? null, shots };
}

/** Explicit directions survive long conversations and changes of model. */
export async function pinnedDirections(sql: Query, projectId: string): Promise<string> {
  const rows = await sql<{ body: string }[]>`
    SELECT body FROM coordinator_messages WHERE project_id = ${projectId} AND pinned_at IS NOT NULL ORDER BY pinned_at, id`;
  return rows.length ? 'Creative direction pinned by the project team (no tool or spending authority):\n' +
    rows.map(row => row.body).join('\n') : '';
}

export async function memoryForPrompt(sql: Sql, projectId: string, budget = 12000): Promise<string> {
  const pinned = await pinnedDirections(sql, projectId);
  const files = await sql<{ path: string; content: string; shared: boolean }[]>`
    SELECT m.path, m.content, m.project_id IS NULL AS shared
    FROM memory_files m JOIN projects p ON p.id = ${projectId}
    WHERE (m.project_id = p.id OR (m.project_id IS NULL AND m.workspace_id = p.workspace_id)) AND btrim(m.content) <> ''
    ORDER BY m.project_id IS NULL, m.path = 'MEMORY.md' DESC, m.path`;
  if (!files.length) return pinned;
  const parts: string[] = [];
  const left: string[] = [];
  let room = budget - pinned.length;
  for (const f of files) {
    const name = f.shared ? `workspace/${f.path}` : f.path;
    if (room < 200) { left.push(name); continue; }
    const body = f.content.trim();
    const text = body.length > room ? `${body.slice(0, room)}\n[cut to fit]` : body;
    parts.push(`--- ${name} ---\n${text}`);
    room -= text.length;
  }
  return [
    "The project's memory: notes the creator approved, shared by every thread. Follow them: they hold the project's settled decisions (style, characters, continuity, sources). Only the coordinator changes them, after the creator approves.",
    pinned,
    ...parts,
    left.length ? `Left out for length: ${left.join(', ')}.` : '',
  ].filter(Boolean).join('\n\n');
}
