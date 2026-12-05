// Entry point of the desktop backend. Electron starts it as a utility process (electron/main.ts);
// `npm run dev` runs it with plain Node. Configuration comes from environment variables:
//   NOOR_DATA_DIR        database folder (required)
//   NOOR_MEDIA_DIR       media library folder (required)
//   NOOR_MIGRATIONS_DIR  db/migrations (required)
//   NOOR_SEED_FILE       sample data loaded into an empty database (optional)
//   NOOR_STATIC_DIR      the built React app (optional; Vite serves it in development)
//   NOOR_LAUNCH_SECRET   required unless AUTH_MODE=dev
//   NOOR_PORT            0 (default) picks a free port
//   AUTH_MODE            "local" (default) or "dev"
import { serve } from '@hono/node-server';
import type { Env } from '../api/context';
import { openDatabase } from './database';
import { FileBucket } from './files';
import { createHttpApp } from './http';

type ParentPort = { postMessage(m: unknown): void; on(e: 'message', f: (m: { data: unknown }) => void): void };
const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort;

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

async function main() {
  const authMode = process.env.AUTH_MODE || 'local';
  const launchSecret = process.env.NOOR_LAUNCH_SECRET || undefined;
  if (authMode !== 'dev' && !launchSecret) throw new Error('NOOR_LAUNCH_SECRET is required unless AUTH_MODE=dev');

  const db = await openDatabase({
    dataDir: need('NOOR_DATA_DIR'),
    migrationsDir: need('NOOR_MIGRATIONS_DIR'),
    seedFile: process.env.NOOR_SEED_FILE || undefined,
  });
  const env: Env = {
    SQL: db.sql,
    MEDIA: new FileBucket(need('NOOR_MEDIA_DIR')),
    AUTH_MODE: authMode,
    DEV_USER_EMAIL: process.env.DEV_USER_EMAIL || undefined,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY || undefined,
  };
  const app = createHttpApp({ env, staticDir: process.env.NOOR_STATIC_DIR || undefined, launchSecret });

  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: Number(process.env.NOOR_PORT || 0) }, info => {
    if (parentPort) parentPort.postMessage({ type: 'ready', port: info.port });
    console.log(`Noor backend on http://127.0.0.1:${info.port}`);
  });

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    server.close();
    await db.close().catch(e => console.error('database close failed', e));
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  parentPort?.on('message', m => { if ((m.data as { type?: string })?.type === 'stop') void stop(); });
}

main().catch(e => {
  console.error(e);
  parentPort?.postMessage({ type: 'error', message: String(e?.message || e) });
  process.exit(1);
});
