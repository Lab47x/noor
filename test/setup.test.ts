// First run of the desktop app: an empty database, the welcome screen's setup call, and the optional samples.
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDatabase, type Database } from '../src/server/database';
import { createHttpApp, LAUNCH_COOKIE } from '../src/server/http';
import { MemoryBucket } from './helpers';

const root = path.resolve(__dirname, '..');
const secret = 'setup-secret-0123456789';
let database: Database;
let app: ReturnType<typeof createHttpApp>;

const call = async (method: string, url: string, body?: unknown) => {
  const r = await app.request(url, {
    method,
    headers: { cookie: `${LAUNCH_COOKIE}=${secret}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.json() as any };
};

beforeAll(async () => {
  database = await openDatabase({ dataDir: 'memory://', migrationsDir: path.join(root, 'db/migrations') });
  app = createHttpApp({
    env: {
      SQL: database.sql, MEDIA: new MemoryBucket(), AUTH_MODE: 'local',
      loadSample: () => database.runFile(path.join(root, 'db/seed/dev_seed.sql')),
    },
    launchSecret: secret,
  });
});
afterAll(async () => { await database?.close(); });

describe('first run', () => {
  it('starts empty, with the platform agents but no workspace and no user', async () => {
    const s = await call('GET', '/api/setup');
    expect(s.data).toEqual({ needed: true, sample: true });
    const [{ n }] = await database.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM agent_definitions WHERE workspace_id IS NULL`;
    expect(n).toBeGreaterThanOrEqual(10);
    expect((await call('GET', '/api/me')).status).toBe(401);
  });

  it('checks the names', async () => {
    expect((await call('POST', '/api/setup', { name: '', workspace_name: 'Studio' })).status).toBe(422);
  });

  it('makes the person and their workspace, adds the samples, and puts their own workspace first', async () => {
    const r = await call('POST', '/api/setup', { name: 'Sam Rivers', workspace_name: 'Tidewater', sample: true });
    expect(r.status).toBe(201);
    expect(r.data.slug).toBe('tidewater-2');
    expect(r.data.sample).toBe(true);
    const me = await call('GET', '/api/me');
    expect(me.data.user.display_name).toBe('Sam Rivers');
    expect(me.data.user.initials).toBe('SR');
    expect(me.data.workspaces.map((w: any) => w.slug)).toEqual(['tidewater-2', 'al-noor-studio', 'tidewater']);
    expect(me.data.workspaces.every((w: any) => w.role === 'owner')).toBe(true);
    expect((await call('GET', '/api/setup')).data.needed).toBe(false);
  });

  it('a project in the new workspace gets agents for its threads', async () => {
    const p = await call('POST', '/api/workspaces/tidewater-2/projects', { key: 'CAFE', name: 'The coffee shop' });
    expect(p.status).toBe(201);
    const t = await call('POST', `/api/projects/${p.data.id}/threads`, { title: 'Ambience for the cafe', type: 'sound' });
    expect(t.status).toBe(201);
    const [row] = await database.sql<{ agent: string }[]>`SELECT a.slug AS agent FROM threads th JOIN agent_definitions a ON a.id = th.agent_id WHERE th.id = ${t.data.id}`;
    expect(row.agent).toBe('sound');
  });

  it('runs only once', async () => {
    expect((await call('POST', '/api/setup', { name: 'Again', workspace_name: 'Again' })).status).toBe(409);
  });
});
