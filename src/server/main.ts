// Entry point of the desktop backend. Electron starts it as a utility process (electron/main.ts);
// `npm run dev` runs it with plain Node. Configuration comes from environment variables:
//   NOOR_DATA_DIR        database folder (required)
//   NOOR_MEDIA_DIR       media library folder (required)
//   NOOR_MIGRATIONS_DIR  db/migrations (required)
//   NOOR_SEED_FILE       sample data loaded into an empty database at start (optional; development)
//   NOOR_SAMPLE_FILE     sample data a person can add on first run (optional; the desktop app)
//   NOOR_STATIC_DIR      the built React app (optional; Vite serves it in development)
//   NOOR_LAUNCH_SECRET   required unless AUTH_MODE=dev
//   NOOR_PORT            0 (default) picks a free port
//   AUTH_MODE            "local" (default) or "dev"
//   NOOR_STATE_DIR       accounts.json, media.json and secrets.json (default: the folder above NOOR_DATA_DIR)
// The key that seals API keys and sign-in tokens comes from the Electron main process (system keychain)
// as the first message on parentPort. Without Electron (npm run dev) a development key file is used.
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { serve } from '@hono/node-server';
import type { Env } from '../api/context';
import { markStoppedRenders } from '../api/render';
import { LocalAccounts } from './accounts';
import { LocalConnectors } from './connectors';
import { NativeGuide } from './guide';
import { openDatabase } from './database';
import { FileBucket } from './files';
import { createHttpApp } from './http';
import { LocalMediaKeys } from './media';
import { FfmpegRenderer } from './render';
import { FileSecretStore, writeFileAtomic } from './store';

type ParentPort = { postMessage(m: unknown): void; on(e: 'message', f: (m: { data: unknown }) => void): void };
const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort;

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

/** The secret store key: asked from the main process when there is one, else a development key file. */
function secretKey(stateDir: string): Promise<Buffer> {
  if (parentPort) {
    return new Promise(resolve => {
      parentPort.on('message', m => {
        const d = m.data as { type?: string; key?: string };
        if (d?.type === 'secret-key' && d.key) resolve(Buffer.from(d.key, 'base64'));
      });
      parentPort.postMessage({ type: 'need-secret-key' });
    });
  }
  const file = path.join(stateDir, 'dev-secret.key');
  return fs.readFile(file).then(b => Buffer.from(b.toString('utf8').trim(), 'base64'), async () => {
    const key = randomBytes(32);
    await writeFileAtomic(file, key.toString('base64'));
    return key;
  });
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
  const stateDir = process.env.NOOR_STATE_DIR || path.dirname(path.resolve(need('NOOR_DATA_DIR')));
  const secrets = new FileSecretStore(path.join(stateDir, 'secrets.json'), secretKey(stateDir));
  const accounts = new LocalAccounts({ stateDir, secrets });
  const media = new FileBucket(need('NOOR_MEDIA_DIR'));
  // A render cannot outlive the backend: one left running when the app closed is marked as stopped.
  await markStoppedRenders(db.sql);
  const env: Env = {
    SQL: db.sql,
    ACCOUNTS: accounts,
    CONNECTORS: new LocalConnectors(),
    GUIDE: new NativeGuide(),
    MEDIA_KEYS: new LocalMediaKeys({ stateDir, secrets, openai: () => accounts.apiKey('openai_key'), openaiReady: accounts.whenReady() }),
    MEDIA: media,
    MEDIA_PATH: key => media.existing(key),
    RENDERER: new FfmpegRenderer({ ffmpeg: process.env.NOOR_FFMPEG || undefined }),
    AUTH_MODE: authMode,
    DEV_USER_EMAIL: process.env.DEV_USER_EMAIL || undefined,
    loadSample: process.env.NOOR_SAMPLE_FILE ? () => db.runFile(process.env.NOOR_SAMPLE_FILE!) : undefined,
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
    env.GUIDE?.close();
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
