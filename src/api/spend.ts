import {
  SpendDecisionSchema, SpendEventSchema, SpendLimitSchema, SpendQuoteSchema, SpendRequestSchema,
  type SpendDecision, type SpendEvent, type SpendLimit, type SpendQuote, type SpendRequest, type SpendState,
} from '../shared/spend';
import { fail, type ProjectAccess, type Query, type Sql, type Tx } from './context';

type Project = Pick<ProjectAccess, 'id' | 'workspace_id'>;
interface Attempt extends SpendQuote {
  id: string;
  state: SpendState;
  job_id: string | null;
  external_id: string | null;
  approved_by: string | null;
  charged: string;
  refunded: string;
  held: string;
  expired: boolean;
}

// Every writer takes the same project lock before checking the current state.
// In particular a second reservation sees the first transaction's committed hold.
async function lockProject(tx: Tx, p: Project) {
  const [row] = await tx`SELECT id FROM projects WHERE id = ${p.id} AND workspace_id = ${p.workspace_id} FOR UPDATE`;
  if (!row) fail(404, 'Project not found');
}

async function requireManager(tx: Tx, p: Project, userId: string | null) {
  const [member] = await tx`
    SELECT 1 FROM workspace_members WHERE workspace_id = ${p.workspace_id} AND user_id = ${userId}
      AND role IN ('owner','admin') FOR SHARE`;
  if (!member) fail(403, 'Spending requires a workspace owner or admin.', 'forbidden');
}

async function checkThread(tx: Tx, p: Project, id: string) {
  const [thread] = await tx`SELECT 1 FROM threads WHERE id = ${id} AND project_id = ${p.id}`;
  if (!thread) fail(404, 'Thread not found');
}

export async function setSpendLimit(sql: Sql, p: Project, userId: string, input: SpendLimit) {
  const { account: a, scope, ceiling, expiresAt } = SpendLimitSchema.parse(input);
  await sql.begin(async tx => {
    await lockProject(tx, p);
    await requireManager(tx, p, userId);
    if (scope.kind === 'thread') await checkThread(tx, p, scope.key);
    await tx`
      INSERT INTO spend_limits (project_id, provider, account_id, source, unit, scope, scope_key, ceiling, expires_at, changed_by)
      VALUES (${p.id}, ${a.provider}, ${a.accountId}, ${a.source}, ${a.unit}, ${scope.kind},
              ${scope.kind === 'project' ? '' : scope.key}, ${ceiling}, ${expiresAt}, ${userId})`;
  });
}

export async function spendBalances(sql: Query, p: Project) {
  return sql`
    SELECT b.* FROM spend_balances b JOIN projects p ON p.id = b.project_id
    WHERE b.project_id = ${p.id} AND p.workspace_id = ${p.workspace_id}
    ORDER BY b.provider, b.account_id, b.source, b.unit, b.scope, b.scope_key`;
}

// The cut resolver passes the selected attempts, including source ancestors.
// Reusing one take in many ranges never multiplies its charge. An unresolved
// selected take retains its hold separately from known expenditure.
export async function spendForSelection(sql: Query, p: Project, attemptIds: string[]) {
  return sql`
    SELECT provider, account_id, source, unit, sum(charged - refunded) AS spent,
           coalesce(sum(charged - refunded) FILTER (WHERE id = ANY (${attemptIds}::uuid[])), 0) AS contributing,
           coalesce(sum(held) FILTER (WHERE id = ANY (${attemptIds}::uuid[])), 0) AS contributing_held
    FROM spend_attempts WHERE project_id = ${p.id} AND workspace_id = ${p.workspace_id}
    GROUP BY provider, account_id, source, unit`;
}

export async function spendAttempt(sql: Query, p: Project, id: string): Promise<Attempt> {
  const [row] = await sql<Attempt[]>`
    SELECT id, request, pricing, state, job_id, external_id, approved_by, charged, refunded, held,
           expires_at <= clock_timestamp() AS expired
    FROM spend_attempts WHERE id = ${id} AND project_id = ${p.id} AND workspace_id = ${p.workspace_id}`;
  if (!row) fail(404, 'Spend quote not found');
  return row;
}

const mismatch = () => fail(409, 'This operation already exists with different details.', 'spend_conflict');
const invalidState = () => fail(409, 'The spending decision does not allow this transition.', 'spend_state');

