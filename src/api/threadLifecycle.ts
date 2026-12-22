// The Thread lifecycle. Every change to a thread's status, checklist and events goes through this module:
// creation (agent, budget, the project rules that decide what may start), follow-ups and handoffs, the review
// transitions, decisions, runs (may it run, start, finish), and the outside events that move a waiting thread on
// (recordings arrived, render finished). The work of a run is passed in as a function, so today's one-pass runner
// (runner.ts) and the agent runtime that replaces it plug into the same lifecycle.
import {
  AGENT_FOR_TYPE, STATUS_LABEL, THREAD_TYPE_LABEL, VIDEO_COMING_SOON, parseThreadRef, threadTypeComingSoon,
  type ThreadStatus, type ThreadType,
} from '../shared/domain';
import type { Query, Sql, Tx } from './context';
import { effectiveBrief } from './brief';
import { reviewBlocker } from './reviewCut';
import type { JobOutcome } from './jobs';
import { loadRules } from './queries';
import { holdScript, lockScript } from './workingScript';

/** A refusal the caller shows as it is: `status` is the HTTP status a route answers with. */
export interface Refused { ok: false; status: 409 | 422; code: string; message: string }
const refuse = (status: 409 | 422, code: string, message: string): Refused => ({ ok: false, status, code, message });

export type Check = { text: string; state: 'done' | 'doing' | 'todo' }[];
type Author = { kind: 'agent' | 'system' | 'user'; userId?: string };
type Person = { id: string; display_name: string };

/** Posts an event on a thread and marks the thread as active. */
export async function postEvent(sql: Query, threadId: string, kind: string, body: string, data: Record<string, unknown> = {}, author: Author = { kind: 'agent' }) {
  await sql`
    INSERT INTO thread_events (thread_id, kind, author_kind, author_user_id, author_agent_id, body, data)
    VALUES (${threadId}, ${kind}, ${author.kind}, ${author.userId ?? null},
            ${author.kind === 'agent' ? sql`(SELECT agent_id FROM threads WHERE id = ${threadId})` : null},
            ${body}, ${sql.json(data as never)})`;
  await sql`UPDATE threads SET updated_at = now() WHERE id = ${threadId}`;
}

/** Writes where a thread landed. With `from`, only while it is still in that status; returns whether it wrote. */
async function setState(sql: Query, id: string, o: { status: ThreadStatus; checklist?: Check; progress: number; reason?: string; from?: ThreadStatus }) {
  const r = await sql`UPDATE threads SET status = ${o.status}, progress = ${o.progress}, wait_reason = ${o.reason ?? ''},
              checklist = ${o.checklist ? sql.json(o.checklist as never) : sql`checklist`}, updated_at = now()
            WHERE id = ${id} ${o.from ? sql`AND status = ${o.from}` : sql``}`;
  return r.count > 0;
}

// ---- creation

export interface NewThread {
  projectId: string;
  type: ThreadType;
  title: string;
  brief?: string;
  /** A person in the thread view, or the coordinator acting on a person's message in the project chat. */
  startedBy: { kind: 'user'; user: Person } | { kind: 'coordinator'; userId: string };
  /** Refs of threads in the same project (CAVE-3) this one waits on. */
  dependsOn?: string[];
  budgetUsd?: number;
}

/** Why the project rules would not let a thread of this type start, or null. */
async function startRefusal(sql: Query, projectId: string, type: ThreadType): Promise<Refused | null> {
  if (threadTypeComingSoon(type)) {
    return refuse(422, 'coming_soon', `${THREAD_TYPE_LABEL[type]} threads need video generation. ${VIDEO_COMING_SOON} The edit gives each still a slow camera move.`);
  }
  if (type !== 'music') return null;
  const rules = await loadRules(sql, projectId);
  if (rules.music === 'none') {
    return refuse(422, 'music_not_enabled', 'Music is off for this project, so a music thread cannot start. You can turn it on in the project rules.');
  }
  if (rules.music === 'imported') {
    return refuse(422, 'music_not_enabled', 'This project uses imported music only, so a music thread cannot start. Upload a track in the project rules and it plays under the story.');
  }
  return null;
}

