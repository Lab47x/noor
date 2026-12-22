import { Hono } from 'hono';
import { UUID_RE } from '../../shared/domain';
import { SpendDecisionSchema, SpendLimitSchema } from '../../shared/spend';
import { fail, json, projectAccess, type AppEnv } from '../context';
import { approveSpend, setSpendLimit, spendAttempt, spendBalances } from '../spend';

// Price evidence, reservations, claims and receipts come from backend services.
// No route accepts a provider price, records a charge or starts a generation.
export const spend = new Hono<AppEnv>();

spend.get('/projects/:id/spend', async c => {
  const p = await projectAccess(c, c.req.param('id'), 'editor');
  const sql = c.get('sql');
  const summary = await sql.begin('isolation level repeatable read read only', async tx => {
    const balances = await spendBalances(tx, p);
    const attempts = await tx`
      SELECT id, provider, account_id, source, unit, action, state, maximum, held, charged, refunded,
             request->>'stage' AS stage, request->>'model' AS model, expires_at, created_at
      FROM spend_attempts WHERE project_id = ${p.id} AND workspace_id = ${p.workspace_id}
      ORDER BY created_at DESC`;
    return { balances, attempts };
  });
  return c.json(summary);
});

spend.put('/projects/:id/spend/limits', async c => {
  const p = await projectAccess(c, c.req.param('id'), 'admin');
  const sql = c.get('sql');
  await setSpendLimit(sql, p, c.get('user').id, await json(c, SpendLimitSchema));
  return c.json({ balances: await spendBalances(sql, p) });
});

spend.get('/projects/:id/spend/quotes/:quote', async c => {
  const p = await projectAccess(c, c.req.param('id'), 'editor');
  const id = c.req.param('quote');
  if (!UUID_RE.test(id)) fail(404, 'Spend quote not found');
  return c.json(await spendAttempt(c.get('sql'), p, id));
});

spend.post('/projects/:id/spend/quotes/:quote/approve', async c => {
  const p = await projectAccess(c, c.req.param('id'), 'admin');
  const id = c.req.param('quote');
  if (!UUID_RE.test(id)) fail(404, 'Spend quote not found');
  return c.json(await approveSpend(c.get('sql'), p, id, c.get('user').id, await json(c, SpendDecisionSchema)));
});
