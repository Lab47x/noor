import { Hono } from 'hono';
import { UUID_RE, type ThreadStatus } from '../../shared/domain';
import type { ShotGuideControls } from '../../shared/shotGuide';
import { effectiveBrief } from '../brief';
import { fail, projectAccess, type AppEnv, type ProjectAccess, type Tx } from '../context';
import type { PlanShot } from '../renderPlan';

export const inspection = new Hono<AppEnv>();

// The direct job endpoint accepts arbitrary JSON. Only expose known creative
// inputs, never the request envelope, headers, provider errors or file keys.
const clean = (s: string) => s.replace(/data:[^\s,]*,[^\s"']*/gi, '[embedded file]')
  .replace(/\b(?:bearer\s+|sk-(?:proj-|ant-)?)[a-z\d._~-]{12,}/gi, '[credential]');
const id = (x: unknown): x is string => typeof x === 'string' && UUID_RE.test(x);
function inputs(request: Record<string, unknown>) {
  const text = (x: unknown) => typeof x === 'string' ? clean(x) : null;
  const settings: Record<string, string | number | boolean> = {};
  for (const field of ['width', 'height', 'aspect', 'count', 'seed', 'durationMs', 'motion', 'language',
    'voiceId', 'wordsPerMinute', 'loop', 'maxTokens']) {
    const value = request[field];
    if (typeof value === 'number' || typeof value === 'boolean') settings[field] = value;
    if (typeof value === 'string') settings[field] = clean(value);
  }
  const requested = Array.isArray(request.refs) ? request.refs.filter(id).map(s => s.toLowerCase()) : [];
  return { prompt: text(request.prompt), system: text(request.system), text: text(request.text),
    previous: text(request.previousText), next: text(request.nextText), requested, settings };
}

interface JobRow {
  id: string; capability: string; provider: string; model_id: string; status: string; created_at: string;
  attempts: number; estimate: number; recorded: number; request: Record<string, unknown>;
  shot_id: string | null; shot_number: string | null; output_asset_ids: string[]; loaded_reference_ids: string[] | null;
  answer: string | null;
}

async function inspect(tx: Tx, threadId: string, p: ProjectAccess) {
  const [thread] = await tx<{ ref: string; title: string; brief: string; status: ThreadStatus; agent: string | null; budget: number }[]>`
    SELECT ${p.key}::text || '-' || t.number AS ref, t.title, t.brief, t.status, a.name AS agent,
           t.budget_usd::float8 AS budget
    FROM threads t LEFT JOIN agent_definitions a ON a.id = t.agent_id
    WHERE t.id = ${threadId} AND t.project_id = ${p.id}`;
  if (!thread) return fail(404, 'Thread not found');
  const current = await effectiveBrief(tx, threadId, thread.brief);
  const passes = await tx<{ id: string; revision: number; effective_brief: string; status: string; started_at: string;
    finished_at: string | null; job_ids: string[] }[]>`
    SELECT id, revision, effective_brief, status, started_at, finished_at, job_ids
    FROM thread_passes WHERE thread_id = ${threadId} ORDER BY started_at DESC, id`;
  const rows = await tx<JobRow[]>`
    SELECT j.id, j.capability, j.provider, j.model_id, j.status, j.created_at, j.attempts, j.request, j.loaded_reference_ids,
           j.est_cost_usd::float8 AS estimate, j.cost_usd::float8 AS recorded, j.output_asset_ids,
           sh.id AS shot_id, sh.number AS shot_number,
           (SELECT e.body FROM thread_events e WHERE e.thread_id = j.thread_id AND e.kind = 'message'
             AND e.author_kind = 'agent' AND e.data->>'job_id' = j.id::text ORDER BY e.id DESC LIMIT 1) AS answer
    FROM jobs j LEFT JOIN shots sh ON sh.id = j.shot_id AND sh.project_id = j.project_id
    WHERE j.thread_id = ${threadId} AND j.project_id = ${p.id} AND j.workspace_id = ${p.workspace_id}
    ORDER BY j.created_at DESC, j.id`;
  const jobs = rows.map(({ request, answer, ...j }) => ({ ...j, ...inputs(request), answer: answer && clean(answer) }));
  const renderRows = await tx<{ id: string; pass_id: string | null; status: string; language: string;
    duration_ms: number | null; encoder: string | null; created_at: string; outputs: string[]; shots: PlanShot[] | null; fps: number | null }[]>`
    SELECT id, pass_id, status, language, duration_ms, encoder, created_at,
           input_plan->'shots' AS shots, (input_plan->>'fps')::int AS fps,
           array_remove(ARRAY[outputs->>'mp4', outputs->>'wav', outputs->>'srt'], NULL) AS outputs
    FROM renders WHERE thread_id = ${threadId} AND project_id = ${p.id} ORDER BY created_at DESC`;
  const renders = renderRows.map(({ shots, ...r }) => ({ ...r,
    shots: (shots ?? []).map(({ asset_id, label, move, start_ms, duration_ms }) => ({ asset_id, label, move, start_ms, duration_ms })),
  }));
  const assetIds = [...new Set([...jobs.flatMap(j => [...j.output_asset_ids, ...j.requested]),
    ...renders.flatMap(r => [...r.outputs, ...r.shots.map(s => s.asset_id)].filter(id))])];
  const assets = await tx<{ id: string; kind: string; role: string; mime_type: string | null; status: string;
    width: number | null; height: number | null; duration_ms: number | null; license: string; license_credit: string | null;
    seed: string | null; revised_prompt: string | null; ref_count: number | null; model: string | null; has_file: boolean }[]>`
    SELECT id, kind, role, mime_type, status, width, height, duration_ms, license, license_credit, r2_key IS NOT NULL AS has_file,
      provenance->>'seed' AS seed, provenance->>'model_id' AS model, provenance->>'revised_prompt' AS revised_prompt,
      CASE WHEN jsonb_typeof(provenance->'refs') = 'number' THEN (provenance->>'refs')::float8 END AS ref_count
    FROM assets WHERE id = ANY (${assetIds}::uuid[]) AND workspace_id = ${p.workspace_id}
      AND (project_id = ${p.id} OR project_id IS NULL)`;
  const [note] = await tx<{ shot_id: string | null; shot_number: string | null; frame: number; fps: number; cut_key: string }[]>`
    SELECT shot_id, shot_number, frame, fps, cut_key FROM film_notes WHERE thread_id = ${threadId} AND project_id = ${p.id}`;
  const shotIds = [...new Set([note?.shot_id, ...jobs.map(j => j.shot_id)].filter(id))];
  // These rehearsals share a shot with this work. They are not evidence that
  // a particular generation used the camera settings.
  const guides = await tx<{ id: string; shot_id: string; number: string; version: number; settings: ShotGuideControls;
    frames: number; fps: number; approved_at: string | null; approved_by: string | null }[]>`
    SELECT r.id, r.shot_id, s.number, r.version, r.settings, (r.scene->>'frames')::int AS frames,
      (r.scene->>'fps')::int AS fps, a.approved_at, u.display_name AS approved_by
    FROM shot_guide_revisions r JOIN shots s ON s.id = r.shot_id
    LEFT JOIN shot_guide_approvals a ON a.revision_id = r.id LEFT JOIN users u ON u.id = a.approved_by
    WHERE s.project_id = ${p.id} AND s.id = ANY (${shotIds}::uuid[]) ORDER BY s.number, r.version DESC`;
  const decisions = await tx<{ id: string; question: string; status: string; answer: string | null; note: string;
    at: string; person: string | null; pass_id: string | null }[]>`
    SELECT d.id::text, d.question, d.status, d.options->(d.answered_option::int)->>'label' AS answer, d.note,
      coalesce(d.answered_at, d.created_at) AS at, u.display_name AS person, NULL AS pass_id
    FROM decisions d LEFT JOIN users u ON u.id = d.answered_by_user_id WHERE d.thread_id = ${threadId}
    UNION ALL
    SELECT e.id::text, e.body, 'activity', NULL, '', e.created_at, u.display_name, e.data->>'pass_id'
    FROM thread_events e LEFT JOIN users u ON u.id = e.author_user_id WHERE e.thread_id = ${threadId}
      AND e.author_kind = 'user' AND (e.kind = 'system' OR e.data->>'action' = 'request_changes')
    ORDER BY at DESC`;
  return {
    ...thread, title: clean(thread.title), brief: clean(thread.brief), project_id: p.id, project_key: p.key,
    current: { revision: current.revision, effective_brief: clean(current.effective_brief) },
    passes: passes.map(r => ({ ...r, effective_brief: clean(r.effective_brief) })),
    jobs, renders, guides, note: note ?? null,
    assets: assets.map(a => ({ ...a, revised_prompt: a.revised_prompt && clean(a.revised_prompt) })),
    decisions: decisions.map(d => ({ ...d, question: clean(d.question), note: clean(d.note), answer: d.answer && clean(d.answer) })),
  };
}

export type WorkInspection = Awaited<ReturnType<typeof inspect>>;

inspection.get('/threads/:id/inspection', async c => {
  const threadId = c.req.param('id');
  if (!UUID_RE.test(threadId)) return fail(404, 'Thread not found');
  const sql = c.get('sql');
  const [thread] = await sql<{ project_id: string }[]>`SELECT project_id FROM threads WHERE id = ${threadId}`;
  if (!thread) return fail(404, 'Thread not found');
  const p = await projectAccess(c, thread.project_id, 'editor');
  c.header('Cache-Control', 'no-store');
  return c.json(await sql.begin('isolation level repeatable read, read only', tx => inspect(tx, threadId, p)));
});
