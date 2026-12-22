// Budgets. The job layer asks one question before it calls a provider: would this pass a budget? The answer is read
// under a lock on the workspace, in the transaction that also records the job, and a running job counts for its
// estimate (jobs.spent_usd in db/migrations/0007_budgets.sql). So any number of jobs side by side stay inside.
import type { BudgetView, OverBudget } from '../shared/budget';
import type { Query, Sql } from './context';
import { postEvent } from './threadLifecycle';

/** The first moment of this month on this computer's clock: a creator's month, not UTC's. */
export const monthStart = (now = new Date()) => new Date(now.getFullYear(), now.getMonth(), 1);
export const monthName = (now = new Date()) => now.toLocaleDateString('en-US', { month: 'long' });

/**
 * The budgets a paid job of this estimate would pass, the narrowest first; empty when it may run. Takes a lock on the
 * workspace until the caller's transaction ends, so record the job in the same transaction.
 */
export async function budgetsPassed(tx: Query, j: { workspaceId: string; projectId: string | null; threadId: string | null; estimate: number }): Promise<OverBudget[]> {
  const [w] = await tx<{ limit: number | null }[]>`SELECT monthly_budget_usd::float8 AS limit FROM workspaces WHERE id = ${j.workspaceId} FOR UPDATE`;
  const spent = (where: ReturnType<Sql>) => tx<{ spent: number; held: number }[]>`
    SELECT coalesce(sum(spent_usd), 0)::float8 AS spent, coalesce(sum(spent_usd) FILTER (WHERE status IN ('submitted', 'running')), 0)::float8 AS held
    FROM jobs WHERE ${where}`;
  const over: OverBudget[] = [];
  const check = async (scope: OverBudget['scope'], limit: number | null | undefined, where: ReturnType<Sql>) => {
    if (limit === null || limit === undefined) return;
    const [s] = await spent(where);
    // A budget that is used up stops everything that costs money, also when the price of the next job is unknown.
    if (s.spent >= limit || s.spent + j.estimate > limit + 1e-9) over.push({ scope, limit, ...s });
  };
  if (j.threadId) {
    const [t] = await tx<{ limit: number | null }[]>`SELECT budget_usd::float8 AS limit FROM threads WHERE id = ${j.threadId}`;
    await check('thread', t?.limit, tx`thread_id = ${j.threadId}`);
  }
  if (j.projectId) {
    const [p] = await tx<{ limit: number | null }[]>`SELECT budget_usd::float8 AS limit FROM projects WHERE id = ${j.projectId}`;
    await check('project', p?.limit, tx`project_id = ${j.projectId}`);
  }
  await check('month', w?.limit, tx`workspace_id = ${j.workspaceId} AND created_at >= ${monthStart()}`);
  return over;
}

/** What the workspace spent on the person's own accounts this month, work in progress included. */
export async function spentThisMonth(sql: Query, workspaceId: string): Promise<number> {
  const [{ spent }] = await sql<{ spent: number }[]>`
    SELECT coalesce(sum(spent_usd), 0)::float8 AS spent FROM jobs WHERE workspace_id = ${workspaceId} AND created_at >= ${monthStart()}`;
  return spent;
}

/** Everything Settings, Budget shows for a workspace. */
export async function budgetView(sql: Sql, workspaceId: string): Promise<BudgetView> {
  const from = monthStart();
  const [month] = await sql<Omit<BudgetView['month'], 'name'>[]>`
    SELECT w.monthly_budget_usd::float8 AS limit_usd, coalesce(sum(j.spent_usd), 0)::float8 AS spent_usd,
           coalesce(sum(j.spent_usd) FILTER (WHERE j.status IN ('submitted', 'running')), 0)::float8 AS held_usd,
           coalesce(sum(j.spent_usd) FILTER (WHERE j.status IN ('failed', 'cancelled')), 0)::float8 AS uncertain_usd
    FROM workspaces w LEFT JOIN jobs j ON j.workspace_id = w.id AND j.created_at >= ${from}
    WHERE w.id = ${workspaceId} GROUP BY w.id`;
  const covered = await sql<BudgetView['covered']>`
    SELECT provider, capability, count(*)::int AS jobs FROM jobs
    WHERE workspace_id = ${workspaceId} AND created_at >= ${from} AND billing = 'plan' AND status = 'succeeded'
    GROUP BY provider, capability ORDER BY jobs DESC`;
  const paid = await sql<BudgetView['paid']>`
    SELECT provider, capability, count(*)::int AS jobs, sum(spent_usd)::float8 AS spent_usd FROM jobs
    WHERE workspace_id = ${workspaceId} AND created_at >= ${from} AND spent_usd > 0
    GROUP BY provider, capability ORDER BY sum(spent_usd) DESC`;
  const projects = await sql<BudgetView['projects']>`
    SELECT p.id, p.key, p.name, p.color, p.mode, p.budget_usd::float8 AS limit_usd, s.spent_usd::float8 AS spent_usd,
           coalesce((SELECT sum(j.spent_usd) FROM jobs j WHERE j.project_id = p.id AND j.created_at >= ${from}), 0)::float8 AS month_usd
    FROM projects p JOIN project_spend s ON s.project_id = p.id
    WHERE p.workspace_id = ${workspaceId} AND p.archived_at IS NULL ORDER BY p.created_at, p.key`;
  return { month: { name: monthName(), ...month }, covered: [...covered], paid: [...paid], projects: [...projects] };
}

const CLOSED = 'Noor closed while this was running.';

/**
 * Jobs still marked as running when the backend starts were cut off when Noor closed or crashed. The provider may have
 * finished and charged them, so a paid one counts for its estimate. Threads cut off mid-run say so and can run again.
 */
export async function settleInterrupted(sql: Sql): Promise<number> {
  const cut = await sql<{ id: string }[]>`SELECT id FROM jobs WHERE status IN ('submitted', 'running')`;
  for (const j of cut) {
    try {
      await sql`
        UPDATE jobs SET status = 'failed', cost_usd = CASE WHEN billing = 'paid' THEN est_cost_usd ELSE 0 END,
                        error = ${CLOSED} || CASE WHEN billing = 'paid' THEN ' It may have been charged, so its estimate counts toward your budget.' ELSE '' END
        WHERE id = ${j.id}`;
    } catch (e) {
      console.error(`job ${j.id} could not be settled`, e);
    }
  }
  const threads = await sql<{ id: string }[]>`
    UPDATE threads SET status = 'failed', wait_reason = ${`${CLOSED} Run it again.`} WHERE status = 'working' AND resume_since IS NOT NULL RETURNING id`;
  for (const t of threads) await postEvent(sql, t.id, 'system', `${CLOSED} What it finished is kept. Run it again to go on.`, {}, { kind: 'system' });
  return cut.length;
}