// Backend pricing adapter only. Never accept a client-supplied price or issue
// another attempt when a request for the original quote is retried.
export async function issueSpendQuote(sql: Sql, p: Project, input: SpendQuote) {
  const { request: r, pricing } = SpendQuoteSchema.parse(input);
  const a = r.account;
  return sql.begin(async tx => {
    await lockProject(tx, p);
    const [prior] = await tx`
      SELECT id, request = ${tx.json(r)} AND pricing = ${tx.json(pricing)} AS same
      FROM spend_quotes WHERE workspace_id = ${p.workspace_id} AND project_id = ${p.id}
        AND connection_id = ${r.connectionId} AND action = ${r.action} AND operation_key = ${r.operationKey}`;
    if (prior) {
      if (!prior.same) mismatch();
      return spendAttempt(tx, p, prior.id);
    }

    if (r.threadId) await checkThread(tx, p, r.threadId);
    const [quote] = await tx`
      INSERT INTO spend_quotes (workspace_id, project_id, connection_id, provider, account_id, source, unit,
                                action, operation_key, request, pricing, maximum, expires_at)
      SELECT ${p.workspace_id}, ${p.id}, ${r.connectionId}, ${a.provider}, ${a.accountId}, ${a.source}, ${a.unit},
             ${r.action}, ${r.operationKey}, ${tx.json(r)}, ${tx.json(pricing)}, ${pricing.maximum}, ${pricing.expiresAt}
      WHERE ${pricing.expiresAt}::timestamptz > clock_timestamp()
      RETURNING id`;
    if (!quote) fail(409, 'The quoted price has expired.', 'quote_expired');
    return spendAttempt(tx, p, quote.id);
  });
}

export async function approveSpend(sql: Sql, p: Project, id: string, userId: string, decision: SpendDecision) {
  const { maximum } = SpendDecisionSchema.parse(decision);
  return sql.begin(async tx => {
    await lockProject(tx, p);
    await requireManager(tx, p, userId);
    const attempt = await spendAttempt(tx, p, id);
    if (attempt.pricing.maximum !== maximum) mismatch();
    if (attempt.approved_by) return attempt;
    if (attempt.expired) fail(409, 'The quoted price has expired.', 'quote_expired');
    await tx`INSERT INTO spend_events (quote_id, kind, actor_id) VALUES (${id}, 'approved', ${userId})`;
    return spendAttempt(tx, p, id);
  });
}

async function checkAuthority(tx: Tx, p: Project, attempt: Attempt) {
  if (!attempt.approved_by) fail(409, 'A human must approve this exact quote.', 'approval_required');
  await requireManager(tx, p, attempt.approved_by);
  if (attempt.request.threadId) await checkThread(tx, p, attempt.request.threadId);
  // A claim already has its hold. Check lowered or newly introduced ceilings too.
  const [checks] = await tx`
    SELECT q.expires_at > clock_timestamp() AS fresh,
           bool_or(b.scope = 'project') AS configured,
           bool_and(NOT b.expired AND b.ceiling >= b.held + b.charged - b.refunded
                    + CASE WHEN ${attempt.state} = 'reserved' THEN 0 ELSE q.maximum END) AS allowed,
           bool_and(coalesce((q.pricing->>'balance')::numeric >= b.held
                    + CASE WHEN ${attempt.state} = 'reserved' THEN 0 ELSE q.maximum END, true)) AS funded
    FROM spend_quotes q LEFT JOIN spend_balances b ON b.project_id = q.project_id
      AND b.account_id = q.account_id AND b.provider = q.provider AND b.unit = q.unit AND b.source = q.source
      AND (b.scope = 'project' OR (b.scope = 'stage' AND b.scope_key = q.request->>'stage')
        OR (b.scope = 'thread' AND b.scope_key = q.request->>'threadId')
        OR (b.scope = 'batch' AND b.scope_key = q.request->>'batchId'))
    WHERE q.id = ${attempt.id} GROUP BY q.id`;
  if (!checks.fresh) fail(409, 'The quoted price has expired.', 'quote_expired');
  if (!checks.configured || !checks.allowed || !checks.funded)
    fail(409, 'The maximum exceeds available spending authority.', 'spend_limit');
}

// Only a backend worker with a freshly resolved request may reserve or claim.
// JSONB compares object fields independent of order, preserving input slot order.
async function currentAttempt(tx: Tx, p: Project, id: string, current: SpendRequest) {
  await lockProject(tx, p);
  const [quote] = await tx`
    SELECT request = ${tx.json(SpendRequestSchema.parse(current))} AS same FROM spend_quotes
    WHERE id = ${id} AND project_id = ${p.id} AND workspace_id = ${p.workspace_id}`;
  if (!quote) fail(404, 'Spend quote not found');
  if (!quote.same) mismatch();
  return spendAttempt(tx, p, id);
}