/** Starts a thread with its agent's model and budget, if the project rules allow one of this type. */
export async function createThread(sql: Query, t: NewThread): Promise<{ ok: true; id: string; number: number; ref: string } | Refused> {
  const refused = await startRefusal(sql, t.projectId, t.type);
  if (refused) return refused;
  const [p] = await sql<{ key: string }[]>`SELECT key FROM projects WHERE id = ${t.projectId}`;
  const depIds: string[] = [];
  for (const ref of t.dependsOn ?? []) {
    const r = parseThreadRef(ref);
    const [d] = r && r.key === p.key ? await sql<{ id: string }[]>`SELECT id FROM threads WHERE project_id = ${t.projectId} AND number = ${r.number}` : [];
    if (!d) return refuse(422, 'bad_dependency', `Unknown thread ${ref}`);
    depIds.push(d.id);
  }
  const [agent] = await sql<{ id: string; model: string; default_budget_usd: number }[]>`
    SELECT id, model, default_budget_usd::float8 AS default_budget_usd FROM agent_definitions
    WHERE workspace_id IS NULL AND slug = ${AGENT_FOR_TYPE[t.type]}`;
  const by = t.startedBy;
  const started = by.kind === 'user' ? `${by.user.display_name} started this thread.` : 'Coordinator started this thread from your message in the project chat.';
  const userId = by.kind === 'user' ? by.user.id : by.userId;
  const insert = async (tx: Tx) => {
    const [row] = await tx<{ id: string; number: number }[]>`
      INSERT INTO threads (project_id, type, title, brief, status, agent_id, model, budget_usd, started_by_kind, started_by_user_id)
      VALUES (${t.projectId}, ${t.type}, ${t.title}, ${t.brief ?? ''}, 'queued', ${agent?.id ?? null}, ${agent?.model ?? null},
              ${t.budgetUsd ?? agent?.default_budget_usd ?? 5}, ${by.kind}, ${userId})
      RETURNING id, number`;
    for (const d of depIds) await tx`INSERT INTO thread_dependencies (thread_id, depends_on_thread_id) VALUES (${row.id}, ${d})`;
    await postEvent(tx, row.id, 'system', started, {}, { kind: 'system' });
    return row;
  };
  const row = 'begin' in sql ? await sql.begin(insert) : await insert(sql);
  return { ok: true, id: row.id, number: row.number, ref: `${p.key}-${row.number}` };
}

// ---- follow-ups

/** Adding a note and invalidating the old review are one change. A follow-up
 * during a run also keeps that pass from moving the new brief to review. */
export async function followUp(sql: Query, threadId: string, o: { body: string; userId: string; via: 'thread' | 'project_chat' }) {
  const append = async (tx: Tx) => {
    await tx`UPDATE threads SET status = 'queued', wait_reason = '', progress = 0 WHERE id = ${threadId}`;
    await tx`UPDATE decisions SET status = 'withdrawn' WHERE thread_id = ${threadId} AND gate = 'script_lock' AND status = 'pending'`;
    if (o.via === 'thread') await postEvent(tx, threadId, 'message', o.body, {}, { kind: 'user', userId: o.userId });
    else await postEvent(tx, threadId, 'handoff', o.body, { from: 'project_chat' }, { kind: 'user', userId: o.userId });
  };
  if ('begin' in sql) await sql.begin(append);
  else await append(sql);
}

// ---- review transitions

export const ACTIONS = ['approve', 'request_changes', 'pause', 'resume', 'resolve', 'reopen'] as const;
export type Action = (typeof ACTIONS)[number];

const TRANSITION: Record<Action, { to: ThreadStatus; said: string }> = {
  approve: { to: 'resolved', said: 'approved this thread' },
  request_changes: { to: 'queued', said: 'asked for changes' },
  pause: { to: 'idle', said: 'paused this thread' },
  resume: { to: 'queued', said: 'resumed this thread' },
  resolve: { to: 'resolved', said: 'resolved this thread' },
  reopen: { to: 'queued', said: 'reopened this thread' },
};

