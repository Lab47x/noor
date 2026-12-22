// The job layer: every provider call goes through runJob.
//   1. load the project's effective rules and the target line
//   2. hold it to those rules (recitation, music) and check speech targets  -> refused jobs are recorded, never run
//   3. estimate cost and check the thread and project budgets
//   4. record the job, call the provider, store outputs as media files and assets with provenance
// Today providers answer synchronously (stubs). Async providers will move steps 4+ into a background
// job queue in the desktop backend (submit, poll or wait, copy the file to the library) without changing this contract.
import { UUID_RE, VIDEO_COMING_SOON, VIDEO_ENABLED, type Capability, type LineKind } from '../shared/domain';
import { checkJobPolicy, type PolicyResult } from '../shared/rules';
import { keepAsset, playingAsset } from './assets';
import type { Env, Sql } from './context';
import { providersOf } from './providers/registry';
import type { RequestFor, RunContext } from './providers/types';
import { loadRules, workspaceMedia } from './queries';
import { postEvent } from './threadLifecycle';

export interface JobInput<C extends Capability = Capability> {
  workspaceId: string;
  projectId: string | null;
  threadId?: string | null;
  lineId?: string | null;
  shotId?: string | null;
  characterId?: string | null;
  /** The scene an ambience bed belongs to. */
  sceneId?: string | null;
  capability: C;
  request: RequestFor[C];
  userId?: string | null;
  idempotencyKey?: string | null;
}

export type JobOutcome =
  | { status: 'succeeded'; jobId: string; assetIds: string[]; costUsd: number; text?: string }
  | { status: 'running'; jobId: string }
  | { status: 'refused'; jobId: string | null; code: string; message: string }
  | { status: 'failed'; jobId: string; error: string };

/** What went wrong with a job, in the provider's or the rules' words; empty when it succeeded or still runs. */
export const outcomeMessage = (o: JobOutcome): string => (o.status === 'failed' ? o.error : o.status === 'refused' ? o.message : '');

/** The HTTP status a route answers a job outcome with: made, refused by the rules, failed at the provider, still running. */
export const outcomeStatus = (o: JobOutcome) => (o.status === 'succeeded' ? 201 : o.status === 'refused' ? 422 : o.status === 'failed' ? 502 : 202) as 201 | 422 | 502 | 202;

const promptOf = (req: unknown): string => {
  const r = req as Record<string, unknown>;
  return [r.prompt, r.text, r.system].filter(x => typeof x === 'string').join('\n');
};

/** Reference images for an image job: the stored bytes of the named image assets in the same workspace. */
async function loadRefs(sql: Sql, env: Env, workspaceId: string, ids: unknown) {
  const list = Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string' && UUID_RE.test(x)).slice(0, 14) : [];
  const loaded = new Map<string, NonNullable<RunContext['refs']>[number]>();
  if (!list.length) return { refs: [], loadedIds: [] };
  const rows = await sql<{ id: string; r2_key: string | null; mime_type: string | null }[]>`
    SELECT id, r2_key, mime_type FROM assets WHERE id = ANY (${list}::uuid[]) AND workspace_id = ${workspaceId} AND kind = 'image'`;
  for (const r of rows) {
    // Providers take PNG, JPEG and WebP; placeholder SVGs are skipped.
    if (!r.r2_key || !/^image\/(png|jpeg|webp)$/.test(r.mime_type ?? '')) continue;
    const obj = await env.MEDIA.get(r.r2_key);
    if (obj) loaded.set(r.id, { mime: r.mime_type!, data: new Uint8Array(await new Response(obj.body).arrayBuffer()) });
  }
  // ANY does not preserve order. Slot order matters for prompts like "use image 2 for the coat".
  const loadedIds = list.map(id => id.toLowerCase()).filter(id => loaded.has(id));
  return { refs: loadedIds.map(id => loaded.get(id)!), loadedIds };
}

