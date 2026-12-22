// Desktop app smoke test: launches the Electron app with throwaway data folders, then checks the window, the launch
// secret, a microphone recording saved to the library folder, Settings, Accounts, and a clean quit.
// Usage: npm run build, then node test/e2e/app.mjs (on Linux without a display: xvfb-run -a node test/e2e/app.mjs).
// To test a packaged app instead, set NOOR_APP_EXECUTABLE to its executable, e.g. release/win-unpacked/Noor.exe.
import { execFileSync } from 'node:child_process';
import { sayToProject, reviewFromChat, timeInChat } from './conversation.mjs';
import { reviewStages } from './handovers.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';

const OUT = 'test-output';
fs.mkdirSync(OUT, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'noor-app-'));
const library = path.join(tmp, 'library');
const executablePath = process.env.NOOR_APP_EXECUTABLE || undefined;
const args = [...(executablePath ? [] : ['.']), '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'];
if (process.platform === 'linux' && process.getuid?.() === 0) args.push('--no-sandbox');

const problems = [];
const app = await electron.launch({ executablePath, args, env: { ...process.env, NOOR_USER_DATA: path.join(tmp, 'user-data'), NOOR_LIBRARY_DIR: library } });
let n = 0;
const step = async (name, fn) => {
  n++;
  try { await fn(); console.log(`ok ${n} ${name}`); }
  catch (e) { problems.push(`step ${n} ${name}: ${e.message.split('\n')[0]}`); console.log(`FAIL ${n} ${name}: ${e.message.split('\n')[0]}`); }
};

const page = await app.firstWindow();
page.on('pageerror', e => problems.push(`pageerror: ${e.message}`));
// A 422 is the app refusing input on purpose (step 4); anything else logged as an error is a problem.
page.on('console', m => { if (m.type() === 'error' && !/favicon|status of 422|status of 404/.test(m.text())) problems.push(`console: ${m.text()}`); });
// The sample projects' media is metadata only, so their files answer 404; any other 404 is a problem.
page.on('response', r => { if (r.status() === 404 && !/\/api\/assets\/[0-9a-f-]+\/file$/.test(new URL(r.url()).pathname)) problems.push(`HTTP 404 ${r.url()}`); });
let origin = '';

await step('a new install opens on the welcome screen and sets up a workspace with the samples', async () => {
  await page.locator('.welcome').waitFor({ timeout: 30000 });
  origin = new URL(page.url()).origin;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error(`unexpected origin ${origin}`);
  await page.screenshot({ path: `${OUT}/app-00-welcome.png` });
  await page.fill('#wl-name', 'Sam');
  await page.fill('#wl-ws', 'Coffee House');
  await page.check('.welcome-check input');
  await page.click('.welcome .btn.pri');
  await page.waitForURL(/\/w\/coffee-house\/projects$/, { timeout: 30000 });
  await page.locator('.ws-btn', { hasText: 'Coffee House' }).waitFor();
});

await step('the sample workspaces open on the inbox', async () => {
  await page.goto(origin + '/w/al-noor-studio/inbox');
  await page.locator('.nrow', { hasText: 'Recitation recordings for scene 6' }).waitFor();
  await page.screenshot({ path: `${OUT}/app-01-inbox.png` });
});