/** A person reviews or steers a thread. Approving needs a thread ready for review with no open decisions. */
export async function transition(sql: Sql, threadId: string, action: Action, o: { user: Person; note?: string; expectedPassId?: string }): Promise<{ ok: true; status: ThreadStatus } | Refused> {
  return sql.begin(async tx => {
    const [t] = await tx`SELECT status, project_id FROM threads WHERE id = ${threadId} FOR UPDATE`;
    let passId: string | undefined;
    if (action === 'approve') {
      if (t.status !== 'ready_for_review') return refuse(409, 'not_ready', 'Only a thread that is ready for review can be approved');
      const [latest] = await tx`SELECT id FROM thread_passes WHERE thread_id = ${threadId} ORDER BY started_at DESC LIMIT 1`;
      passId = latest?.id;
      if (o.expectedPassId !== undefined && o.expectedPassId !== passId)
        return refuse(409, 'stale_review', 'This review refers to an earlier run. Review the latest result first.');
      const reason = await reviewBlocker(tx, threadId, t.project_id);
      if (reason) return refuse(409, 'stale_frame_note', reason);
    }
    if (action === 'approve' || action === 'resolve') {
      const [pending] = await tx`SELECT id FROM decisions WHERE thread_id = ${threadId} AND status = 'pending' LIMIT 1`;
      if (pending) return refuse(409, 'pending_decisions', 'Answer the open decisions first');
    }
    if (action === 'pause' && !['working', 'queued'].includes(t.status)) return refuse(409, 'not_running', 'Only queued or working threads can be paused');
    const { to, said } = TRANSITION[action];
    await tx`UPDATE threads SET status = ${to}, wait_reason = ${action === 'pause' ? `Paused by ${o.user.display_name}` : ''} WHERE id = ${threadId}`;
    if (action === 'request_changes')
      await tx`UPDATE decisions SET status = 'withdrawn' WHERE thread_id = ${threadId} AND gate = 'script_lock' AND status = 'pending'`;
    if (action === 'request_changes' && o.note?.trim()) await postEvent(tx, threadId, 'message', o.note, { action }, { kind: 'user', userId: o.user.id });
    else await postEvent(tx, threadId, 'system', `${o.user.display_name} ${said}.`, { action, pass_id: passId }, { kind: 'user', userId: o.user.id });
    return { ok: true as const, status: to };
  });
}

// ---- decisions

/**
 * A person answers a decision card. Only a person answers: the answer is tied to the signed-in user. A script-lock
 * approval locks the script. Mirror answers to decisions.md while there is room. Once no decision is open the thread
 * moves on (back to work for a revise or retry, resolved otherwise).
 */
export async function answerDecision(sql: Sql, decisionId: string, o: { option: number; note?: string; user: Person }): Promise<{ ok: true } | Refused> {
  const [d] = await sql<{ id: string; thread_id: string; status: string; gate: string | null; question: string;
    options: { label: string; consequence: string; action?: string }[]; project_id: string; workspace_id: string }[]>`
    SELECT d.id, d.thread_id, d.status, d.gate, d.question, d.options, t.project_id, p.workspace_id
    FROM decisions d JOIN threads t ON t.id = d.thread_id JOIN projects p ON p.id = t.project_id WHERE d.id = ${decisionId}`;
  if (d.status !== 'pending') return refuse(409, 'already_answered', 'This decision was already answered');
  const opt = d.options[o.option];
  if (!opt) return refuse(422, 'no_option', 'No such option');
  return sql.begin(async tx => {
    if (d.gate === 'script_lock') await holdScript(tx, d.project_id);
    await tx`SELECT id FROM threads WHERE id = ${d.thread_id} FOR UPDATE`;
    const [pendingCard] = await tx`SELECT id FROM decisions WHERE id = ${d.id} AND status = 'pending' FOR UPDATE`;
    if (!pendingCard) return refuse(409, 'already_answered', 'This decision was already answered or withdrawn');
    if (d.gate === 'script_lock' && opt.action === 'approve'
        && !await lockScript(tx, d.project_id, d.id, o.user.id))
      return refuse(409, 'stale_review', 'This card cannot approve the current script. Request a fresh review in the script thread.');
    const [answered] = await tx`UPDATE decisions SET status = 'answered', answered_option = ${o.option}, answered_by_user_id = ${o.user.id},
                                  answered_at = now(), note = ${o.note ?? ''}
             WHERE id = ${d.id} AND status = 'pending' RETURNING id`;
    if (!answered) throw new Error('Decision changed while locked');
    await postEvent(tx, d.thread_id, 'decision', `${o.user.display_name} chose: ${opt.label}`, { decision_id: d.id, option: o.option, gate: d.gate },
      { kind: 'user', userId: o.user.id });
    if ((opt.action === 'revise' || opt.action === 'retry') && o.note?.trim())
      await postEvent(tx, d.thread_id, 'message', o.note, { decision_id: d.id }, { kind: 'user', userId: o.user.id });
    // The coordinator records the decision in project memory, with the person's approval attached.
    const line = `\n- **${new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}** · ${d.question} ${opt.label}. *${o.user.display_name}*`;
    await tx`
      INSERT INTO memory_files (workspace_id, project_id, path, content, updated_by_kind, approved_by_user_id)
      VALUES (${d.workspace_id}, ${d.project_id}, 'decisions.md', ${'# Decisions\n' + line}, 'coordinator', ${o.user.id})
      ON CONFLICT (workspace_id, project_id, path)
      DO UPDATE SET content = memory_files.content || ${line}, updated_by_kind = 'coordinator', approved_by_user_id = ${o.user.id}
      WHERE length(memory_files.content || ${line}) <= 64000`;
    const [{ pending }] = await tx<{ pending: number }[]>`SELECT count(*)::int AS pending FROM decisions WHERE thread_id = ${d.thread_id} AND status = 'pending'`;
    if (!pending) {
      const next = opt.action === 'revise' || opt.action === 'retry' ? 'queued' : 'resolved';
      await tx`UPDATE threads SET status = ${next}, wait_reason = '' WHERE id = ${d.thread_id}`;
    }
    return { ok: true as const };
  });
}

