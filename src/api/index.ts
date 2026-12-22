// Noor API. The desktop app's backend (src/server) serves it under /api next to the React app.
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { AccountError } from './accounts';
import { dbRuleError, withDb, withUser, type AppEnv } from './context';
import { accounts } from './routes/accounts';
import { connectors } from './routes/connectors';
import { film } from './routes/film';
import { filmNotes } from './routes/filmNotes';
import { handovers } from './routes/handovers';
import { guides } from './routes/guides';
import { inspection } from './routes/inspection';
import { spend } from './routes/spend';
import { media } from './routes/media';
import { mediaProviders } from './routes/mediaProviders';
import { projects } from './routes/projects';
import { script } from './routes/script';
import { sound } from './routes/sound';
import { renders } from './routes/renders';
import { setup, workspaceCreate } from './routes/setup';
import { threads } from './routes/threads';
import { workspaces } from './routes/workspaces';

export const app = new Hono<AppEnv>().basePath('/api');

app.get('/health', c => c.json({ ok: true, service: 'noor', time: new Date().toISOString() }));

// First run happens before there is a user, so its routes answer before withUser runs.
app.route('/', setup);

app.use('*', withDb, withUser);
app.route('/', workspaceCreate);
app.route('/', workspaces);
app.route('/', projects);
app.route('/', script);
app.route('/', sound);
app.route('/', renders);
app.route('/', threads);
app.route('/', media);
app.route('/', accounts);
app.route('/', mediaProviders);
app.route('/', connectors);
app.route('/', film);
app.route('/', filmNotes);
app.route('/', handovers);
app.route('/', guides);
app.route('/', inspection);
app.route('/', spend);

app.notFound(c => c.json({ error: 'Not found' }, 404));

app.onError((err, c) => {
  if (err instanceof AccountError) return c.json({ error: err.message, code: err.code }, err.status);
  if (err instanceof HTTPException) {
    return c.json({ error: err.message, code: typeof err.cause === 'string' ? err.cause : undefined }, err.status);
  }
  const rule = dbRuleError(err);
  if (rule) return c.json({ error: rule.message, code: rule.code }, rule.status);
  console.error(err);
  return c.json({ error: 'Something went wrong on our side.' }, 500);
});
