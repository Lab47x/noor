// The job layer: every provider call goes through runJob.
//   1. load the project's effective rules and the target line
//   2. check policy (fixed recitation rule, music setting, speech targets)  -> refused jobs are recorded, never run
//   3. estimate cost and check the thread, project and monthly budgets (./budget.ts); only work billed to the
//      person's own accounts counts, and recording the job holds its estimate until it ends
//   4. call the provider, store outputs as media files and assets with provenance, record what it cost
// Today providers answer synchronously (stubs). Async providers will move steps 4+ into a background
// job queue in the desktop backend (submit, poll or wait, copy the file to the library) without changing this contract.
import { money, overBudgetMessage, type OverBudget } from '../shared/budget';
import { UUID_RE, VIDEO_COMING_SOON, VIDEO_ENABLED, type Capability, type LineKind } from '../shared/domain';
import { checkJobPolicy, type PolicyResult } from '../shared/rules';
import { keepAsset } from './assets';
import { budgetsPassed, monthName } from './budget';
import type { Env, Query, Sql } from './context';
import { providersOf } from './providers/registry';
import { mayHaveCharged, type ProviderResult, type RequestFor, type RunContext } from './providers/types';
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
  | { status: 'refused'; jobId: string | null; code: string; message: string; over?: OverBudget[] }
  | { status: 'failed'; jobId: string; error: string };

/** What went wrong with a job, in the provider's or the rules' words; empty when it succeeded or still runs. */
export const outcomeMessage = (o: JobOutcome): string => (o.status === 'failed' ? o.error : o.status === 'refused' ? o.message : '');

/** Whether a budget stopped this job: the person can raise it and go on, so the work after it waits. */
export const stoppedByBudget = (o: JobOutcome): o is Extract<JobOutcome, { status: 'refused' }> & { code: 'over_budget' } => o.status === 'refused' && o.code === 'over_budget';

/** The HTTP status a route answers a job outcome with: made, refused by the rules, failed at the provider, still running. */
export const outcomeStatus = (o: JobOutcome) => (o.status === 'succeeded' ? 201 : o.status === 'refused' ? 422 : o.status === 'failed' ? 502 : 202) as 201 | 422 | 502 | 202;

const promptOf = (req: unknown): string => {
  const r = req as Record<string, unknown>;
  return [r.prompt, r.text, r.system].filter(x => typeof x === 'string').join('\n');
};

/** Reference images for an image job: the stored bytes of the named image assets in the same workspace. */
async function loadRefs(sql: Sql, env: Env, workspaceId: string, ids: unknown): Promise<RunContext['refs']> {
  const list = Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string' && UUID_RE.test(x)).slice(0, 14) : [];
  if (!list.length) return [];
  const rows = await sql<{ r2_key: string | null; mime_type: string | null }[]>`
    SELECT r2_key, mime_type FROM assets WHERE id = ANY (${list}::uuid[]) AND workspace_id = ${workspaceId} AND kind = 'image'`;
  const refs: NonNullable<RunContext['refs']> = [];
  for (const r of rows) {
    // Providers take PNG, JPEG and WebP; placeholder SVGs are skipped.
    if (!r.r2_key || !/^image\/(png|jpeg|webp)$/.test(r.mime_type ?? '')) continue;
    const obj = await env.MEDIA.get(r.r2_key);
    if (obj) refs.push({ mime: r.mime_type!, data: new Uint8Array(await new Response(obj.body).arrayBuffer()) });
  }
  return refs;
}

/**
 * What came of an earlier job with this idempotency key: its answer when it ran, runs or was against the rules. A job
 * that failed or met a budget gives its key up, so the same ask can be tried again.
 */
async function earlier(tx: Query, key: string): Promise<JobOutcome | null> {
  const [prev] = await tx<{ id: string; status: string; output_asset_ids: string[]; cost_usd: number; error: string | null; refusal_code: string | null }[]>`
    SELECT id, status, output_asset_ids, cost_usd::float8 AS cost_usd, error, refusal_code FROM jobs WHERE idempotency_key = ${key}`;
  if (!prev) return null;
  if (prev.status === 'succeeded') return { status: 'succeeded', jobId: prev.id, assetIds: prev.output_asset_ids, costUsd: prev.cost_usd };
  if (prev.status === 'running' || prev.status === 'submitted') return { status: 'running', jobId: prev.id };
  if (prev.status === 'refused' && prev.refusal_code !== 'over_budget') return { status: 'refused', jobId: prev.id, code: prev.refusal_code ?? 'refused', message: prev.error ?? 'Refused' };
  await tx`UPDATE jobs SET idempotency_key = NULL WHERE id = ${prev.id}`;
  return null;
}

