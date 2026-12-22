import { Hono } from 'hono';
import { z } from 'zod';
import { MAX_BUDGET_USD } from '../../shared/budget';
import { UUID_RE } from '../../shared/domain';
import { fail, json, projectAccess, type AppEnv, type Ctx } from '../context';
import { threadDetail } from '../queries';
import { runPasses } from '../runner';
import { ACTIONS, answerDecision, followUp, runThread, setThreadBudget, transition } from '../threadLifecycle';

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

const Transition = z.object({ action: z.enum(ACTIONS), note: z.string().max(4000).optional() });

threads.post('/threads/:id/transition', async c => {
  const t = await threadAccess(c, c.req.param('id'), 'editor');
  const { action, note } = await json(c, Transition);
  const r = await transition(c.get('sql'), t.id, action, { user: c.get('user'), note });
  if (!r.ok) return fail(r.status, r.message, r.code);
  return c.json(r);
});

threads.put('/threads/:id/budget', async c => {
  const t = await threadAccess(c, c.req.param('id'), 'editor');
  const { budget_usd } = await json(c, z.object({ budget_usd: z.number().min(0).max(MAX_BUDGET_USD).nullable() }));
  await setThreadBudget(c.get('sql'), t.id, budget_usd, c.get('user'));
  return c.json({ ok: true });
});

threads.post('/threads/:id/run', async c => {
  const t = await threadAccess(c, c.req.param('id'), 'editor');
  const sql = c.get('sql');
  const r = await runThread(sql, t.id, runPasses(sql, c.env, c.get('user').id));
  if (!r.ok) return fail(r.status, r.message, r.code);
  return c.json({ status: r.status, outcomes: r.outcomes });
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
