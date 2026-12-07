// Photographs the real app for the docs. Start a fresh dev app first, from the repository root:
//   npm run dev:reset            (in one shell; the app is then on http://127.0.0.1:5173)
//   node docs/scripts/screenshots.mjs [baseUrl] [name ...]
// Pictures go to docs/public/img/<name>.webp at twice their CSS size, and their sizes to img/manifest.json.
// The sample data's owner is shown as "Sam" so the docs show no real person's name.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, '..', 'public', 'img');
const args = process.argv.slice(2);
const BASE = args[0]?.startsWith('http') ? args.shift() : 'http://127.0.0.1:5173';
const only = new Set(args);
const AN = '/w/al-noor-studio', TT = '/w/tidewater';

/** Each shot: a page, what to wait for, an optional action, and an optional element to crop to. */
const SHOTS = [
  { name: 'inbox', url: `${AN}/inbox`, wait: '.nrow', act: async p => { await p.locator('.nrow', { hasText: 'Source check for narration v3' }).click(); await p.locator('.nr-ask').first().waitFor(); } },
  { name: 'running', main: true, url: `${AN}/running`, wait: '.row, .nrow, table, .board' },
  { name: 'projects', main: true, url: `${AN}/projects`, wait: 'table.tbl' },
  { name: 'new-project', url: `${AN}/projects`, wait: 'table.tbl', act: async p => { await p.getByRole('button', { name: 'New project' }).click(); await p.locator('#np-name').fill('The Lantern Market'); await p.locator('#np-desc').fill('A night market where every lantern tells a story.'); }, crop: '[role=dialog]' },
  { name: 'project-overview', url: `${AN}/p/CAVE`, wait: '.chat .msg' },
  { name: 'coordinator-chat', url: `${AN}/p/CAVE`, wait: '.chat .msg', crop: '.chat' },
  { name: 'project-threads', main: true, url: `${AN}/p/CAVE/threads`, wait: '.subbar', before: p => p.evaluate(() => localStorage.setItem('noor-view-pthreads', 'board')) },
  { name: 'thread-review', main: true, url: `${TT}/t/LHK-3`, wait: '.nr-ask' },
  { name: 'decision-card', url: `${TT}/t/LHK-3`, wait: '.nr-ask', crop: '.nr-ask', pad: 12 },
  { name: 'thread-waiting', main: true, url: `${AN}/t/CAVE-9`, wait: '.recneed' },
  { name: 'thread-failed', main: true, url: `${AN}/t/CAVE-11`, wait: '.nr-ask' },
  { name: 'new-thread', url: `${AN}/p/CAVE`, wait: '.chat .msg', act: async p => { await p.keyboard.press('c'); await p.locator('#nt-title').fill('Keyframes for scene 4'); await p.locator('#nt-brief').fill('Two candidates per shot. Read style.md and the cast sheets first.'); }, crop: '[role=dialog]' },
  { name: 'script-recitation', main: true, url: `${AN}/p/CAVE/script`, wait: '.script .rc' },
  { name: 'script-dialogue', main: true, url: `${TT}/p/LHK/script`, wait: '.script .ln' },
  { name: 'record-recitation', url: `${AN}/p/CAVE/script`, wait: '.rc.miss', act: async p => { await p.locator('.rc.miss button', { hasText: 'Record' }).first().click(); await p.locator('.recbox').waitFor(); }, crop: '[role=dialog]' },
  { name: 'storyboard', main: true, url: `${AN}/p/CAVE/storyboard`, wait: '.shot img', act: async p => { await p.locator('.sb-scene', { hasText: 'Scene 3' }).scrollIntoViewIfNeeded(); } },
  { name: 'shot-candidates', url: `${AN}/p/CAVE/storyboard`, wait: '.shot img', act: async p => { await p.locator('.shot', { hasText: '3.2' }).first().click(); await p.locator('[role=dialog] img').first().waitFor(); }, crop: '[role=dialog]' },
  { name: 'memory', main: true, url: `${AN}/p/CAVE/memory`, wait: '.mem-r article' },
  { name: 'project-rules', main: true, url: `${AN}/p/CAVE/rules`, wait: '.setbox' },
  { name: 'workspace-rules', main: true, url: `${AN}/rules`, wait: '.preset' },
  { name: 'characters', main: true, url: `${AN}/characters`, wait: '.ccard' },
  { name: 'character-sheet', url: `${AN}/characters`, wait: '.ccard', act: async p => { await p.locator('.ccard').first().click(); await p.locator('#ch-name').waitFor(); }, crop: '[role=dialog]' },
  { name: 'agents', main: true, url: `${AN}/agents`, wait: 'table.tbl' },
  { name: 'media-images', main: true, url: `${AN}/media/images`, wait: '.gallery img' },
  { name: 'media-audio', main: true, url: `${AN}/media/audio`, wait: '.audios' },
  { name: 'settings-accounts', main: true, url: `${AN}/settings`, wait: '.acct' },
  { name: 'command-menu', url: `${AN}/p/CAVE`, wait: '.chat .msg', act: async p => { await p.keyboard.press('Control+k'); await p.locator('.cmdk').waitFor(); }, crop: '.cmdk', pad: 16 },
  { name: 'shortcuts', url: `${AN}/inbox`, wait: '.nrow', act: async p => { await p.keyboard.press('?'); await p.locator('.keys').waitFor(); }, crop: '[role=dialog]' },
];

