// Desktop app smoke test: launches the Electron app with throwaway data folders, then checks the window, the launch
// secret, a microphone recording saved to the library folder, and a clean quit.
// Usage: npm run build, then node test/e2e/app.mjs (on Linux without a display: xvfb-run -a node test/e2e/app.mjs).
// To test a packaged app instead, set NOOR_APP_EXECUTABLE to its executable, e.g. release/win-unpacked/Noor.exe.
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
page.on('console', m => { if (m.type() === 'error' && !/favicon/.test(m.text())) problems.push(`console: ${m.text()}`); });
let origin = '';

await step('the window opens on the inbox with the sample workspaces', async () => {
  await page.waitForURL(/\/w\/al-noor-studio\/inbox$/, { timeout: 30000 });
  await page.locator('.nrow', { hasText: 'Recitation recordings for scene 6' }).waitFor();
  origin = new URL(page.url()).origin;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error(`unexpected origin ${origin}`);
  await page.screenshot({ path: `${OUT}/app-01-inbox.png` });
});

await step('the API refuses a request without the launch secret', async () => {
  const r = await fetch(`${origin}/api/me`);
  if (r.status !== 403) throw new Error(`expected 403, got ${r.status}`);
});

await step('a recitation recording from the microphone is saved to the library folder', async () => {
  await page.goto(origin + '/w/al-noor-studio/p/CAVE/script');
  await page.locator('.rc', { hasText: '18:25' }).locator('button', { hasText: 'Record' }).click();
  await page.locator('.modal .recbtn').click();
  await page.waitForTimeout(1500);
  await page.locator('.modal .recbtn').click();
  await page.locator('.modal audio').waitFor();
  await page.locator('.modal button', { hasText: 'Save recording' }).click();
  await page.locator('.toast', { hasText: /Recording saved for 18:25/ }).first().waitFor({ timeout: 8000 });
  const files = fs.readdirSync(library, { recursive: true }).map(String).filter(f => f.includes('audio_recitation'));
  if (!files.some(f => /\.(webm|ogg|wav|m4a|mp4)$/.test(f))) throw new Error(`no recording in ${library}: ${files.join(', ')}`);
  await page.screenshot({ path: `${OUT}/app-02-script.png` });
});

await step('links to other sites never open inside the window', async () => {
  await page.evaluate(() => { location.href = 'https://example.com/'; });
  await page.waitForTimeout(500);
  if (!page.url().startsWith(origin)) throw new Error(`window left Noor: ${page.url()}`);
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