// Photographs of the whole screen, so the window's own title bar and controls show too (macOS and Windows only).
// They go to test-output/ (CI keeps them as the "window-chrome" artifact). A capture that fails is only logged.
const PS_CAPTURE = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
[System.Drawing.Graphics]::FromImage($bmp).CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
$bmp.Save($args[0], [System.Drawing.Imaging.ImageFormat]::Png)`;
async function captureScreen(name) {
  if (process.env.NOOR_SKIP_DESKTOP_CAPTURE) return;
  const file = path.resolve(OUT, `chrome-${process.platform}-${name}.png`);
  await page.waitForTimeout(700);
  try {
    if (process.platform === 'darwin') execFileSync('screencapture', ['-x', '-o', file]);
    else if (process.platform === 'win32') execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `& { ${PS_CAPTURE} }`, file]);
  } catch (e) { console.log(`(screen capture ${name} failed: ${e.message.split('\n')[0]})`); }
}

await step('window chrome: dark and light themes, sidebar shown and hidden', async () => {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return;
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    w.setBounds({ x: 40, y: 60, width: 1280, height: 800 });
    if (!process.env.NOOR_TEST_HIDDEN) { w.show(); w.focus(); }
  });
  const set = async (theme, hidden) => {
    await page.evaluate(([t, h]) => { localStorage.setItem('noor-theme', t); localStorage.setItem('noor-nosb', h ? '1' : '0'); }, [theme, hidden]);
    await page.goto(origin + '/w/al-noor-studio/p/CAVE');
    await page.locator('.pj-head').waitFor();
  };
  for (const theme of ['dark', 'light']) for (const hidden of [false, true]) {
    await set(theme, hidden);
    await captureScreen(`${theme}${hidden ? '-sidebar-hidden' : ''}`);
  }
  await set('dark', false);
});

await step('the title bar follows the app theme, and the menu bar fits the system', async () => {
  const source = () => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource);
  const until = async want => { for (let i = 0; i < 40 && await source() !== want; i++) await page.waitForTimeout(100); if (await source() !== want) throw new Error(`title bar theme is ${await source()}, expected ${want}`); };
  await page.goto(origin + '/w/al-noor-studio/inbox');
  await until('dark');
  await page.locator('.sb [data-tip="Switch to light theme"]').click();
  await until('light');
  const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'user-data', 'theme.json'), 'utf8'));
  if (saved.theme !== 'light') throw new Error(`theme.json says ${saved.theme}`);
  await page.locator('.sb [data-tip="Switch to dark theme"]').click();
  await until('dark');
  const menu = await app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.items.map(i => i.label) ?? null);
  if (process.platform === 'darwin' ? !menu?.includes('View') : menu !== null) throw new Error(`unexpected menu: ${JSON.stringify(menu)}`);
});

await step('the API refuses a request without the launch secret', async () => {
  const r = await fetch(`${origin}/api/me`);
  if (r.status !== 403) throw new Error(`expected 403, got ${r.status}`);
});

const studioShot = name => page.screenshot({ path: `${OUT}/app-${name}.png`, animations: 'disabled' });
await step('a creator can review, revise, inspect and pin without opening a specialist view', async () => {
  await page.goto(origin + '/w/al-noor-studio/p/CAVE');
  await page.locator('.pj-head').waitFor();
  if (!await page.locator('#chat-in').isVisible()) await page.locator('.hdr button').filter({ hasText: /^Noor$/ }).click();
  await page.locator('.chat .msg').first().waitFor();
  await sayToProject(page, 'Draft narration for scene 2');
  await reviewFromChat(page, studioShot);
});

await step('review a frame edit in the desktop film player', async () => {
  await page.goto(origin + '/w/al-noor-studio/p/CAVE/storyboard');
  await timeInChat(page, studioShot);
});

await step('a recitation recording from the microphone is saved to the library folder', async () => {
  await page.goto(origin + '/w/al-noor-studio/p/CAVE/script');
  await page.locator('.rc', { hasText: '18:25' }).locator('button', { hasText: 'Record' }).click();
  await page.locator('.modal .recbtn').click();
  await page.waitForTimeout(1500);
  await page.locator('.modal .recbtn').click();
  await page.locator('.modal .aplayer').waitFor();
  await page.locator('.modal button', { hasText: 'Save recording' }).click();
  await page.locator('.toast', { hasText: /Recording saved for 18:25/ }).first().waitFor({ timeout: 8000 });
  const files = fs.readdirSync(library, { recursive: true }).map(String).filter(f => f.includes('audio_recitation'));
  if (!files.some(f => /\.(webm|ogg|wav|m4a|mp4)$/.test(f))) throw new Error(`no recording in ${library}: ${files.join(', ')}`);
  await page.screenshot({ path: `${OUT}/app-02-script.png` });
});

if (executablePath || process.env.NOOR_TEST_GUIDE) await step('the native guide previews a frame and encodes a silent rehearsal', async () => {
  await page.goto(origin + '/w/al-noor-studio/p/CAVE/storyboard');
  await page.getByRole('button', { name: 'Motion guide' }).click();
  const dialog = page.getByRole('dialog', { name: 'Motion guide' });
  await dialog.locator('img').waitFor({ timeout: 10000 });
  await dialog.getByRole('button', { name: 'Play guide' }).click();
  await dialog.getByRole('link', { name: 'Save MP4' }).waitFor({ timeout: 45000 });
  await page.waitForFunction(() => document.querySelector('.guide-screen video')?.currentTime > 0, null, { timeout: 10000 });
  await dialog.getByRole('button', { name: 'Inspect frame' }).click();
  await dialog.getByRole('slider', { name: /Frame/ }).first().waitFor();
  await page.keyboard.press('Escape');
});

await step('Play scene mixes the ambience bed made on this computer', async () => {
  await page.goto(origin + '/w/al-noor-studio/p/CAVE/storyboard');
  await page.locator('.sb-scene').first().getByRole('button', { name: 'Play scene' }).click();
  const m = page.locator('.modal');
  await m.locator('[data-sound="ambience"]').getByRole('button', { name: /^Make( again)?$/ }).click();
  await page.locator('.toast', { hasText: /Ambience bed made/ }).first().waitFor({ timeout: 8000 });
  await m.getByRole('button', { name: 'Play', exact: true }).click();
  await m.getByRole('button', { name: 'Pause', exact: true }).waitFor();
  await page.waitForTimeout(1500);
  const time = await m.getByTestId('scene-time').textContent();
  if (/^0:00\.0 /.test(time || '')) throw new Error(`the playhead did not move: ${time}`);
  const files = fs.readdirSync(library, { recursive: true }).map(String).filter(f => f.includes('audio_sfx'));
  if (!files.length) throw new Error(`no ambience bed in ${library}`);
  await page.screenshot({ path: `${OUT}/app-02b-play-scene.png` });
  await page.keyboard.press('Escape');
});

await step('render a story to MP4, WAV and subtitles with the FFmpeg the app ships', async () => {
  await page.goto(origin + '/w/al-noor-studio/projects');
  await page.getByRole('button', { name: 'New project' }).click();
  await page.fill('#np-name', 'Render check');
  await page.fill('#np-key', 'RCHK');
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.waitForURL(/\/p\/RCHK$/);
  await page.locator('.hdr .tabs .tab', { hasText: 'Script' }).click();
  await page.locator('.script-import textarea').fill(['## Morning', 'AMBIENCE: A quiet café.', '', 'The café opens at seven.', '', '[SFX: A cup on a saucer]', 'The first customer smiles.'].join('\n'));
  await page.getByRole('button', { name: /Break into scenes/ }).click();
  await page.locator('.toast', { hasText: /Script version 1/ }).first().waitFor({ timeout: 15000 });
  await page.locator('.hdr .tabs .tab', { hasText: 'Overview' }).click();
  await page.locator('.hdr').getByRole('button', { name: 'Render', exact: true }).click();
  const row = page.locator('.render-row').first();
  await row.locator('a', { hasText: 'Save MP4' }).or(row.locator('.render-err')).first().waitFor({ timeout: 180000 });
  const meta = (await row.locator('.render-meta').textContent()) || '';
  console.log(`   render: ${meta}`);
  if (await row.locator('.render-err').count()) throw new Error(`render failed: ${await row.locator('.render-err').textContent()}`);
  // The packaged app must use the system's own H.264 encoder.
  if (executablePath && process.platform === 'darwin' && !/VideoToolbox/.test(meta)) throw new Error(`not encoded with VideoToolbox: ${meta}`);
  if (executablePath && process.platform === 'win32' && !/Media Foundation/.test(meta)) throw new Error(`not encoded with Media Foundation: ${meta}`);
  const files = fs.readdirSync(library, { recursive: true }).map(String);
  if (!files.some(f => /render[\\/][^\\/]+\.mp4$/.test(f))) throw new Error(`no MP4 in ${library}`);
  await page.screenshot({ path: `${OUT}/app-02c-render.png` });
});

await step('approve two film stages and replay a superseded review from chat', () => reviewStages(page, origin, studioShot));

await step('Settings, Accounts lists the four connections and seals keys with the keychain key', async () => {
  await page.goto(origin + '/w/al-noor-studio/settings');
  for (const id of ['claude_code', 'anthropic_key', 'chatgpt', 'openai_key']) await page.locator(`[data-connection="${id}"]`).waitFor();
  await page.locator('.acct-inuse', { hasText: /No model connected|use/ }).waitFor();
  await page.locator('[data-connection="chatgpt"] button', { hasText: 'Continue with ChatGPT' }).waitFor();
  // The backend asked the main process for the key, which keeps it sealed by the system keychain.
  const keyFile = path.join(tmp, 'user-data', 'secret-key.bin');
  if (!fs.existsSync(keyFile)) throw new Error('no secret-key.bin in the user data folder');
  if (process.platform !== 'linux' && fs.readFileSync(keyFile).subarray(0, 6).toString() === 'plain:') throw new Error('the key was not sealed by the keychain');
  // A key that does not look right is refused before anything leaves the computer.
  await page.locator('#key-openai_key').fill('pk-not-an-openai-key');
  await page.locator('[data-connection="openai_key"] button', { hasText: 'Save key' }).click();
  await page.locator('.toast', { hasText: /start with sk-/ }).first().waitFor({ timeout: 8000 });
  await page.screenshot({ path: `${OUT}/app-03-accounts.png` });
});

await step('Settings, Media providers shows the three provider keys and this workspace\'s models', async () => {
  await page.goto(origin + '/w/al-noor-studio/settings/media');
  for (const id of ['gemini_key', 'elevenlabs_key', 'openai_key']) await page.locator(`[data-connection="${id}"]`).waitFor();
  for (const cap of ['image', 'speech', 'sfx', 'voice']) await page.locator(`[data-capability="${cap}"]`).waitFor();
  await page.selectOption('#media-speech', 'stub');
  await page.locator('[data-capability="speech"] .media-now', { hasText: 'This workspace uses placeholders' }).waitFor();
  await page.selectOption('#media-speech', 'auto');
  await page.screenshot({ path: `${OUT}/app-04-media-providers.png` });
});

await step('links to other sites never open inside the window', async () => {
  // Capture the OS handoff in the test process. Don't open a real external browser.
  await app.evaluate(({ shell }) => {
    shell.openExternal = async url => { globalThis.noorTestExternal = url; };
  });
  await page.evaluate(() => { location.href = 'https://example.com/'; });
  await page.waitForTimeout(500);
  if (!page.url().startsWith(origin)) throw new Error(`window left Noor: ${page.url()}`);
  if (await app.evaluate(() => globalThis.noorTestExternal) !== 'https://example.com/') throw new Error('external URL was not handed to the OS');
});

await step('quitting stops the backend', async () => {
  await app.close();
  await new Promise(r => setTimeout(r, 1000));
  const still = await fetch(`${origin}/api/health`).then(() => true, () => false);
  if (still) throw new Error('backend still answering after quit');
});

fs.rmSync(tmp, { recursive: true, force: true });
if (problems.length) {
  console.log('\nProblems:\n' + problems.map(p => '- ' + p).join('\n'));
  process.exit(1);
}
console.log(`\nAll ${n} steps passed.`);