// ---- runs

interface ThreadInput { id: string; type: string; project_id: string; workspace_id: string; status: string; title: string; brief: string }
export interface RunningThread extends ThreadInput {
  passId: string;
  revision: number;
  /** Target selection uses the original assignment. A note is never a new scope. */
  originalBrief: string;
}

/** Where one pass of work leaves a thread. The lifecycle writes it; the work never sets a status itself. */
export interface PassOutcome {
  status: 'ready_for_review' | 'waiting_on_you' | 'failed' | 'working' | 'idle';
  checklist: Check;
  /** 0 to 100. Defaults: 100 ready for review, 40 working, 20 waiting, 0 otherwise. */
  progress?: number;
  /** Why the thread waits or failed, in a sentence. */
  reason?: string;
  /** Where the project takes recordings only: recitation lines waiting for one. The thread waits on you until they all have one. */
  recordings?: { lineId: string; ref: string }[];
  outcomes: JobOutcome[];
}

/** One pass of work on a thread: the one-pass runner today, the agent runtime later, a scripted pass in tests. */
export type Work = (t: RunningThread) => Promise<PassOutcome>;

const ASK_FOR = 'Ask for ';

// A desktop backend owns its database. "Working" is also a resumable status (including the
// sample threads), so guard the actual pass, including the time spent waiting on a provider.
const inFlight = new Set<string>();
type RunResult = { ok: true; status: string; outcomes: JobOutcome[]; passId?: string } | Refused;

/**
 * Runs one pass of a thread's work: refuses a resolved thread or one whose inputs are not resolved, keeps a video
 * thread waiting while video is coming soon, then marks it working, does the work and writes where it landed.
 */
export async function runThread(sql: Sql, threadId: string, work: Work): Promise<RunResult> {
  if (inFlight.has(threadId)) return refuse(409, 'run_conflict', 'A pass is already running in this thread.');
  inFlight.add(threadId);
  try {
    return await runPass(sql, threadId, work);
  } finally {
    inFlight.delete(threadId);
  }
}

