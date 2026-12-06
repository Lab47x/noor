// Electron main process: starts the backend (src/server/main.ts) as a utility process, then opens the window.
// The window talks only to that backend, on 127.0.0.1, with a secret made fresh at every launch.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, dialog, safeStorage, session, shell, systemPreferences, utilityProcess, type UtilityProcess } from 'electron';

const isMac = process.platform === 'darwin';
const BACKGROUND = '#12100e'; // --bg-chrome, so the window never flashes white

let backend: UtilityProcess | null = null;
let origin = '';
let secret = '';
let win: BrowserWindow | null = null;

// Tests point these at throwaway folders (test/e2e/app.mjs).
if (process.env.NOOR_USER_DATA) app.setPath('userData', process.env.NOOR_USER_DATA);
const libraryDir = () => process.env.NOOR_LIBRARY_DIR || path.join(app.getPath('documents'), 'Noor');

if (!app.requestSingleInstanceLock()) app.quit();

/** Where the backend, the built app and the SQL live. A packaged app keeps them unpacked next to app.asar. */
function appFiles(): string {
  const root = app.getAppPath();
  return app.isPackaged ? root.replace(/app\.asar$/, 'app.asar.unpacked') : root;
}

/**
 * The key that seals API keys and sign-in tokens (src/server/store.ts). It is kept encrypted by the
 * system keychain (safeStorage: Keychain on macOS, DPAPI on Windows) and handed to the backend over
 * its private message port, never through the environment, so programs the backend starts never see it.
 */
function secretKey(): string {
  const file = path.join(app.getPath('userData'), 'secret-key.bin');
  if (fs.existsSync(file)) {
    const raw = fs.readFileSync(file);
    const plain = raw.subarray(0, 6).toString() === 'plain:';
    try {
      return plain ? raw.subarray(6).toString() : safeStorage.decryptString(raw);
    } catch (e) {
      // Keep the file: the keychain may answer next time. Saved sign-ins read as signed out until then.
      console.error('Could not unlock the saved key from the system keychain:', (e as Error).message);
      return crypto.randomBytes(32).toString('base64');
    }
  }
  const key = crypto.randomBytes(32).toString('base64');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Linux without a keyring has no keychain; the key then sits in an owner-only file.
  const sealed = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(key) : Buffer.from(`plain:${key}`);
  fs.writeFileSync(file, sealed, { mode: 0o600 });
  return key;
}

function startBackend(): Promise<number> {
  const files = appFiles();
  const library = libraryDir();
  const child = utilityProcess.fork(path.join(files, 'dist-server', 'server.mjs'), [], {
    serviceName: 'Noor backend',
    stdio: 'pipe',
    env: {
      ...process.env,
      AUTH_MODE: 'local',
      NOOR_LAUNCH_SECRET: secret,
      NOOR_DATA_DIR: path.join(app.getPath('userData'), 'database'),
      NOOR_MEDIA_DIR: path.join(library, 'media'),
      NOOR_MIGRATIONS_DIR: path.join(files, 'db', 'migrations'),
      // First build: an empty database starts with the sample workspaces. Creating your own comes later.
      NOOR_SEED_FILE: path.join(files, 'db', 'seed', 'dev_seed.sql'),
      NOOR_STATIC_DIR: path.join(files, 'dist'),
    },
  });
  backend = child;
  child.stdout?.on('data', d => process.stdout.write(`[backend] ${d}`));
  child.stderr?.on('data', d => process.stderr.write(`[backend] ${d}`));
  return new Promise((resolve, reject) => {
    child.on('message', (m: { type?: string; port?: number; message?: string }) => {
      if (m?.type === 'need-secret-key') child.postMessage({ type: 'secret-key', key: secretKey() });
      if (m?.type === 'ready' && m.port) resolve(m.port);
      if (m?.type === 'error') reject(new Error(m.message));
    });
    child.once('exit', code => {
      if (backend === child) backend = null;
      reject(new Error(`The backend stopped (exit code ${code}).`));
    });
  });
}

function stopBackend(): Promise<void> {
  const child = backend;
  if (!child) return Promise.resolve();
  backend = null;
  return new Promise(resolve => {
    const timer = setTimeout(() => { child.kill(); resolve(); }, 4000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    child.postMessage({ type: 'stop' });
  });
}

const fromApp = (url: string | undefined) => !!url && (url === origin || url.startsWith(origin + '/'));

function installGuards() {
  const s = session.defaultSession;
  // The microphone is for recording narration and recitation. Nothing else is granted, and only to Noor's own pages.
  s.setPermissionRequestHandler(async (_wc, permission, callback, details) => {
    const audioOnly = permission === 'media' && ((details as { mediaTypes?: string[] }).mediaTypes ?? []).every(t => t === 'audio');
    if (!fromApp(details.requestingUrl) || !(audioOnly || permission === 'clipboard-sanitized-write')) return callback(false);
    // Tests use Chromium's fake microphone, which needs no macOS permission.
    const fakeMic = app.commandLine.hasSwitch('use-fake-device-for-media-stream');
    if (audioOnly && isMac && !fakeMic && systemPreferences.getMediaAccessStatus('microphone') !== 'granted') {
      return callback(await systemPreferences.askForMediaAccess('microphone'));
    }
    callback(true);
  });
  s.setPermissionCheckHandler((_wc, permission, requestingOrigin) =>
    fromApp(requestingOrigin) && (permission === 'media' || permission === 'clipboard-sanitized-write'));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    title: 'Noor',
    show: false,
    backgroundColor: BACKGROUND,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.once('ready-to-show', () => win?.show());
  // Links to other sites open in the person's browser; the window never leaves Noor.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url) && !fromApp(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (fromApp(url)) return;
    e.preventDefault();
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
  });
  win.on('closed', () => { win = null; });
  void win.loadURL(`${origin}/__launch?k=${encodeURIComponent(secret)}`);
}

app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

app.whenReady().then(async () => {
  secret = crypto.randomBytes(32).toString('base64url');
  try {
    const port = await startBackend();
    origin = `http://127.0.0.1:${port}`;
  } catch (e) {
    dialog.showErrorBox('Noor could not start', (e as Error).message);
    app.quit();
    return;
  }
  installGuards();
  createWindow();
  app.on('activate', () => { if (!win) createWindow(); });
});

app.on('window-all-closed', () => { if (!isMac) app.quit(); });

let quitting = false;
app.on('will-quit', e => {
  if (quitting || !backend) return;
  e.preventDefault();
  quitting = true;
  void stopBackend().then(() => app.quit());
});
