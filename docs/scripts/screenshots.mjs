// Photographs the real app for the docs. Start a fresh dev app first, from the repository root:
//   npm run dev:reset            (in one shell; the app is then on http://127.0.0.1:5173)
//   node docs/scripts/screenshots.mjs [baseUrl] [name ...]
// The welcome screen needs an empty app instead: `npm run dev:fresh`, then `node docs/scripts/screenshots.mjs welcome`.
// The Lantern Market (LM in Tidewater) is made on the first run: script, placeholder pictures and sound, and one render.
// LMD is an empty copy of it for the script import.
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
  { name: 'settings-media', main: true, url: `${AN}/settings/media`, wait: '.acct-group' },
  { name: 'settings-budget', main: true, url: `${AN}/settings/budget`, wait: '.month-budget' },
  { name: 'script-import', main: true, url: `${TT}/p/LMD/script`, wait: '.script-import textarea', needs: 'lm-draft', act: async p => { const t = p.locator('.script-import textarea'); await t.fill(LM_SCRIPT); await t.evaluate(el => { el.setSelectionRange(0, 0); el.scrollTop = 0; }); } },
  { name: 'scene-player', url: `${TT}/p/LM/storyboard`, wait: 'button:has-text("Play scene")', needs: 'lm-built', act: async p => {
    await p.getByRole('button', { name: 'Play scene' }).first().click();
    await p.locator('.sp-stage img').first().waitFor();
    await p.getByRole('button', { name: 'Play', exact: true }).click();
    await p.waitForTimeout(2600);
    await p.getByRole('button', { name: 'Pause' }).click();
  }, crop: '[role=dialog]' },
  { name: 'renders', url: `${TT}/p/LM`, wait: '.render-row[data-status=succeeded]', needs: 'lm-built', act: async p => { await p.locator('.renders').scrollIntoViewIfNeeded(); }, crop: '.renders', pad: 12 },
  { name: 'welcome', url: '/', wait: '.welcome-card', fresh: true, act: async p => { await p.locator('#wl-name').fill('Sam'); await p.locator('.welcome-check input').check().catch(() => {}); }, crop: '.welcome-card', pad: 24 },
  { name: 'shortcuts', url: `${AN}/inbox`, wait: '.nrow', act: async p => { await p.keyboard.press('?'); await p.locator('.keys').waitFor(); }, crop: '[role=dialog]' },
];

