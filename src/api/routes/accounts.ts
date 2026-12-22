// Settings, Accounts: connect a language model. Keys go in, status lines come out; secrets never do.
import { Hono } from 'hono';
import { z } from 'zod';
import { CONNECTION_IDS, type AccountsService, type ConnectionId } from '../accounts';
import { fail, json, type AppEnv } from '../context';

export const accounts = new Hono<AppEnv>();

const Id = z.enum(CONNECTION_IDS);
const KeyId = z.enum(['anthropic_key', 'openai_key']);

function service(c: { env: { ACCOUNTS?: AccountsService } }): AccountsService {
  if (!c.env.ACCOUNTS) fail(501, 'Accounts are set up in the Noor desktop app.', 'accounts_unavailable');
  return c.env.ACCOUNTS!;
}

function id(raw: string): ConnectionId {
  const r = Id.safeParse(raw);
  if (!r.success) fail(404, 'No such connection');
  return r.data!;
}

accounts.get('/accounts', async c => c.json(await service(c).overview()));

accounts.put('/accounts/preferred', async c => {
  const { id: pick } = await json(c, z.object({ id: z.union([Id, z.literal('auto')]) }));
  return c.json(await service(c).setPreferred(pick));
});

accounts.put('/accounts/paid-fallback', async c => {
  const { on } = await json(c, z.object({ on: z.boolean() }));
  return c.json(await service(c).setPaidFallback(on));
});

accounts.post('/accounts/claude_code/use', async c => c.json(await service(c).useClaudeCode()));

accounts.post('/accounts/claude_code/sign-in', async c => c.json(await service(c).claudeSignIn()));

accounts.put('/accounts/claude_code/path', async c => {
  const { path } = await json(c, z.object({ path: z.string().trim().max(1024).nullable() }));
  return c.json(await service(c).setClaudePath(path || null));
});

accounts.post('/accounts/chatgpt/sign-in', async c => {
  const body = await c.req.json().catch(() => ({}));
  const { differentAccount } = z.object({ differentAccount: z.boolean().optional() }).parse(body ?? {});
  return c.json(await service(c).chatgptSignIn({ differentAccount }));
});

accounts.post('/accounts/chatgpt/cancel', async c => {
  await service(c).chatgptCancel();
  return c.json({ ok: true });
});

accounts.post('/accounts/:id/check', async c => c.json(await service(c).check(id(c.req.param('id')))));

accounts.put('/accounts/:id/key', async c => {
  const which = KeyId.safeParse(c.req.param('id'));
  if (!which.success) fail(404, 'This connection does not take a key');
  const { key } = await json(c, z.object({ key: z.string().trim().min(8).max(512) }));
  return c.json(await service(c).setKey(which.data!, key));
});

accounts.put('/accounts/:id/model', async c => {
  const { model } = await json(c, z.object({ model: z.string().trim().max(200).nullable() }));
  return c.json(await service(c).setModel(id(c.req.param('id')), model || null));
});

accounts.delete('/accounts/:id', async c => c.json(await service(c).disconnect(id(c.req.param('id')))));
