import { Hono } from 'hono';
import { z } from 'zod';
import { UUID_RE } from '../../shared/domain';
import type { StageSnapshot } from '../../shared/handovers';
import { fail, json, projectAccess, type AppEnv, type Ctx, type CurrentUser, type Tx } from '../context';
import { threadDetail } from '../queries';
import { runPasses } from '../runner';
import { holdScript } from '../workingScript';
import { ACTIONS, answerDecision, createThread, followUp, runThread, transition } from '../threadLifecycle';

export const threads = new Hono<AppEnv>();

async function threadAccess(c: Ctx, id: string, min: 'viewer' | 'editor' = 'viewer') {
  if (!UUID_RE.test(id)) fail(404, 'Thread not found');
  const sql = c.get('sql');
  const [t] = await sql<{ id: string; project_id: string; status: string; type: string; title: string; brief: string }[]>`
    SELECT id, project_id, status, type, title, brief FROM threads WHERE id = ${id}`;
  if (!t) fail(404, 'Thread not found');
  const p = await projectAccess(c, t.project_id, min);
  return { ...t, workspace_id: p.workspace_id, key: p.key };
}

threads.get('/threads/:id', async c => {
  const t = await threadAccess(c, c.req.param('id'));
  return c.json(await threadDetail(c.get('sql'), t.id));
});

threads.post('/threads/:id/messages', async c => {
  const t = await threadAccess(c, c.req.param('id'), 'editor');
  const { body } = await json(c, z.object({ body: z.string().trim().min(1).max(8000) }));
  await followUp(c.get('sql'), t.id, { body, userId: c.get('user').id, via: 'thread' });
  return c.json({ ok: true }, 201);
});

const Transition = z.object({ action: z.enum(ACTIONS), note: z.string().max(4000).optional(), pass_id: z.uuid().optional() });

threads.post('/threads/:id/transition', async c => {
  const t = await threadAccess(c, c.req.param('id'), 'editor');
  const { action, note, pass_id } = await json(c, Transition);
  const r = await transition(c.get('sql'), t.id, action, { user: c.get('user'), note, expectedPassId: pass_id });
  if (!r.ok) return fail(r.status, r.message, r.code);
  return c.json(r);
});

threads.post('/threads/:id/run', async c => {
  const t = await threadAccess(c, c.req.param('id'), 'editor');
  const sql = c.get('sql');
  const r = await runThread(sql, t.id, runPasses(sql, c.env, c.get('user').id));
  if (!r.ok) return fail(r.status, r.message, r.code);
  return c.json({ status: r.status, outcomes: r.outcomes });
});

// A project review can reuse a writer's card. A thread refresh stays scoped to that thread.
async function scriptReview(tx: Tx, projectId: string, user: CurrentUser, threadId?: string) {
  await holdScript(tx, projectId);
  if (threadId) {
    const [thread] = await tx`SELECT status FROM threads WHERE id = ${threadId} FOR UPDATE`;
    if (!['ready_for_review', 'waiting_on_you'].includes(String(thread?.status)))
      return fail(409, 'The thread is not ready for review.');
  }
  const [s] = await tx`SELECT id, version, title, status FROM current_scripts WHERE project_id = ${projectId}`;
  if (!s || s.status === 'locked') return fail(409, 'There is no unlocked script to review.');
  const [existing] = await tx<{ id: string }[]>`
    SELECT d.id FROM decisions d JOIN script_reviews r ON r.decision_id = d.id JOIN threads t ON t.id = d.thread_id
    WHERE t.project_id = ${projectId} AND d.gate = 'script_lock' AND d.status = 'pending'
      ${threadId ? tx`AND d.thread_id = ${threadId}` : tx``}
      AND r.script_id = ${s.id} AND r.snapshot = noor_script_snapshot(${s.id})
    ORDER BY d.created_at DESC, d.id LIMIT 1 FOR UPDATE OF d`;
  if (existing) return existing;
  if (threadId) {
    await tx`UPDATE decisions SET status = 'withdrawn' WHERE thread_id = ${threadId} AND gate = 'script_lock' AND status = 'pending'`;
  } else {
    const thread = await createThread(tx, {
      projectId, type: 'script', title: 'Review script v' + s.version,
      brief: 'Review the current draft of ' + s.title + ' before locking its words.',
      startedBy: { kind: 'user', user },
    });
    if (!thread.ok) return fail(thread.status, thread.message, thread.code);
    threadId = thread.id;
    await tx`UPDATE threads SET status = 'waiting_on_you', wait_reason = 'Review the script.' WHERE id = ${threadId}`;
    await tx`INSERT INTO coordinator_messages (project_id, author_kind, body, refs)
      VALUES (${projectId}, 'coordinator', ${'Script v' + s.version + ' is ready for your review. 0 credits spent.'}, ${tx.json([thread.ref])})`;
  }
  const options = [
    { label: 'Lock script', consequence: 'Keep these words and require a new version for revisions.', action: 'approve' },
    { label: 'Request changes', consequence: 'Keep editing this draft.', action: 'revise' },
  ];
  const [row] = await tx<{ id: string }[]>`INSERT INTO decisions (thread_id, gate, question, options)
    VALUES (${threadId}, 'script_lock', ${'Lock script v' + s.version + ' · ' + s.title + '?'}, ${tx.json(options)}) RETURNING id`;
  return row;
}

threads.post('/threads/:id/script-review', async c => {
  const t = await threadAccess(c, c.req.param('id'), 'editor');
  if (t.type !== 'script') return fail(422, 'Open a script thread to request review.');
  return c.json(await c.get('sql').begin(tx => scriptReview(tx, t.project_id, c.get('user'), t.id)));
});

threads.post('/projects/:id/script-review', async c => {
  const p = await projectAccess(c, c.req.param('id'), 'editor');
  await json(c, z.strictObject({}));
  const card = await c.get('sql').begin(async tx => {
    const { id } = await scriptReview(tx, p.id, c.get('user'));
    // Read the trigger's captured words and the actual option order used by /answer.
    const [review] = await tx<{
      version: number; snapshot: NonNullable<StageSnapshot['script']>; options: { label: string; action: string }[];
    }[]>`SELECT s.version, r.snapshot, d.options FROM decisions d
      JOIN script_reviews r ON r.decision_id = d.id JOIN scripts s ON s.id = r.script_id WHERE d.id = ${id}`;
    return { id, version: review.version, snapshot: review.snapshot, options: review.options.map(({ label, action }) => ({ label, action })) };
  });
  return c.json(card);
});

threads.post('/decisions/:id/answer', async c => {
  const id = c.req.param('id');
  if (!UUID_RE.test(id)) fail(404, 'Decision not found');
  const [d] = await c.get('sql')<{ thread_id: string }[]>`SELECT thread_id FROM decisions WHERE id = ${id}`;
  if (!d) fail(404, 'Decision not found');
  await threadAccess(c, d.thread_id, 'editor');
  const { option, note } = await json(c, z.object({ option: z.number().int().min(0), note: z.string().max(2000).optional() }));
  const r = await answerDecision(c.get('sql'), id, { option, note, user: c.get('user') });
  if (!r.ok) return fail(r.status, r.message, r.code);
  return c.json({ ok: true });
});