// A pinned Playwright may not match the installed browser; CHROME_PATH or /opt/pw-browsers/chromium then helps.
const exe = process.env.CHROME_PATH || (fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch({ executablePath: exe });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, colorScheme: 'dark' });
// Show the sample owner as Sam, not as a real person's name.
await ctx.route('**/api/**', async route => {
  const res = await route.fetch();
  const type = res.headers()['content-type'] || '';
  if (!type.includes('json')) return route.fulfill({ response: res });
  const body = (await res.text()).replace(/\bAbu\b/g, 'Sam').replace(/"([a-z_]*initials)":"AB"/g, '"$1":"SA"');
  return route.fulfill({ response: res, body });
});
await ctx.addInitScript(() => { localStorage.setItem('noor-theme', 'dark'); localStorage.setItem('noor-nosb', '0'); });
const page = await ctx.newPage();
const encoder = await ctx.newPage();

/** PNG bytes to WebP bytes, using the browser's own encoder. */
async function webp(png) {
  const b64 = png.toString('base64');
  const out = await encoder.evaluate(async src => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + src;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    return { data: c.toDataURL('image/webp', 0.86).split(',')[1], w: img.naturalWidth, h: img.naturalHeight };
  }, b64);
  return { buf: Buffer.from(out.data, 'base64'), w: out.w, h: out.h };
}

// The sample data has no pictures yet: run the keyframe thread once so the storyboard and the media library have some.
const assets = await page.request.get(`${BASE}/api/workspaces/al-noor-studio/assets?kind=image`).then(r => r.json());
if (!assets.length) {
  const t = await page.request.get(`${BASE}/api/workspaces/al-noor-studio/threads/CAVE-15`).then(r => r.json());
  await page.request.post(`${BASE}/api/threads/${t.id}/run`);
}

const manifestPath = path.join(OUT, 'manifest.json');
const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : {};
fs.mkdirSync(OUT, { recursive: true });
let failed = 0;
for (const s of SHOTS) {
  if (only.size && !only.has(s.name)) continue;
  try {
    await page.goto(BASE + '/');
    if (s.before) await s.before(page);
    await page.goto(BASE + s.url);
    await page.locator(s.wait).first().waitFor({ timeout: 15000 });
    if (s.act) await s.act(page);
    await page.evaluate(() => document.fonts.ready);
    await page.mouse.move(0, 799);
    await page.waitForTimeout(400);
    let clip;
    if (s.main && !s.crop) {
      // The main area only: the sidebar is the same on every page, so leaving it out makes the work larger.
      const box = await page.locator('main.main').boundingBox();
      clip = { x: box.x, y: 0, width: 1280 - box.x, height: 800 };
    }
    if (s.crop) {
      const box = await page.locator(s.crop).first().boundingBox();
      const pad = s.pad ?? 0;
      clip = { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: box.width + pad * 2, height: box.height + pad * 2 };
    }
    const png = await page.screenshot({ clip });
    const { buf, w, h } = await webp(png);
    fs.writeFileSync(path.join(OUT, `${s.name}.webp`), buf);
    manifest[`${s.name}.webp`] = [Math.round(w / 2), Math.round(h / 2)];
    console.log(`ok ${s.name} ${Math.round(buf.length / 1024)} KB`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${s.name}: ${String(e.message).split('\n')[0]}`);
  }
  await page.keyboard.press('Escape').catch(() => {});
}
fs.writeFileSync(manifestPath, JSON.stringify(Object.fromEntries(Object.entries(manifest).sort()), null, 2) + '\n');
await browser.close();
process.exit(failed ? 1 : 0);