async function runPass(sql: Sql, threadId: string, work: Work): Promise<RunResult> {
  const [t] = await sql<(ThreadInput & { blocked: boolean })[]>`
    SELECT t.id, t.type, t.project_id, p.workspace_id, t.status, t.title, t.brief,
           EXISTS (SELECT 1 FROM thread_dependencies d JOIN threads dt ON dt.id = d.depends_on_thread_id
                   WHERE d.thread_id = t.id AND dt.status <> 'resolved') AS blocked
    FROM threads t JOIN projects p ON p.id = t.project_id WHERE t.id = ${threadId}`;
  if (t.status === 'resolved') return refuse(409, 'resolved', 'This thread is resolved. Reopen it first.');
  if (t.blocked) return refuse(409, 'blocked', 'This thread waits on other threads that are not resolved yet');
  if (threadTypeComingSoon(t.type as ThreadType)) {
    // Kept for when video generation is turned on; until then the thread waits instead of running.
    await postEvent(sql, t.id, 'message', `${VIDEO_COMING_SOON} This thread waits until it is turned on.`, {}, { kind: 'system' });
    await setState(sql, t.id, { status: 'idle', checklist: [{ text: 'Wait for video generation', state: 'todo' }], progress: 0, reason: VIDEO_COMING_SOON });
    return { ok: true, status: 'idle', outcomes: [] };
  }
  const claim = await sql.begin(async tx => {
    const [current] = await tx`SELECT status FROM threads WHERE id = ${t.id} FOR UPDATE`;
    if (!current || current.status !== t.status)
      return refuse(409, 'run_conflict', 'This thread has already started or changed. Reload it before running.');
    if (t.type === 'edit') {
      const [render] = await tx`SELECT id FROM renders WHERE thread_id = ${t.id} AND status IN ('queued', 'rendering') LIMIT 1`;
      if (render) return refuse(409, 'run_conflict', 'A render is already queued or running in this thread.');
    }
    const reason = await reviewBlocker(tx, t.id, t.project_id);
    if (reason) return refuse(409, 'stale_frame_note', reason);
    const brief = await effectiveBrief(tx, t.id, t.brief);
    // One desktop backend owns the database. Any unfinished pass left behind
    // after restart has no worker. Keep its history separate from this run.
    await tx`UPDATE thread_passes SET status = 'superseded', finished_at = now() WHERE thread_id = ${t.id} AND status = 'working'`;
    const [pass] = await tx<{ id: string }[]>`
      INSERT INTO thread_passes (thread_id, revision, effective_brief, event_ids)
      VALUES (${t.id}, ${brief.revision}, ${brief.effective_brief}, ${brief.event_ids}::bigint[])
      RETURNING id`;
    await tx`UPDATE threads SET status = 'working', progress = 10, wait_reason = '' WHERE id = ${t.id}`;
    return { ok: true as const, passId: pass.id, brief: brief.effective_brief, revision: brief.revision };
  });
  if (!claim.ok) return claim;
  let out: PassOutcome;
  try {
    out = await work({ ...t, ...claim, originalBrief: t.brief });
  } catch (e) {
    console.error(e);
    out = { status: 'failed', checklist: [], reason: `The run stopped: ${(e as Error).message || e}`.slice(0, 300), outcomes: [] };
  }
  if (out.recordings?.length) {
    const refs = out.recordings.map(m => m.ref).join(' and ');
    const n = out.recordings.length;
    await postEvent(sql, t.id, 'flag', `This project takes recordings only for recitation. ${refs} ${n === 1 ? 'has' : 'have'} no recording. Please record or upload ${n === 1 ? 'it' : 'them'} in the Script view.`,
      { missing: out.recordings.map(m => m.lineId) });
    out = { ...out, status: 'waiting_on_you', progress: out.progress ?? 80, checklist: [...out.checklist, { text: `${ASK_FOR}${refs}`, state: 'doing' }],
      reason: `${n} recitation line${n === 1 ? ' needs' : 's need'} a recording: ${refs}.` };
  }
  const progress = out.progress ?? ({ ready_for_review: 100, working: 40, waiting_on_you: 20 } as Record<string, number>)[out.status] ?? 0;
  const status = await sql.begin(tx => finishPass(tx, t.id, claim.passId, { ...out, progress }));
  return { ok: true, status, outcomes: out.outcomes, passId: claim.passId };
}

