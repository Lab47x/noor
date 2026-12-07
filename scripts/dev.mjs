// Development: the backend (rebuilt and restarted on change) on 127.0.0.1:8787 and Vite on 127.0.0.1:5173.
// Data lives in .noor-dev/ (database and media). `npm run dev:reset` starts again from the sample data.
// `npm run dev:fresh` starts again from an empty database, like a new install: the first-run screen shows and
// offers the samples. The choice sticks to .noor-dev/ until the next reset.
// AUTH_MODE=dev: requests act as the seed owner (or the person set up on first run), or as the user named in
// the x-noor-user header.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { context } from 'esbuild';
import { createServer } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const devDir = path.join(root, '.noor-dev');
const freshMark = path.join(devDir, 'fresh');
if (process.argv.includes('--reset') || process.argv.includes('--fresh')) fs.rmSync(devDir, { recursive: true, force: true });
const out = path.join(devDir, 'server');
fs.mkdirSync(out, { recursive: true });
if (process.argv.includes('--fresh')) fs.writeFileSync(freshMark, 'Started empty: no sample data at start.\n');
const fresh = fs.existsSync(freshMark);
const sampleSql = path.join(root, 'db/seed/dev_seed.sql');
const pglite = path.join(root, 'node_modules/@electric-sql/pglite/dist');
for (const f of ['pglite.wasm', 'pglite.data', 'initdb.wasm']) fs.copyFileSync(path.join(pglite, f), path.join(out, f));

let child = null;
const restart = () => new Promise(resolve => {
  const start = () => {
    child = spawn(process.execPath, ['--enable-source-maps', path.join(out, 'server.mjs')], {
      stdio: 'inherit',
      env: {
        ...process.env,
        AUTH_MODE: 'dev',
        DEV_USER_EMAIL: process.env.DEV_USER_EMAIL || (fresh ? '' : 'abu@example.com'),
        NOOR_PORT: '8787',
        NOOR_DATA_DIR: path.join(devDir, 'database'),
        NOOR_MEDIA_DIR: path.join(devDir, 'media'),
        NOOR_MIGRATIONS_DIR: path.join(root, 'db/migrations'),
        ...(fresh ? { NOOR_SAMPLE_FILE: sampleSql } : { NOOR_SEED_FILE: sampleSql }),
      },
    });
    resolve();
  };
  if (!child) return start();
  child.once('exit', start);
  child.kill('SIGTERM');
});

const ctx = await context({
  entryPoints: [path.join(root, 'src/server/main.ts')],
  outfile: path.join(out, 'server.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  logLevel: 'warning',
  banner: { js: "import { createRequire as __noorRequire } from 'node:module'; const require = __noorRequire(import.meta.url);" },
  plugins: [{ name: 'restart', setup(b) { b.onEnd(r => { if (!r.errors.length) void restart(); }); } }],
});
await ctx.watch();

const vite = await createServer({ root, configFile: path.join(root, 'vite.config.ts') });
await vite.listen();
vite.printUrls();

const stop = async () => { await ctx.dispose(); await vite.close(); child?.kill('SIGTERM'); };
process.on('SIGINT', () => void stop().then(() => process.exit(0)));
process.on('SIGTERM', () => void stop().then(() => process.exit(0)));
