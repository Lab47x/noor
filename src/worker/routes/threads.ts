import { Hono } from 'hono';
import { z } from 'zod';
import { UUID_RE } from '../../shared/domain';
import { fail, json, projectAccess, type AppEnv, type Ctx } from '../context';
import { threadEvent } from '../jobs';
import { threadDetail } from '../queries';
import { runThread } from '../runner';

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
  const sql = c.get('sql'), user = c.get('user');
  await threadEvent(sql, t.id, 'message', body, {}, { kind: 'user', userId: user.id });
  // A follow-up reopens finished work in the same thread rather than starting a new one.
  if (['ready_for_review', 'resolved', 'idle', 'failed'].includes(t.status)) {
    await sql`UPDATE threads SET status = 'queued', wait_reason = '' WHERE id = ${t.id}`;
  }
  return c.json({ ok: true }, 201);
});

const Transition = z.object({ action: z.enum(['approve', 'request_changes', 'pause', 'resume', 'resolve', 'reopen']), note: z.string().max(4000).optional() });

threads.post('/threads/:id/transition', async c => {
  const t = await threadAccess(c, c.req.param('id'), 'editor');
  const { action, note } = await json(c, Transition);
  const sql = c.get('sql'), user = c.get('user');
  const [{ pending }] = await sql<{ pending: number }[]>`SELECT count(*)::int AS pending FROM decisions WHERE thread_id = ${t.id} AND status = 'pending'`;
  const to = ({ approve: 'resolved', request_changes: 'queued', pause: 'idle', resume: 'queued', resolve: 'resolved', reopen: 'queued' } as const)[action];
  if (action === 'approve' && t.status !== 'ready_for_review') fail(409, 'Only a thread that is ready for review can be approved');
  if ((action === 'approve' || action === 'resolve') && pending) fail(409, 'Answer the open decisions first', 'pending_decisions');
  if (action === 'pause' && !['working', 'queued'].includes(t.status)) fail(409, 'Only queued or working threads can be paused');
  await sql`UPDATE threads SET status = ${to}, wait_reason = ${action === 'pause' ? `Paused by ${user.display_name}` : ''} WHERE id = ${t.id}`;
  const label = { approve: 'approved this thread', request_changes: 'asked for changes', pause: 'paused this thread', resume: 'resumed this thread', resolve: 'resolved this thread', reopen: 'reopened this thread' }[action];
  await threadEvent(sql, t.id, action === 'request_changes' && note ? 'message' : 'system', note && action === 'request_changes' ? note : `${user.display_name} ${label}.`, { action },
    action === 'request_changes' && note ? { kind: 'user', userId: user.id } : { kind: 'system' });
  return c.json({ ok: true, status: to });
});

threads.post('/threads/:id/run', async c => {
  const t = await threadAccess(c, c.req.param('id'), 'editor');
  const sql = c.get('sql'), user = c.get('user');
  if (t.status === 'resolved') fail(409, 'This thread is resolved. Reopen it first.');
  const [{ blocked }] = await sql<{ blocked: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM thread_dependencies d JOIN threads dt ON dt.id = d.depends_on_thread_id
                   WHERE d.thread_id = ${t.id} AND dt.status <> 'resolved') AS blocked`;
  if (blocked) fail(409, 'This thread waits on other threads that are not resolved yet', 'blocked');
  const result = await runThread(sql, c.env, t, user.id);
  return c.json(result);
});

threads.post('/decisions/:id/answer', async c => {
  const id = c.req.param('id');
  if (!UUID_RE.test(id)) fail(404, 'Decision not found');
  const sql = c.get('sql'), user = c.get('user');
  const [d] = await sql<{ id: string; thread_id: string; status: string; gate: string | null; question: string;
    options: { label: string; consequence: string; action?: string }[] }[]>`
    SELECT id, thread_id, status, gate, question, options FROM decisions WHERE id = ${id}`;
  if (!d) fail(404, 'Decision not found');
  const t = await threadAccess(c, d.thread_id, 'editor');
  const { option, note } = await json(c, z.object({ option: z.number().int().min(0), note: z.string().max(2000).optional() }));
  if (d.status !== 'pending') fail(409, 'This decision was already answered');
  const opt = d.options[option];
  if (!opt) fail(422, 'No such option');

  // Only a person answers: the answer is tied to the signed-in user, never to an agent.
  await sql.begin(async tx => {
    await tx`UPDATE decisions SET status = 'answered', answered_option = ${option}, answered_by_user_id = ${user.id},
                                  answered_at = now(), note = ${note ?? ''}
             WHERE id = ${d.id} AND status = 'pending'`;
    await tx`INSERT INTO thread_events (thread_id, kind, author_kind, author_user_id, body, data)
             VALUES (${t.id}, 'decision', 'user', ${user.id}, ${`${user.display_name} chose: ${opt.label}`},
                     ${tx.json({ decision_id: d.id, option, gate: d.gate } as never)})`;
    if (d.gate === 'script_lock' && opt.action === 'approve') {
      await tx`UPDATE scripts SET status = 'locked', locked_at = now(), locked_by_user_id = ${user.id}
               WHERE id = (SELECT id FROM current_scripts WHERE project_id = ${t.project_id})`;
    }
    // The coordinator records the decision in project memory, with the person's approval attached.
    const line = `\n- **${new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}** · ${d.question} ${opt.label}. *${user.display_name}*`;
    await tx`
      INSERT INTO memory_files (workspace_id, project_id, path, content, updated_by_kind, approved_by_user_id)
      VALUES (${t.workspace_id}, ${t.project_id}, 'decisions.md', ${'# Decisions\n' + line}, 'coordinator', ${user.id})
      ON CONFLICT (workspace_id, project_id, path)
      DO UPDATE SET content = memory_files.content || ${line}, updated_by_kind = 'coordinator', approved_by_user_id = ${user.id}`;
    const [{ pending }] = await tx<{ pending: number }[]>`SELECT count(*)::int AS pending FROM decisions WHERE thread_id = ${t.id} AND status = 'pending'`;
    if (!pending) {
      const next = opt.action === 'revise' || opt.action === 'retry' ? 'queued' : 'resolved';
      await tx`UPDATE threads SET status = ${next}, wait_reason = '' WHERE id = ${t.id}`;
    }
  });
  return c.json({ ok: true });
});