// Keep late results and their costs inspectable. A follow-up, pause, stale
// frame or faster render callback must win over a returning provider.
async function finishPass(tx: Tx, id: string, passId: string, out: PassOutcome & { progress: number }) {
  const [thread] = await tx<{ status: ThreadStatus; project_id: string }[]>`
    SELECT status, project_id FROM threads WHERE id = ${id} FOR UPDATE`;
  const reason = await reviewBlocker(tx, id, thread.project_id);
  const stale = thread.status !== 'working' || !!reason;
  const status = stale ? 'superseded' : out.status;
  const jobs = out.outcomes.flatMap(o => o.jobId ? [o.jobId] : []);
  const [updated] = await tx`
    UPDATE thread_passes SET status = ${status}, finished_at = ${status === 'working' ? tx`NULL` : tx`now()`},
      job_ids = ${jobs}::uuid[]
    WHERE id = ${passId} AND thread_id = ${id} AND status = 'working' RETURNING revision`;
  if (!updated) return thread.status;
  if (stale) {
    await postEvent(tx, id, 'flag', reason ?? 'This result belongs to an earlier run. Your later changes are preserved.',
      { pass_id: passId, revision: updated.revision }, { kind: 'system' });
    if (thread.status !== 'working' || !reason) return thread.status;
    await setState(tx, id, { status: 'idle', progress: 0, reason });
    return 'idle';
  }
  await setState(tx, id, out);
  // Keep the project conversation up to date even when work finishes in a specialist view.
  // Only report a final outcome for a task that was already part of the conversation.
  if (out.status !== 'working') {
    const statusLabel = STATUS_LABEL[out.status];
    await tx`INSERT INTO coordinator_messages (project_id, author_kind, body, refs)
      SELECT t.project_id, 'coordinator', t.title || ' · ' || ${statusLabel}::text,
             jsonb_build_array(p.key || '-' || t.number)
      FROM threads t JOIN projects p ON p.id = t.project_id
      WHERE t.id = ${id} AND EXISTS (
        SELECT 1 FROM coordinator_messages m WHERE m.project_id = t.project_id
          AND m.refs @> jsonb_build_array(p.key || '-' || t.number))`;
  }
  return out.status;
}

// ---- outside events

/**
 * A person recorded or imported a recitation. Once no recitation line in the project is missing a recording, the
 * voice and localization threads that waited for them move on to review.
 */
export async function recordingsArrived(sql: Query, projectId: string) {
  const [{ missing }] = await sql<{ missing: number }[]>`SELECT count(*)::int AS missing FROM missing_recitations(${projectId})`;
  if (missing) return;
  const waiting = await sql<{ id: string; checklist: Check }[]>`
    SELECT id, checklist FROM threads WHERE project_id = ${projectId} AND type IN ('voice', 'localization') AND status = 'waiting_on_you'`;
  for (const w of waiting) {
    const checklist = (w.checklist ?? []).map(c => (c.text.startsWith(ASK_FOR) && c.state !== 'done' ? { ...c, state: 'done' as const } : c));
    if (!(await setState(sql, w.id, { status: 'ready_for_review', checklist, progress: 100, from: 'waiting_on_you' }))) continue;
    await sql`UPDATE thread_passes SET status = 'ready_for_review'
      WHERE id = (SELECT id FROM thread_passes WHERE thread_id = ${w.id} ORDER BY started_at DESC LIMIT 1)
        AND status = 'waiting_on_you'`;
    await postEvent(sql, w.id, 'system', 'Every recitation line has a recording now.', {}, { kind: 'system' });
  }
}

export const RENDER_CHECKLIST = (render: 'todo' | 'doing' | 'done'): Check => [{ text: 'Check render readiness', state: 'done' }, { text: 'Render', state: render }];

/** A render a thread asked for finished: the files go on the thread and it is ready for review, or it failed and says why. */
export async function renderFinished(sql: Sql, threadId: string, o: { ok: boolean; body: string; assetIds: string[]; passId?: string | null }) {
  await sql.begin(async tx => {
    const result = o.ok
      ? { status: 'ready_for_review' as const, checklist: RENDER_CHECKLIST('done'), progress: 100 }
      : { status: 'failed' as const, checklist: RENDER_CHECKLIST('doing'), progress: 0, reason: o.body.slice(0, 300) };
    if (o.passId) await finishPass(tx, threadId, o.passId, { ...result, outcomes: [] });
    else await setState(tx, threadId, result);
    await postEvent(tx, threadId, o.assetIds.length ? 'output' : 'message', o.body,
      { asset_ids: o.assetIds, capability: 'render', pass_id: o.passId });
  });
}
