import { Hono } from 'hono';
import { z } from 'zod';
import { UUID_RE } from '../../shared/domain';
import { fail, json, projectAccess, type AppEnv, type Ctx } from '../context';
import { threadDetail } from '../queries';
import { runPasses } from '../runner';
import { holdScript } from '../workingScript';
import { ACTIONS, answerDecision, followUp, runThread, transition } from '../threadLifecycle';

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

threads.post('/threads/:id/script-review', async c => {
  const t = await threadAccess(c, c.req.param('id'), 'editor');
  if (t.type !== 'script') return fail(422, 'Open a script thread to request review.');
  const card = await c.get('sql').begin(async tx => {
    await holdScript(tx, t.project_id);
    const [thread] = await tx`SELECT status FROM threads WHERE id = ${t.id} FOR UPDATE`;
    if (!['ready_for_review', 'waiting_on_you'].includes(String(thread.status)))
      return fail(409, 'The thread is not ready for review.');
    const [s] = await tx`SELECT id, version, title, status FROM current_scripts WHERE project_id = ${t.project_id}`;
    if (!s || s.status === 'locked') return fail(409, 'There is no unlocked script to review.');
    const [existing] = await tx`SELECT d.id FROM decisions d JOIN script_reviews r ON r.decision_id = d.id
      WHERE d.thread_id = ${t.id} AND d.status = 'pending'
        AND r.script_id = ${s.id} AND r.snapshot = noor_script_snapshot(${s.id})`;
    if (existing) return existing;
    await tx`UPDATE decisions SET status = 'withdrawn' WHERE thread_id = ${t.id} AND gate = 'script_lock' AND status = 'pending'`;
    const options = [
      { label: 'Lock script', consequence: 'Keep these words and require a new version for revisions.', action: 'approve' },
      { label: 'Request changes', consequence: 'Keep editing this draft.', action: 'revise' },
    ];
    const [row] = await tx`INSERT INTO decisions (thread_id, gate, question, options)
      VALUES (${t.id}, 'script_lock', ${'Lock script v' + s.version + ' · ' + s.title + '?'}, ${tx.json(options)}) RETURNING id`;
    return row;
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