async function checkJob(tx: Tx, p: Project, request: SpendRequest, jobId: string) {
  const [job] = await tx`
    SELECT 1 FROM jobs WHERE id = ${jobId} AND workspace_id = ${p.workspace_id} AND project_id = ${p.id}
      AND provider = ${request.account.provider} AND model_id = ${request.model}
      AND thread_id IS NOT DISTINCT FROM ${request.threadId ?? null}::uuid
      AND request = ${tx.json(request)} AND status = 'submitted' FOR UPDATE`;
  if (!job) mismatch();
}

export async function reserveSpend(sql: Sql, p: Project, id: string, current: SpendRequest, jobId: string | null = null) {
  return sql.begin(async tx => {
    const attempt = await currentAttempt(tx, p, id, current);
    if (attempt.state !== 'quoted' && attempt.state !== 'approved') {
      if (attempt.job_id !== jobId) mismatch();
      return attempt;
    }
    await checkAuthority(tx, p, attempt);
    if (jobId) await checkJob(tx, p, attempt.request, jobId);
    await tx`INSERT INTO spend_events (quote_id, kind, job_id, amount)
             VALUES (${id}, 'reserved', ${jobId}, ${attempt.pricing.maximum})`;
    return spendAttempt(tx, p, id);
  });
}

// Only the caller that commits the first claim receives claimed=true. A worker
// restarting with a claim but no acknowledgement must reconcile, never resend.
export async function claimSpend(sql: Sql, p: Project, id: string, current: SpendRequest) {
  return sql.begin(async tx => {
    const attempt = await currentAttempt(tx, p, id, current);
    if (attempt.state !== 'reserved') return { claimed: false, attempt };
    if (attempt.job_id) await checkJob(tx, p, attempt.request, attempt.job_id);
    await checkAuthority(tx, p, attempt);
    if (attempt.request.account.source !== 'simulation')
      fail(409, 'Live connector dispatch is disabled.', 'connector_disabled');
    await tx`INSERT INTO spend_events (quote_id, kind) VALUES (${id}, 'claimed')`;
    return { claimed: true, attempt: await spendAttempt(tx, p, id) };
  });
}

// Internal reconciliation only. A release is proof of no charge (or a local
// pre-send cancellation), never a timeout. An actual overcharge must be logged
// even when it exceeds the quote. It consumes authority like any other charge.
export async function recordSpend(sql: Sql, p: Project, id: string, input: SpendEvent) {
  const event = SpendEventSchema.parse(input);
  const externalId = 'externalId' in event ? event.externalId : null;
  const receipt = event.kind === 'released' && event.proof === 'unsent' ? 'local:' + event.receipt
    : 'receipt' in event ? event.receipt : null;
  const amount = 'amount' in event ? event.amount : '0';
  return sql.begin(async tx => {
    await lockProject(tx, p);
    const attempt = await spendAttempt(tx, p, id);
    const [prior] = await tx`
      SELECT kind = ${event.kind} AND external_id IS NOT DISTINCT FROM ${externalId}::text
             AND amount = ${amount} AS same
      FROM spend_events WHERE quote_id = ${id}
        AND (receipt = ${receipt} OR (receipt IS NULL AND kind = ${event.kind}))`;
    if (prior) {
      if (!prior.same) mismatch();
      return attempt;
    }

    // An acknowledgement or receipt routed to the wrong attempt must never
    // create a second charge (or refund) in the same account's project book.
    if (externalId || receipt) {
      const a = attempt.request.account;
      const [collision] = await tx`
        SELECT 1 FROM spend_events e JOIN spend_quotes q ON q.id = e.quote_id
        WHERE q.project_id = ${p.id} AND q.provider = ${a.provider} AND q.account_id = ${a.accountId}
          AND q.source = ${a.source} AND q.unit = ${a.unit} AND q.id <> ${id}
          AND (e.external_id = ${externalId} OR e.receipt = ${receipt}) LIMIT 1`;
      if (collision) mismatch();
    }

    const state = attempt.state;
    if (event.kind === 'refund') {
      const [check] = await tx`
        SELECT ${amount}::numeric <= charged - refunded AS valid FROM spend_attempts WHERE id = ${id}`;
      if (!check.valid) fail(409, 'Refund exceeds the outstanding charge.', 'refund_limit');
    } else if (event.kind === 'unknown') {
      if (state !== 'claimed') invalidState();
    } else if (event.kind === 'running') {
      if (state !== 'claimed' && state !== 'unknown') invalidState();
    } else if (event.kind === 'released' && event.proof === 'unsent') {
      if (state !== 'reserved') invalidState();
    } else if (!['claimed', 'unknown', 'running'].includes(state)) {
      invalidState();
    }
    await tx`INSERT INTO spend_events (quote_id, kind, receipt, external_id, amount)
             VALUES (${id}, ${event.kind}, ${receipt}, ${externalId}, ${amount})`;
    return spendAttempt(tx, p, id);
  });
}