export async function runJob<C extends Capability>(sql: Sql, env: Env, input: JobInput<C>): Promise<JobOutcome> {
  const media = await workspaceMedia(sql, input.workspaceId);
  const { provider } = await providersOf(env).pick(input.capability, media);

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
  const billing = provider.billing ?? 'paid';
  const estimate = billing === 'paid' ? Math.max(0, provider.estimate(input.request as never)) : 0;

  const insertJob = async (tx: Query, status: 'running' | 'refused', why?: { code: string; message: string }) => {
    const [job] = await tx<{ id: string }[]>`
      INSERT INTO jobs (workspace_id, project_id, thread_id, shot_id, line_id, capability, provider, model_id, request,
                        status, idempotency_key, billing, est_cost_usd, attempts, error, refusal_code, created_by)
      VALUES (${input.workspaceId}, ${input.projectId}, ${input.threadId ?? null}, ${input.shotId ?? null}, ${input.lineId ?? null},
              ${input.capability}, ${provider.id}, ${provider.model}, ${tx.json(input.request as never)},
              ${status}, ${input.idempotencyKey ?? null}, ${billing}, ${estimate}, ${status === 'refused' ? 0 : 1}, ${why?.message ?? null},
              ${why?.code ?? null}, ${input.userId ?? null})
      RETURNING id`;
    return job.id;
  };

  // 3. budgets. One transaction checks them and records the job, and jobs of a workspace take turns at it, so two
  // side by side cannot both take the last dollar (or both use one idempotency key).
  const started = await sql.begin(async (tx): Promise<JobOutcome | { status: 'started'; jobId: string }> => {
    if (input.idempotencyKey) {
      await tx`SELECT 1 FROM workspaces WHERE id = ${input.workspaceId} FOR UPDATE`;
      const before = await earlier(tx, input.idempotencyKey);
      if (before) return before;
    }
    if (!policy.ok) return { status: 'refused', jobId: await insertJob(tx, 'refused', policy), code: policy.code, message: policy.message };
    const over = billing === 'paid'
      ? await budgetsPassed(tx, { workspaceId: input.workspaceId, projectId: input.projectId, threadId: input.threadId ?? null, estimate })
      : [];
    if (over.length) {
      const message = overBudgetMessage(over, estimate, monthName());
      return { status: 'refused', jobId: await insertJob(tx, 'refused', { code: 'over_budget', message }), code: 'over_budget', message, over };
    }
    // The database guard trigger checks the fixed rule again on insert.
    return { status: 'started', jobId: await insertJob(tx, 'running') };
  });
  if (started.status !== 'started') {
    if (started.status === 'refused' && input.threadId) {
      await postEvent(sql, input.threadId, 'flag', policy.ok ? started.message : `Refused: ${started.message}`,
        { job_id: started.jobId, code: started.code, ...(started.over ? { over: started.over, estimate_usd: estimate } : {}) });
    }
    return started;
  }
  const job = { id: started.jobId };

  // 4. run
  let result: ProviderResult;
  let sent = false;
  try {
    const refs = input.capability === 'image' ? await loadRefs(sql, env, input.workspaceId, (input.request as { refs?: unknown }).refs) : [];
    sent = true;
    result = await provider.run(input.request as never, { refs });
  } catch (e) {
    result = { status: 'failed', error: (e as Error).message, costUsd: sent && mayHaveCharged(e) ? estimate : 0 };
  }
  if (result.status === 'running') {
    await sql`UPDATE jobs SET external_id = ${result.externalId} WHERE id = ${job.id}`;
    return { status: 'running', jobId: job.id };
  }
  // A plan can turn into paid credits while it answers, so the answer says how it was paid for in the end.
  const paidFor = result.billing ?? billing;
  const costUsd = paidFor === 'paid' ? result.costUsd ?? 0 : 0;
  if (result.status === 'failed') {
    const error = costUsd > 0 ? `${result.error} It may have been charged, so ${money(costUsd)} counts toward your budget.` : result.error;
    await sql`UPDATE jobs SET status = 'failed', error = ${error}, billing = ${paidFor}, cost_usd = ${costUsd} WHERE id = ${job.id}`;
    if (input.threadId) await postEvent(sql, input.threadId, 'job_update', `${input.capability} job failed: ${error}`, { job_id: job.id });
    return { status: 'failed', jobId: job.id, error };
  }

  // A language model's answer is returned to the caller, not kept as an Asset.
  const text = input.capability === 'llm' ? textOf(result.outputs[0]?.body) : undefined;
  const assetIds: string[] = [];
  for (const out of input.capability === 'llm' ? [] : result.outputs) {
    const { id } = await keepAsset(sql, env.MEDIA, {
      workspaceId: input.workspaceId, projectId: input.projectId, kind: out.kind, role: out.role, mime: out.mime, ext: out.ext,
      body: out.body, durationMs: out.durationMs, width: out.width, height: out.height,
      owner: { lineId: input.lineId, shotId: input.shotId, characterId: input.characterId, sceneId: input.sceneId },
      provenance: {
        provider: provider.id, model_id: provider.model, prompt: promptOf(input.request).slice(0, 4000),
        job_id: job.id, thread_id: input.threadId ?? null, cost_usd: costUsd / result.outputs.length, ...out.meta,
      },
      license: 'generated', createdBy: input.userId, status: 'candidate',
    });
    assetIds.push(id);
  }
  await sql`
    UPDATE jobs SET status = 'succeeded', billing = ${paidFor}, cost_usd = ${costUsd}, external_id = ${result.externalId ?? null},
                    output_asset_ids = ${assetIds}::uuid[]
    WHERE id = ${job.id}`;
  if (input.threadId && input.capability !== 'llm') {
    await postEvent(sql, input.threadId, 'output', `${assetIds.length} ${input.capability} output${assetIds.length === 1 ? '' : 's'}`,
      { job_id: job.id, asset_ids: assetIds, capability: input.capability, cost_usd: costUsd });
  }
  return { status: 'succeeded', jobId: job.id, assetIds, costUsd, ...(text !== undefined ? { text } : {}) };
}

const textOf = (body: string | Uint8Array | undefined) => (body === undefined ? '' : typeof body === 'string' ? body : new TextDecoder().decode(body));
