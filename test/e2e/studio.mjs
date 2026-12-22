// Run both suites against a local build without resetting the developer's workspace.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

const env = { ...process.env, NOOR_SKIP_DESKTOP_CAPTURE: '1', NOOR_TEST_GUIDE: '1', NOOR_TEST_HIDDEN: '1' };
if (process.platform === 'win32') {
  const chrome = path.join(env.ProgramFiles || 'C:\\Program Files', 'Google/Chrome/Application/chrome.exe');
  if (existsSync(chrome)) env.CHROME_PATH ||= chrome;
  const tools = ['ffmpeg', 'ffprobe'].map(name => path.resolve('vendor/tools/node_modules/@' + name + '-installer/win32-x64'));
  env.PATH = [...tools.filter(existsSync), env.PATH].join(path.delimiter);
}

async function suite(file, ...args) {
  const child = spawn(process.execPath, ['test/e2e/' + file + '.mjs', ...args], { stdio: 'inherit', windowsHide: true, env });
  const [code] = await once(child, 'exit');
  if (code !== 0) process.exitCode = 1;
}

async function desktop() {
  // Exercise only the local development build. Keep even Electron's startup files
  // and subprocess scratch space separate from the developer's profile.
  mkdirSync('test-output', { recursive: true });
  const profile = mkdtempSync(path.resolve('test-output', 'studio-'));
  try {
    delete env.NOOR_APP_EXECUTABLE;
    env.TMPDIR = env.TEMP = env.TMP = profile;
    if (process.platform === 'win32') env.APPDATA = env.LOCALAPPDATA = profile;
    await suite('app');
  } finally {
    rmSync(profile, { recursive: true, force: true, maxRetries: 4 });
  }
}

async function browser() {
  const base = mkdtempSync(path.join(tmpdir(), 'noor-browser-'));
  const server = spawn(process.execPath, ['dist-server/server.mjs'], {
    env: {
      ...env, NOOR_DATA_DIR: path.join(base, 'db'), NOOR_MEDIA_DIR: path.join(base, 'media'), NOOR_STATE_DIR: base,
      NOOR_MIGRATIONS_DIR: path.resolve('db/migrations'), NOOR_SEED_FILE: path.resolve('db/seed/dev_seed.sql'),
      NOOR_STATIC_DIR: path.resolve('dist'), AUTH_MODE: 'dev', DEV_USER_EMAIL: 'abu@example.com', NOOR_PORT: '0',
      NOOR_LAUNCH_SECRET: '',
    },
    stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true,
  });
  const stopped = once(server, 'close');
  const log = createInterface({ input: server.stdout });
  const timeout = setTimeout(() => server.kill(), 60000);
  try {
    for await (const line of log) {
      const url = line.match(/^Noor backend on (http:\/\/127\.0\.0\.1:\d+)$/)?.[1];
      if (url) {
        clearTimeout(timeout);
        return await suite('smoke', url);
      }
    }
    throw new Error('Local test server failed to start. Run npm run build first.');
  } finally {
    clearTimeout(timeout);
    log.close();
    server.kill();
    await stopped;
    rmSync(base, { recursive: true, force: true, maxRetries: 4 });
  }
}

const [mode, ...extra] = process.argv.slice(2);
if (extra.length || (mode && !['--desktop-only', '--browser-only'].includes(mode))) throw new Error('Expected --desktop-only or --browser-only');
try { if (mode !== '--desktop-only') await browser(); }
finally { if (mode !== '--browser-only') await desktop(); }