// A pinned Playwright may not match the installed browser; CHROME_PATH or /opt/pw-browsers/chromium then helps.
const exe = process.env.CHROME_PATH || (fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch({ executablePath: exe });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, colorScheme: 'dark' });
// Show the sample owner as Sam, not as a real person's name.
await ctx.route('**/api/**', async route => {
  // Pages that poll can still be fetching when the browser closes.
  const res = await route.fetch().catch(() => null);
  if (!res) return route.abort().catch(() => {});
  const type = res.headers()['content-type'] || '';
  if (!type.includes('json')) return route.fulfill({ response: res });
  // A render made with the dev machine's FFmpeg is shown with the encoder a Mac uses.
  const body = (await res.text()).replace(/\bAbu\b/g, 'Sam').replace(/"([a-z_]*initials)":"AB"/g, '"$1":"SA"')
    .replace(/"encoder":"[^"]*"/g, '"encoder":"h264_videotoolbox"');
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

// The Lantern Market: a short project in Tidewater for the script import, the scene player and a finished render.
const LM_SCRIPT = `## The night market
AMBIENCE: a busy night market, paper lanterns creaking, distant music

The market opened at dusk, and every stall hung a lantern.

Leila had made forty lanterns that winter. Tonight she had one left.

[SFX: a paper lantern rustles in the wind]

MAYA: Is that one for sale?

LEILA: Not this one. It was my grandmother's.

## The empty hook
AMBIENCE: wind through empty stalls, a dog far away

By midnight the stalls were dark, and her hook was empty.`;
const api = (method, url, data) => page.request.fetch(`${BASE}/api${url}`, { method, data }).then(async r => {
  const body = await r.json().catch(() => ({}));
  if (!r.ok() && r.status() !== 409) throw new Error(`${method} ${url}: ${r.status()} ${JSON.stringify(body).slice(0, 200)}`);
  return body;
});
const ready = new Set();
async function prepare(step) {
  if (ready.has(step)) return;
  const projects = await api('GET', '/workspaces/tidewater/projects');
  if (step === 'lm-draft') {
    // An empty copy for the script import: the built one already has its script.
    if (!projects.some(p => p.key === 'LMD')) await api('POST', '/workspaces/tidewater/projects', { key: 'LMD', name: 'The Lantern Market', description: 'A lantern seller keeps her last lantern on market night. A short narrated story.' });
    ready.add(step);
    return;
  }
  let lm = projects.find(p => p.key === 'LM');
  if (!lm) lm = await api('POST', '/workspaces/tidewater/projects', { key: 'LM', name: 'The Lantern Market', description: 'A lantern seller keeps her last lantern on market night. A short narrated story.' });
  ready.add('lm');
  if (step === 'lm') return;
  const made = await api('GET', `/projects/${lm.id}/renders`);
  if ((made.renders ?? made).some(x => x.status === 'succeeded')) { ready.add('lm-built'); return; }
  const sb = await api('GET', `/projects/${lm.id}/storyboard`);
  // Placeholders only, and the layout reader rather than a model, so retaking pictures costs nothing even with keys added.
  await api('PUT', '/workspaces/tidewater/media', { image: 'stub', speech: 'stub', sfx: 'stub' });
  if (!(sb.scenes ?? sb).length) await api('POST', `/projects/${lm.id}/script/import`, { text: LM_SCRIPT, mode: 'layout' });
  const script = await api('GET', `/projects/${lm.id}/script`);
  const board = await api('GET', `/projects/${lm.id}/storyboard`);
  for (const sc of board.scenes ?? board) for (const sh of sc.shots ?? []) {
    if (sh.keyframe_asset_id) continue;
    const out = await api('POST', `/shots/${sh.id}/draw`);
    const first = out.assetIds?.[0] ?? out.asset_ids?.[0];
    if (first) await api('POST', `/shots/${sh.id}/keyframe`, { asset_id: first });
  }
  for (const sc of script.scenes ?? []) {
    await api('POST', `/scenes/${sc.id}/sound/generate`);
    for (const l of sc.lines ?? []) {
      if ((l.kind === 'narration' || l.kind === 'dialogue') && l.text.trim()) {
        await api('POST', '/jobs', { project_id: lm.id, capability: 'speech', line_id: l.id, request: { text: l.text, wordsPerMinute: 148 } });
      }
      if (l.kind === 'sfx_cue' && l.text.trim()) await api('POST', `/lines/${l.id}/sound/generate`);
    }
  }
  // Follow only the render started here: an older failed one must not stop the run.
  const job = await api('POST', `/projects/${lm.id}/renders`, {});
  if (!job.id || job.status === 'blocked') throw new Error('The Lantern Market render did not start: ' + (job.message ?? job.status));
  let done = false;
  for (let i = 0; i < 180 && !done; i++) {
    const r = await api('GET', `/projects/${lm.id}/renders`);
    const row = (r.renders ?? r).find(x => x.id === job.id);
    if (row?.status === 'failed') throw new Error('The Lantern Market render failed: ' + row.error);
    done = row?.status === 'succeeded';
    if (!done) await page.waitForTimeout(1000);
  }
  if (!done) throw new Error('The Lantern Market render did not finish within 3 minutes.');
  ready.add('lm-built');
}

const manifestPath = path.join(OUT, 'manifest.json');
const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : {};
fs.mkdirSync(OUT, { recursive: true });
let failed = 0;
for (const s of SHOTS) {
  if (only.size && !only.has(s.name)) continue;
  if (s.fresh && !only.has(s.name)) continue;
  try {
    if (s.needs) await prepare(s.needs);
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
