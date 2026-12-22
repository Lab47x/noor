// Electron main process: starts the backend (src/server/main.ts) as a utility process, then opens the window.
// The window talks only to that backend, on 127.0.0.1, with a secret made fresh at every launch.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, safeStorage, session, shell, systemPreferences, utilityProcess, type MenuItemConstructorOptions, type UtilityProcess } from 'electron';

const isMac = process.platform === 'darwin';
// --bg-chrome of each theme (src/client/styles/tokens.css), so the window never flashes another colour.
const BACKGROUND = { dark: '#12100e', light: '#f4f2ef' } as const;
type Theme = keyof typeof BACKGROUND;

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

function bundledFfmpeg(): string | null {
  if (!app.isPackaged) return null;
  const file = path.join(process.resourcesPath, 'ffmpeg', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  return fs.existsSync(file) ? file : null;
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
      // A new install starts empty: the first-run screen makes the person's workspace and can add these samples.
      NOOR_SAMPLE_FILE: path.join(files, 'db', 'seed', 'dev_seed.sql'),
      NOOR_STATIC_DIR: path.join(files, 'dist'),
      // The FFmpeg the app ships (an LGPL build, see scripts/ffmpeg/); without one, the ffmpeg on the PATH.
      ...(bundledFfmpeg() ? { NOOR_FFMPEG: bundledFfmpeg()! } : {}),
      ...(app.isPackaged ? { NOOR_GUIDE: path.join(process.resourcesPath, 'guide', process.platform === 'win32' ? 'noor-guide.exe' : 'noor-guide') } : {}),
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

/**
 * The theme the app shows (the page reports it through the preload). The system title bar, window controls and
 * menus follow it, as does the colour the window opens with next time, so a dark Noor never sits under a light
 * title bar, or the other way round.
 */
const themeFile = () => path.join(app.getPath('userData'), 'theme.json');
function savedTheme(): Theme {
  try { return JSON.parse(fs.readFileSync(themeFile(), 'utf8')).theme === 'light' ? 'light' : 'dark'; } catch { return 'dark'; }
}
function applyTheme(theme: Theme, save: boolean) {
  nativeTheme.themeSource = theme;
  win?.setBackgroundColor(BACKGROUND[theme]);
  if (save && theme !== savedTheme()) {
    try { fs.writeFileSync(themeFile(), JSON.stringify({ theme })); } catch { /* the next launch opens dark */ }
  }
}

/** Sends an app menu command to the page (src/client/App.tsx handles it). */
const command = (name: string) => () => win?.webContents.send('noor:command', name);

/**
 * The menu bar. On macOS it is the app's menu with the usual Edit and Window menus (so copy, paste and
 * Command-Q work) plus Noor's own commands. On Windows the window has no menu bar: everything is in the app and
 * its keyboard shortcuts, as in other modern Windows apps.
 */
function installMenu() {
  if (!isMac) { Menu.setApplicationMenu(null); return; }
  const template: MenuItemConstructorOptions[] = [
    { label: app.name, submenu: [
      { role: 'about' }, { type: 'separator' },
      { label: 'Settings…', accelerator: 'Cmd+,', click: command('settings') }, { type: 'separator' },
      { role: 'services' }, { type: 'separator' },
      { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' },
      { role: 'quit' },
    ] },
    { label: 'File', submenu: [{ label: 'New Thread', click: command('new-thread') }, { type: 'separator' }, { role: 'close' }] },
    { role: 'editMenu' },
    { label: 'View', submenu: [
      { label: 'Command Menu', accelerator: 'Cmd+K', click: command('command-menu') },
      { label: 'Toggle Sidebar', accelerator: 'Cmd+\\', click: command('toggle-sidebar') },
      { type: 'separator' },
      { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' },
      { role: 'togglefullscreen' },
    ] },
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'Keyboard Shortcuts', accelerator: 'Cmd+/', click: command('shortcuts') }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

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
  // Saving a render (or any file) asks where to put it, starting in Documents/Noor/Renders.
  s.on('will-download', (_e, item) => {
    const dir = path.join(libraryDir(), 'Renders');
    try { fs.mkdirSync(dir, { recursive: true }); } catch { /* the dialog still opens */ }
    item.setSaveDialogOptions({ defaultPath: path.join(dir, item.getFilename()) });
  });
}

function createWindow() {
  const theme = savedTheme();
  const hiddenTest = !app.isPackaged && !!process.env.NOOR_USER_DATA && process.env.NOOR_TEST_HIDDEN === '1';
  nativeTheme.themeSource = theme;
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    title: 'Noor',
    show: false,
    backgroundColor: BACKGROUND[theme],
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: path.join(__dirname, 'preload.cjs') },
  });
  if (hiddenTest) win.webContents.setBackgroundThrottling(false);
  else win.once('ready-to-show', () => win?.show());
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
  installMenu();
  ipcMain.on('noor:theme', (e, theme: unknown) => {
    if (!fromApp(e.senderFrame?.url)) return;
    applyTheme(theme === 'light' ? 'light' : 'dark', true);
  });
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
