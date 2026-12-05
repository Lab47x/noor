// Noor API. The desktop app's backend (src/server) serves it under /api next to the React app.
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { dbRuleError, withDb, withUser, type AppEnv } from './context';
import { media } from './routes/media';
import { projects } from './routes/projects';
import { threads } from './routes/threads';
import { workspaces } from './routes/workspaces';

export const app = new Hono<AppEnv>().basePath('/api');

app.get('/health', c => c.json({ ok: true, service: 'noor', time: new Date().toISOString() }));

app.use('*', withDb, withUser);
app.route('/', workspaces);
app.route('/', projects);
app.route('/', threads);
app.route('/', media);

app.notFound(c => c.json({ error: 'Not found' }, 404));

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    return c.json({ error: err.message, code: typeof err.cause === 'string' ? err.cause : undefined }, err.status);
  }
  const rule = dbRuleError(err);
  if (rule) return c.json({ error: rule.message, code: rule.code }, rule.status);
  console.error(err);
  return c.json({ error: 'Something went wrong on our side.' }, 500);
});
