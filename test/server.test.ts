// The desktop backend: the database on a private socket, media files on disk, and the launch-secret gate.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDatabase, type Database } from '../src/server/database';
import { FileBucket } from '../src/server/files';
import { createHttpApp, LAUNCH_COOKIE } from '../src/server/http';

const root = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'noor-test-'));
const secret = 'test-secret-0123456789';
let database: Database;
let app: ReturnType<typeof createHttpApp>;

beforeAll(async () => {
  database = await openDatabase({
    dataDir: 'memory://',
    migrationsDir: path.join(root, 'db/migrations'),
    seedFile: path.join(root, 'db/seed/dev_seed.sql'),
  });
  const staticDir = path.join(tmp, 'web');
  fs.mkdirSync(path.join(staticDir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><title>Noor</title>');
  fs.writeFileSync(path.join(staticDir, 'assets', 'app.js'), 'console.log(1)');
  app = createHttpApp({
    env: { SQL: database.sql, MEDIA: new FileBucket(path.join(tmp, 'media')), AUTH_MODE: 'local' },
    staticDir,
    launchSecret: secret,
  });
});

afterAll(async () => {
  await database?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const withCookie = (value = secret) => ({ headers: { cookie: `${LAUNCH_COOKIE}=${value}` } });

describe('database', () => {
  it('keeps simultaneous project, timing, spend and render reads isolated on the desktop socket', async () => {
    const [p] = await database.sql`SELECT id FROM projects WHERE key = 'CAVE'`;
    const paths = ['storyboard', 'timing', 'spend', 'renders', 'timeline'];
    const results = await Promise.all(paths.map(path => app.request('/api/projects/' + p.id + '/' + path, withCookie())));
    expect(results.map(r => r.status)).toEqual(paths.map(() => 200));
    expect(await results[1].json()).toHaveProperty('shots');
    expect(await results[2].json()).toHaveProperty('balances');
  });

  it('applies the migrations and the sample data once', async () => {
    const [{ n }] = await database.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM schema_migrations`;
    expect(n).toBe(fs.readdirSync(path.join(root, 'db/migrations')).filter(f => f.endsWith('.sql')).length);
    const [{ w }] = await database.sql<{ w: number }[]>`SELECT count(*)::int AS w FROM workspaces`;
    expect(w).toBeGreaterThan(0);
  });

  it('listens on a private socket, not a network port', () => {
    if (process.platform === 'win32') expect(database.socket).toMatch(/^\\\\\.\\pipe\\noor-db-/);
    else expect(fs.statSync(path.dirname(database.socket)).mode & 0o777).toBe(0o700);
  });

  it('holds a project to its own rules: recordings only for recitation', async () => {
    const [line] = await database.sql<{ id: string }[]>`
      SELECT l.id FROM lines l JOIN scenes sc ON sc.id = l.scene_id JOIN current_scripts cs ON cs.id = sc.script_id
      JOIN projects p ON p.id = cs.project_id WHERE p.key = 'CAVE' AND l.kind = 'recitation' LIMIT 1`;
    const [ws] = await database.sql<{ workspace_id: string; id: string }[]>`SELECT id, workspace_id FROM projects WHERE key = 'CAVE'`;
    await expect(database.sql`
      INSERT INTO assets (workspace_id, project_id, kind, line_id, license)
      VALUES (${ws.workspace_id}, ${ws.id}, 'audio_recitation', ${line.id}, 'generated')`)
      .rejects.toThrow(/recordings_only/);
  });
});

describe('launch secret', () => {
  it('refuses requests without it', async () => {
    expect((await app.request('/api/me')).status).toBe(403);
    expect((await app.request('/')).status).toBe(403);
    expect((await app.request('/api/me', withCookie('wrong'))).status).toBe(403);
    expect((await app.request('/__launch?k=wrong')).status).toBe(403);
  });

  it('sets an http-only cookie from the launch link', async () => {
    const r = await app.request(`/__launch?k=${secret}`);
    expect(r.status).toBe(302);
    const cookie = r.headers.get('set-cookie') || '';
    expect(cookie).toContain(`${LAUNCH_COOKIE}=${secret}`);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
  });

  it('serves the API as the owner on this computer and ignores the dev header', async () => {
    const r = await app.request('/api/me', { headers: { cookie: `${LAUNCH_COOKIE}=${secret}`, 'x-noor-user': 'maryam@example.com' } });
    expect(r.status).toBe(200);
    const me = await r.json() as { user: { email: string }; workspaces: { role: string }[] };
    expect(me.user.email).toBe('abu@example.com');
    expect(me.workspaces.some(w => w.role === 'owner')).toBe(true);
  });
});

describe('static app', () => {
  it('serves files and the app shell for client routes', async () => {
    const js = await app.request('/assets/app.js', withCookie());
    expect(js.status).toBe(200);
    expect(js.headers.get('content-type')).toContain('javascript');
    const route = await app.request('/w/al-noor-studio/inbox', withCookie());
    expect(route.status).toBe(200);
    expect(await route.text()).toContain('<title>Noor</title>');
    expect((await app.request('/assets/missing.js', withCookie())).status).toBe(404);
  });

  it('never serves files outside the app folder', async () => {
    const r = await app.request('/%2e%2e/%2e%2e/package.json', withCookie());
    expect(await r.text()).not.toContain('"name"');
  });
});

describe('media files', () => {
  it('stores and reads a file under the library folder', async () => {
    const bucket = new FileBucket(path.join(tmp, 'media2'));
    await bucket.put('ws/a/b/audio_recitation/c.wav', new Uint8Array([1, 2, 3]));
    const got = await bucket.get('ws/a/b/audio_recitation/c.wav');
    expect(got?.size).toBe(3);
    expect(got?.httpMetadata?.contentType).toBe('audio/wav');
    expect(new Uint8Array(await new Response(got!.body).arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(await bucket.get('ws/a/missing.wav')).toBeNull();
  });

  it('refuses keys that leave the folder', async () => {
    const bucket = new FileBucket(path.join(tmp, 'media3'));
    for (const key of ['../x.wav', 'ws/../../x.wav', '/etc/passwd', 'ws//x.wav', 'ws\\x.wav']) {
      await expect(bucket.put(key, 'x')).rejects.toThrow(/valid media key/);
    }
  });
});