export async function runJob<C extends Capability>(sql: Sql, env: Env, input: JobInput<C>): Promise<JobOutcome> {
  const media = await workspaceMedia(sql, input.workspaceId);
  const { provider } = await providersOf(env).pick(input.capability, media);

  if (input.idempotencyKey) {
    const [prev] = await sql<{ id: string; status: string; output_asset_ids: string[]; cost_usd: number; error: string | null }[]>`
      SELECT id, status, output_asset_ids, cost_usd::float8 AS cost_usd, error FROM jobs WHERE idempotency_key = ${input.idempotencyKey}`;
    if (prev?.status === 'succeeded') return { status: 'succeeded', jobId: prev.id, assetIds: prev.output_asset_ids, costUsd: prev.cost_usd };
    if (prev?.status === 'refused') return { status: 'refused', jobId: prev.id, code: 'refused', message: prev.error ?? 'Refused' };
  }

  // 1. context
  let lineKind: LineKind | null = null;
  if (input.lineId) {
    const [line] = await sql<{ kind: LineKind }[]>`SELECT kind FROM lines WHERE id = ${input.lineId}`;
    if (!line) return { status: 'refused', jobId: null, code: 'line_not_found', message: 'That line does not exist.' };
    lineKind = line.kind;
  }
  const rules = input.projectId ? await loadRules(sql, input.projectId) : null;

  // 2. policy
  const policy: PolicyResult = rules
    ? checkJobPolicy({ capability: input.capability, lineKind, rules, prompt: promptOf(input.request) })
    : input.capability === 'video' && !VIDEO_ENABLED
      ? { ok: false, code: 'coming_soon', message: VIDEO_COMING_SOON }
      : { ok: true };
  const estimate = provider.estimate(input.request as never);

  const insertJob = (status: string, error: string | null) => sql<{ id: string }[]>`
    INSERT INTO jobs (workspace_id, project_id, thread_id, shot_id, line_id, capability, provider, model_id, request,
                      status, idempotency_key, est_cost_usd, attempts, error, created_by)
    VALUES (${input.workspaceId}, ${input.projectId}, ${input.threadId ?? null}, ${input.shotId ?? null}, ${input.lineId ?? null},
            ${input.capability}, ${provider.id}, ${provider.model}, ${sql.json(input.request as never)},
            ${status}, ${input.idempotencyKey ?? null}, ${estimate}, ${status === 'refused' ? 0 : 1}, ${error}, ${input.userId ?? null})
    RETURNING id`;

  if (!policy.ok) {
    const [job] = await insertJob('refused', policy.message);
    if (input.threadId) await postEvent(sql, input.threadId, 'flag', `Refused: ${policy.message}`, { job_id: job.id, code: policy.code });
    return { status: 'refused', jobId: job.id, code: policy.code, message: policy.message };
  }

  // 3. budgets
  if (input.threadId) {
    const [b] = await sql<{ budget: number; spent: number }[]>`
      SELECT t.budget_usd::float8 AS budget, coalesce(s.cost_usd, 0)::float8 AS spent
      FROM threads t LEFT JOIN thread_spend s ON s.thread_id = t.id WHERE t.id = ${input.threadId}`;
    if (b && b.budget > 0 && b.spent + estimate > b.budget) {
      const msg = `This would take the thread past its $${b.budget.toFixed(2)} budget ($${b.spent.toFixed(2)} spent, about $${estimate.toFixed(2)} more).`;
      const [job] = await insertJob('refused', msg);
      await postEvent(sql, input.threadId, 'flag', msg, { job_id: job.id, code: 'over_budget' });
      return { status: 'refused', jobId: job.id, code: 'over_budget', message: msg };
    }
  }
  if (input.projectId) {
    const [b] = await sql<{ budget: number; spent: number }[]>`
      SELECT p.budget_usd::float8 AS budget, s.spent_usd::float8 AS spent
      FROM projects p JOIN project_spend s ON s.project_id = p.id WHERE p.id = ${input.projectId}`;
    if (b && b.budget > 0 && b.spent + estimate > b.budget) {
      const msg = `This would take the project past its $${b.budget.toFixed(2)} budget.`;
      const [job] = await insertJob('refused', msg);
      return { status: 'refused', jobId: job.id, code: 'over_budget', message: msg };
    }
  }

  // 4. run (the database guard checks the project's rules again on insert)
  const [job] = await insertJob('running', null);
  let result;
  try {
    const { refs, loadedIds } = input.capability === 'image'
      ? await loadRefs(sql, env, input.workspaceId, (input.request as { refs?: unknown }).refs)
      : { refs: [], loadedIds: [] };
    if (input.capability === 'image') {
      await sql`UPDATE jobs SET loaded_reference_ids = ${loadedIds}::uuid[] WHERE id = ${job.id}`;
    }
    result = await provider.run(input.request as never, { refs });
  } catch (e) {
    result = { status: 'failed' as const, error: (e as Error).message };
  }
  if (result.status === 'running') {
    await sql`UPDATE jobs SET external_id = ${result.externalId} WHERE id = ${job.id}`;
    return { status: 'running', jobId: job.id };
  }
  if (result.status === 'failed') {
    await sql`UPDATE jobs SET status = 'failed', error = ${result.error}, cost_usd = ${result.costUsd ?? 0} WHERE id = ${job.id}`;
    if (input.threadId) await postEvent(sql, input.threadId, 'job_update', `${input.capability} job failed: ${result.error}`, { job_id: job.id });
    return { status: 'failed', jobId: job.id, error: result.error };
  }

  // A language model's answer is returned to the caller, not kept as an Asset.
  const text = input.capability === 'llm' ? textOf(result.outputs[0]?.body) : undefined;
  const assetIds: string[] = [];
  for (const out of input.capability === 'llm' ? [] : result.outputs) {
    // A voiced recitation line plays unless a recording (or an earlier voice) already plays there.
    const recitation = lineKind === 'recitation' && out.kind === 'audio_voice';
    const plays = recitation && !(await sql`${playingAsset(sql, { owner: 'line_id', id: input.lineId!, kind: 'audio_recitation' })}`).length;
    const { id } = await keepAsset(sql, env.MEDIA, {
      workspaceId: input.workspaceId, projectId: input.projectId,
      kind: recitation ? 'audio_recitation' : out.kind, role: recitation ? 'recitation' : out.role, mime: out.mime, ext: out.ext,
      body: out.body, durationMs: out.durationMs, width: out.width, height: out.height,
      owner: { lineId: input.lineId, shotId: input.shotId, characterId: input.characterId, sceneId: input.sceneId },
      provenance: {
        provider: provider.id, model_id: provider.model, prompt: promptOf(input.request).slice(0, 4000),
        job_id: job.id, thread_id: input.threadId ?? null, cost_usd: result.costUsd / result.outputs.length, ...out.meta,
      },
      license: 'generated', createdBy: input.userId, status: plays ? 'selected' : 'candidate',
    });
    assetIds.push(id);
  }
  await sql`
    UPDATE jobs SET status = 'succeeded', cost_usd = ${result.costUsd}, external_id = ${result.externalId ?? null},
                    output_asset_ids = ${assetIds}::uuid[]
    WHERE id = ${job.id}`;
  if (input.threadId && input.capability !== 'llm') {
    await postEvent(sql, input.threadId, 'output', `${assetIds.length} ${input.capability} output${assetIds.length === 1 ? '' : 's'}`,
      { job_id: job.id, asset_ids: assetIds, capability: input.capability, cost_usd: result.costUsd });
  }
  return { status: 'succeeded', jobId: job.id, assetIds, costUsd: result.costUsd, ...(text !== undefined ? { text } : {}) };
}

const textOf = (body: string | Uint8Array | undefined) => (body === undefined ? '' : typeof body === 'string' ? body : new TextDecoder().decode(body));
