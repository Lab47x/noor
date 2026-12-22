// Browser smoke test against a running dev server started fresh with `npm run dev:reset`.
// Usage: node test/e2e/smoke.mjs [baseUrl]. Screenshots go to test-output/ (gitignored).
import { sayToProject, reviewFromChat, timeInChat } from './conversation.mjs';
import { reviewStages } from './handovers.mjs';
import fs from 'node:fs';
import { chromium } from 'playwright';

const BASE = process.argv[2] || 'http://127.0.0.1:5173';
const OUT = 'test-output';
fs.mkdirSync(OUT, { recursive: true });
const exe = process.env.CHROME_PATH || (fs.existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined);
const browser = await chromium.launch({ executablePath: exe, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['microphone'] });
const page = await ctx.newPage();
const problems = [];
page.on('pageerror', e => problems.push(`pageerror: ${e.message}`));
page.on('console', m => { if (m.type() === 'error' && !/favicon|Failed to load resource.*404/.test(m.text())) problems.push(`console: ${m.text()}`); });
page.on('response', r => { if (r.url().includes('/api/') && r.status() >= 500) problems.push(`HTTP ${r.status()} ${r.url()}`); });

let n = 0;
const step = async (name, fn) => {
  n++;
  try { await fn(); console.log(`ok ${n} ${name}`); }
  catch (e) { problems.push(`step ${n} ${name}: ${e.message.split('\n')[0]}`); console.log(`FAIL ${n} ${name}: ${e.message.split('\n')[0]}`); await page.screenshot({ path: `${OUT}/fail-${n}.png` }); }
};
const shot = name => page.screenshot({ path: `${OUT}/${name}.png`, animations: 'disabled' });
const toast = re => page.locator('.toast', { hasText: re }).first().waitFor({ timeout: 8000 });

await step('home redirects to the inbox', async () => {
  await page.goto(BASE + '/');
  await page.waitForURL(/\/w\/al-noor-studio\/inbox$/);
  await page.locator('.nrow', { hasText: 'Recitation recordings for scene 6' }).waitFor();
  await page.locator('.nrow', { hasText: 'Source check for narration v3' }).click();
  await page.locator('.nr-ask', { hasText: 'Shot 1.3 frames a countable group' }).waitFor();
  await shot('01-inbox');
});

await step('a person answers a decision from the inbox', async () => {
  await page.locator('.nr-ask', { hasText: 'Shot 1.3' }).locator('button', { hasText: 'Recrop so the group runs off frame' }).click();
  await toast(/Answer recorded/);
});

await step('project overview with the coordinator chat', async () => {
  await page.goto(BASE + '/w/al-noor-studio/p/CAVE');
  await page.locator('.pj-head h1', { hasText: 'The Sleepers of the Cave' }).waitFor();
  await page.getByRole('region', { name: 'Connector spending' }).getByText(/generation is off/).waitFor();
  await page.locator('.chat .msg').first().waitFor();
  await page.locator('.recneed .recrow').nth(1).waitFor();
  await page.locator('.hdr .warnbtn', { hasText: 'Render blocked' }).waitFor();
  await shot('02-project');
});

const say = text => sayToProject(page, text);

await step('the coordinator points to recording where the project takes recordings only', async () => {
  const last = await say('Generate the recitation for 18:25 with a nice voice');
  await last.locator('.tx', { hasText: /takes recordings only for recitation/ }).waitFor();
});

await step('the coordinator routes a follow-up to the thread already on scene 3', async () => {
  const last = await say('Make keyframes for scene 3, and keep the sun on the right');
  await last.locator('.tx', { hasText: /CAVE-15 is already on that/ }).waitFor();
  await last.locator('.tref', { hasText: 'CAVE-15' }).waitFor();
  await shot('03-chat');
});

await step('the coordinator opens a new thread for new work', async () => {
  const last = await say('Draft narration for scene 2');
  await last.locator('.tref', { hasText: /narration for scene 2/i }).waitFor();
});

await step('reply to a brief, run it and inspect it from the project conversation', () => reviewFromChat(page, shot));

await step('run a thread with placeholder images and see two candidates', async () => {
  await page.goto(BASE + '/w/al-noor-studio/t/CAVE-15');
  await page.locator('.feed .ev', { hasText: 'keep the sun on the right' }).waitFor();
  await page.locator('.hdr button', { hasText: 'Run' }).click();
  await toast(/ran one pass/);
  await page.locator('.feed .imgs .tile img').first().waitFor({ timeout: 10000 });
  await page.locator('.approve', { hasText: 'Ready for review' }).waitFor();
  await shot('04-thread');
});

await step('pick a keyframe on the storyboard', async () => {
  await page.goto(BASE + '/w/al-noor-studio/p/CAVE/storyboard');
  const s = page.locator('.shot', { has: page.locator('.l1 .mono', { hasText: '3.2' }) });
  await s.locator('.nr-pill', { hasText: 'Pick a keyframe' }).waitFor();
  await s.click();
  await page.locator('.modal .imgs .tile').nth(1).click();
  await toast(/Keyframe picked/);
  await page.keyboard.press('Escape');
  await s.locator('.nr-pill', { hasText: 'Approved' }).waitFor();
  await shot('05-storyboard');
});

await step('direct a picture-only edit in the film conversation and compare the exact cut', () => timeInChat(page, shot));

await step('record one recitation line with the microphone', async () => {
  await page.goto(BASE + '/w/al-noor-studio/p/CAVE/script');
  await page.locator('.rc', { hasText: '18:25' }).locator('button', { hasText: 'Record' }).click();
  await page.locator('.modal .recbtn').click();
  await page.waitForTimeout(1500);
  await page.locator('.modal .recbtn').click();
  await page.locator('.modal .aplayer').waitFor();
  await page.locator('.modal button', { hasText: 'Save recording' }).click();
  await toast(/Recording saved for 18:25/);
  await page.locator('.rc', { hasText: '18:25' }).locator('.nr-pill', { hasText: 'Recorded in Noor' }).waitFor();
});

await step('upload the other line with a credit', async () => {
  const wav = Buffer.alloc(44 + 8000); wav.write('RIFF', 0); wav.writeUInt32LE(36 + 8000, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28); wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write('data', 36); wav.writeUInt32LE(8000, 40);
  await page.locator('.rc', { hasText: '18:26' }).locator('button', { hasText: 'Upload' }).click();
  await page.setInputFiles('#rec-file', { name: '18-26.wav', mimeType: 'audio/wav', buffer: wav });
  await page.fill('#rec-credit', 'Example reciter, licensed for this film');
  await page.locator('.modal input[type=checkbox]').check();
  await page.locator('.modal button', { hasText: 'Save recording' }).click();
  await toast(/Recording saved for 18:26/);
  await page.locator('.hdr button', { hasText: 'Render' }).waitFor();
  await shot('06-script');
});

await step('rules: override music, then return to the preset', async () => {
  await page.goto(BASE + '/w/al-noor-studio/p/CAVE/rules');
  await page.locator('.wr-list', { hasText: 'Prophets appear only as light.' }).waitFor();
  await page.locator('[aria-label="Recitation"] button.on', { hasText: 'Recordings only' }).waitFor();
  await page.locator('[aria-label="Music setting"] button', { hasText: 'Imported tracks only' }).click();
  await page.locator('.setrow', { hasText: 'Music' }).locator('.ovr').waitFor();
  await page.locator('button', { hasText: 'Import a track' }).waitFor();
  await shot('07-rules');
  await page.locator('[aria-label="Music setting"] button', { hasText: 'None' }).click();
  await page.locator('.setrow', { hasText: 'Music' }).locator('.ovr').waitFor({ state: 'detached' });
});

await step('the sidebar hides and comes back from the header, the [ key and Mod+\\', async () => {
  await page.goto(BASE + '/w/al-noor-studio/inbox');
  await page.locator('.sb .hide-sb').click();
  await page.locator('.app.nosb .hdr .show-sb').waitFor();
  await page.reload();
  await page.locator('.app.nosb .hdr .show-sb').waitFor();
  await shot('08-sidebar-hidden');
  await page.locator('.hdr .show-sb').click();
  await page.locator('.app:not(.nosb) .sb .hide-sb').waitFor();
  await page.keyboard.press('[');
  await page.locator('.app.nosb').waitFor();
  await page.keyboard.press('ControlOrMeta+Backslash');
  await page.locator('.app:not(.nosb) .sb .hide-sb').waitFor();
});

await step('memory shows the recorded decision', async () => {
  await page.goto(BASE + '/w/al-noor-studio/p/CAVE/memory');
  await page.locator('.mfile', { hasText: 'decisions.md' }).click();
  await page.locator('.md', { hasText: 'Recrop so the group runs off frame' }).waitFor();
  await shot('08-memory');
});

await step('workspace pages render', async () => {
  for (const [path, text] of [['running', 'Working'], ['projects', 'The Sleepers of the Cave'], ['scripts', 'Narration v3'], ['characters', 'The youths of the cave'], ['agents', 'Storyboard artist'], ['rules', 'Noor has no rules of its own'], ['media/images', 'Image generation'], ['media/audio', 'Audio']]) {
    await page.goto(`${BASE}/w/al-noor-studio/${path}`);
    await page.locator('#main', { hasText: text }).waitFor();
    await shot('09-' + path.replace('/', '-'));
  }
});

await step('rules: people write their own preset, and make it the default', async () => {
  await page.goto(`${BASE}/w/al-noor-studio/rules`);
  await page.getByRole('button', { name: 'New preset' }).click();
  await page.fill('#pr-name', 'Bedtime stories');
  await page.getByRole('button', { name: 'Create preset' }).click();
  const card = page.locator('.ruleset', { hasText: 'Bedtime stories' });
  await card.locator('.rs-h small', { hasText: 'No rules yet' }).waitFor();
  const add = card.getByRole('textbox', { name: 'Add a rule' });
  for (const rule of ['Nothing scary after sunset.', 'Every story ends at home.']) { await add.fill(rule); await add.press('Enter'); await card.locator('.wr-list li', { hasText: rule }).waitFor(); }
  await card.getByRole('button', { name: 'Edit rule: Nothing scary after sunset.' }).click();
  await card.getByRole('textbox', { name: 'Edit the rule' }).fill('Nothing scary, ever.');
  await card.getByRole('button', { name: 'Save' }).click();
  await card.getByRole('button', { name: 'Remove rule: Every story ends at home.' }).click();
  await card.locator('[aria-label="Music setting"] button', { hasText: 'None' }).click();
  await card.getByRole('button', { name: 'Make default' }).click();
  await toast(/Bedtime stories is the default/);
  await page.reload();
  const first = page.locator('.ruleset').first();
  await first.locator('.rs-h', { hasText: 'Bedtime stories' }).locator('.chip', { hasText: 'Default' }).waitFor();
  await first.locator('.rs-h small', { hasText: '1 written rule · Music: none' }).waitFor();
  if ((await first.locator('.wr-list li').allTextContents()).join() !== 'Nothing scary, ever.') throw new Error('the written rules were not saved');
  await shot('09-rules-own');
});

await step('video generation shows Coming soon and cannot be started', async () => {
  await page.goto(`${BASE}/w/al-noor-studio/media/video`);
  await page.locator('.soon-note', { hasText: 'coming soon' }).waitFor();
  await page.locator('.sb .nav.is-soon', { hasText: 'Video generation' }).locator('.soon').waitFor();
  await shot('10-video-coming-soon');
  await page.goto(`${BASE}/w/al-noor-studio/projects`);
  await page.getByRole('button', { name: 'New project' }).click();
  if (!(await page.locator('#np-mode option[value="animation"]').isDisabled())) throw new Error('Animation mode can still be picked');
  await page.keyboard.press('Escape');
});

await step('Settings, Media providers: keys on this computer and per-workspace models', async () => {
  await page.goto(`${BASE}/w/al-noor-studio/settings`);
  await page.locator('.hdr .tabs .tab', { hasText: 'Media providers' }).click();
  await page.waitForURL(/\/settings\/media$/);
  for (const id of ['gemini_key', 'elevenlabs_key', 'openai_key']) await page.locator(`[data-connection="${id}"]`).waitFor();
  await page.locator('[data-capability="image"] .media-now', { hasText: 'Placeholders for now' }).waitFor();
  // A key too short to be real cannot even be sent.
  await page.locator('#key-gemini_key').fill('short');
  if (!(await page.locator('[data-connection="gemini_key"] button', { hasText: 'Save key' }).isDisabled())) throw new Error('a short key can be saved');
  await page.selectOption('#media-candidates', '1');
  await page.selectOption('#media-image', 'stub');
  await page.locator('[data-capability="image"] .media-now', { hasText: 'This workspace uses placeholders' }).waitFor();
  await page.reload();
  if (await page.locator('#media-candidates').inputValue() !== '1') throw new Error('images per shot did not stay');
  await shot('11-media-providers');
  await page.selectOption('#media-image', 'auto');
  await page.selectOption('#media-candidates', '2');
  await page.locator('[data-capability="image"] .media-now', { hasText: 'Add a Google Gemini or OpenAI key' }).waitFor();
});

await step('Settings shows the disconnected Higgsfield connector without making a live request', async () => {
  await page.locator('.hdr .tabs .tab', { hasText: 'Connectors' }).click();
  await page.locator('#connector-higgsfield').waitFor();
  await page.getByText('No account connected', { exact: true }).waitFor();
  if (await page.getByRole('button', { name: 'Test server' }).count()) throw new Error('discovery enabled before consent');
  await shot('11-connectors');
});

await step('a new workspace from the workspace menu', async () => {
  await page.goto(`${BASE}/w/al-noor-studio/inbox`);
  await page.locator('.ws-btn').click();
  await page.getByRole('menuitem', { name: 'New workspace' }).click();
  await page.fill('#nw-name', 'Coffee House');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await page.waitForURL(/\/w\/coffee-house(-\d+)?\/projects$/);
  await page.locator('.ws-btn', { hasText: 'Coffee House' }).waitFor();
  await shot('11-new-workspace');
});

await step('write a script, break it into scenes, edit a line, and see the planned shots', async () => {
  await page.goto(`${BASE}/w/al-noor-studio/projects`);
  await page.getByRole('button', { name: 'New project' }).click();
  await page.fill('#np-name', 'The Corner Café');
  await page.fill('#np-key', 'CAFE');
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.waitForURL(/\/p\/CAFE$/);
  await page.locator('.hdr .tabs .tab', { hasText: 'Script' }).click();
  await page.locator('h1', { hasText: 'Write or paste the script' }).waitFor();
  await page.locator('.script-import textarea').fill([
    'Title: The Corner Café', '', '## Morning rush', 'INT. CORNER CAFÉ - MORNING',
    'AMBIENCE: Murmured conversation, an espresso machine, cups on saucers, footsteps on tiles.', '',
    'The café opens at seven. By ten past, the line reaches the door.', '', '[SFX: The door bell rings]',
    'MAYA: One flat white, please.', '', '## Closing time', 'The last customer leaves.',
  ].join('\n'));
  await page.getByRole('button', { name: /Break into scenes/ }).click();
  await toast(/Script version 1: 2 scenes/);
  await page.locator('.script .amb', { hasText: 'espresso machine' }).waitFor();
  await page.locator('.script .fx', { hasText: 'The door bell rings' }).waitFor();
  await shot('12-script-imported');
  const first = page.locator('.script .ln-wrap', { hasText: 'The café opens at seven' });
  await first.hover();
  await first.getByRole('button', { name: /Edit line/ }).click();
  await page.fill('#ln-text', 'The café opens at six. By ten past, the line reaches the door.');
  await page.getByRole('button', { name: 'Save line' }).click();
  await page.locator('.script .ln', { hasText: 'opens at six' }).waitFor();
  await page.locator('.hdr .tabs .tab', { hasText: 'Storyboard' }).click();
  await page.locator('.shot', { hasText: '1.1' }).first().waitFor();
  await page.locator('.shot').first().click();
  await page.locator('.modal .shot-prompt textarea').waitFor();
  await page.locator('.modal').getByRole('button', { name: /^Draw( again)?$/ }).click();
  await toast(/2 new candidates/);
  await page.locator('.modal .imgs .tile').nth(1).waitFor();
  await shot('13-storyboard-planned');
  await page.keyboard.press('Escape');
});

await step('change a cut in frames, save a version and return to automatic timing', async () => {
  const open = page.getByRole('button', { name: 'Cut timing' });
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Cut timing' });
  await dialog.getByLabel('Frame rate').selectOption('24');
  await dialog.getByLabel('Frames for 1.1', { exact: true }).fill('240');
  await shot('13-timing');
  await dialog.getByRole('button', { name: 'Save timing' }).click();
  await toast(/Timing v1 saved/);
  await page.reload();
  await open.click();
  await dialog.getByText('v1 · 24 fps', { exact: true }).first().waitFor();
  if (await dialog.getByLabel('Frames for 1.1', { exact: true }).inputValue() !== '240') throw new Error('frames did not persist');
  await dialog.getByRole('button', { name: 'Restore automatic timing' }).click();
  await toast(/Timing v2 saved/);
});

if (process.env.NOOR_TEST_GUIDE) await step('direct and play a local motion guide', async () => {
  await page.getByRole('button', { name: 'Motion guide' }).click();
  const dialog = page.getByRole('dialog', { name: 'Motion guide' });
  await dialog.locator('img').waitFor();
  await dialog.getByRole('slider', { name: /Lens/ }).press('ArrowRight');
  await dialog.getByText('39 mm').waitFor();
  await dialog.getByRole('button', { name: 'Play guide' }).click();
  await dialog.getByRole('link', { name: 'Save MP4' }).waitFor();
  await page.waitForFunction(() => document.querySelector('.guide-screen video')?.currentTime > 0, null, { timeout: 8000 });
  await shot('13-guide');
  await page.keyboard.press('Escape');
});

if (process.env.NOOR_TEST_GUIDE) await step('save a per-shot rehearsal, approve it, then reopen its stored clip', async () => {
  const open = async () => {
    await page.getByRole('button', { name: 'Shot 2.1', exact: true }).click();
    await page.getByRole('button', { name: 'Rehearse shot' }).click();
    return page.getByRole('dialog', { name: 'Shot rehearsal' });
  };
  const m = await open();
  await m.getByRole('button', { name: 'Save rehearsal' }).click();
  await m.getByRole('button', { name: 'Approve guide' }).click();
  await m.getByText('Approved v1', { exact: true }).waitFor();
  await shot('13-shot-rehearsal');
  await page.reload();
  await open();
  await m.getByRole('button', { name: 'Play saved guide' }).click();
  await page.waitForFunction(() => document.querySelector('.shot-guide video')?.currentTime > 0, null, { timeout: 8000 });
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: 'Shot 2.1', exact: true }).waitFor();
  await page.keyboard.press('Escape');
});

await step('play a scene: make its ambience and a cue sound, play it, and save levels', async () => {
  await page.locator('.sb-scene', { hasText: 'Morning rush' }).getByRole('button', { name: 'Play scene' }).click();
  const m = page.locator('.modal', { hasText: 'Scene 1. Morning rush' });
  await m.locator('.sp-stage img').waitFor();
  await m.locator('.sp-notes', { hasText: 'No ambience bed yet' }).waitFor();
  await m.locator('[data-sound="ambience"]').getByRole('button', { name: 'Make', exact: true }).click();
  await toast(/Ambience bed made/);
  await m.locator('[data-sound="ambience"] .nr-pill', { hasText: 'Placeholder' }).waitFor();
  await m.locator('[data-sound="effect"]', { hasText: 'The door bell rings' }).getByRole('button', { name: 'Make', exact: true }).click();
  await toast(/Sound made/);
  await m.getByRole('button', { name: 'Play', exact: true }).click();
  await m.getByRole('button', { name: 'Pause', exact: true }).waitFor();
  await page.waitForTimeout(1800);
  const time = await m.getByTestId('scene-time').textContent();
  if (/^0:00\.0 /.test(time || '')) throw new Error(`the playhead did not move: ${time}`);
  await m.locator('.sp-sub').waitFor();
  await shot('14-play-scene');
  await m.getByRole('button', { name: 'Pause', exact: true }).click();
  await m.locator('#lv-ambience').fill('-14');
  await m.getByRole('button', { name: 'Save levels' }).click();
  await toast(/Levels saved/);
  await page.keyboard.press('Escape');
});

await step('play both scenes, loop across the cut and assign a frame note', async () => {
  await page.getByRole('button', { name: 'Play film' }).click();
  const m = page.getByRole('dialog', { name: 'Play film' });
  const button = name => m.getByRole('button', { name, exact: true });
  await m.getByLabel('Jump to scene').selectOption('1');
  const boundary = Number(await m.getByTestId('film-frame').textContent());
  if (!(boundary > 0)) throw new Error('scene two did not start on the timeline');
  await button('Previous frame').click();
  await button('Loop in').click();
  await button('Next frame').click();
  await button('Next frame').click();
  await button('Loop out').click();
  await button('Loop').click();
  await button('Play').click();
  await button('Pause').click({ timeout: 10000 });
  await button('Clear').click();
  await m.getByLabel('Film position').fill('21');
  await button('Add frame note').click();
  await m.getByRole('textbox', { name: 'Frame note' }).fill('Hold the doorway for one more beat.');
  await button('Save note').click();
  await button('Assign…').click();
  await button('Continuity reviewer').click();
  await m.locator('.film-note a').waitFor({ timeout: 5000 });
  await m.getByLabel('Jump to scene').selectOption('1');
  await m.locator('.film-note button').first().click();
  if (await m.getByTestId('film-frame').textContent() !== '21') throw new Error('note lost its original frame');
  await shot('14-film-review');
  await page.keyboard.press('Escape');
});

await step('render the story: MP4, WAV mix and subtitles', async () => {
  await page.locator('.hdr .tabs .tab', { hasText: 'Overview' }).click();
  await page.locator('.hdr').getByRole('button', { name: 'Render', exact: true }).click();
  await toast(/Rendering started/);
  const row = page.locator('.render-row').first();
  await row.locator('a', { hasText: 'Save MP4' }).or(row.locator('.render-err')).first().waitFor({ timeout: 90000 });
  if (await row.locator('.render-err').count()) throw new Error('Render failed: ' + await row.locator('.render-err').textContent());
  const meta = await row.locator('.render-meta').textContent();
  if (!/LUFS/.test(meta || '')) throw new Error(`no loudness shown: ${meta}`);
  await row.getByRole('button', { name: 'Watch' }).click();
  await page.waitForFunction(() => { const v = document.querySelector('video.render-video'); return v && v.readyState >= 2 && v.duration > 1; }, null, { timeout: 15000 });
  await shot('15-render');
  await row.getByRole('button', { name: 'Close' }).click();
});

await step('approve two film stages and replay a superseded review from chat', () => reviewStages(page, BASE, shot));

await step('command menu and keyboard', async () => {
  await page.goto(BASE + '/w/al-noor-studio/inbox');
  await page.locator('.nrow').first().waitFor();
  await page.keyboard.press('Control+k');
  await page.locator('.cmdk input').fill('Two Gardens');
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/p\/GRDN$/);
  await page.locator('body').click({ position: { x: 700, y: 400 } }).catch(() => {});
  await page.keyboard.press('c');
  await page.locator('.modal', { hasText: 'New thread' }).waitFor();
  await page.fill('#nt-title', 'Ambience for the storm');
  await page.selectOption('#nt-type', 'sound');
  await page.keyboard.press('Control+Enter');
  await page.waitForURL(/\/t\/GRDN-\d+$/);
  await page.locator('h1', { hasText: 'Ambience for the storm' }).waitFor();
});

await step('a viewer cannot answer or run', async () => {
  await page.evaluate(() => localStorage.setItem('noor-dev-user', 'maryam@example.com'));
  await page.goto(BASE + '/w/tidewater/t/LHK-3');
  const card = page.locator('.nr-ask', { hasText: 'Lock script draft v2' });
  await card.waitFor();
  if (!(await card.locator('button').first().isDisabled())) throw new Error('a viewer can answer a decision');
  if (await page.locator('#thr-in').count()) throw new Error('a viewer sees the composer');
  if (await page.locator('.hdr button', { hasText: 'Run' }).count()) throw new Error('a viewer sees Run');
  await page.evaluate(() => localStorage.removeItem('noor-dev-user'));
});

await step('light theme', async () => {
  await page.goto(BASE + '/w/al-noor-studio/p/CAVE');
  await page.locator('.sb button[data-tip="Switch to light theme"]').click();
  await page.locator('html[data-theme="light"] .pj-head').waitFor();
  await shot('10-light');
  await page.locator('.sb button[data-tip="Switch to dark theme"]').click();
  await page.locator('html:not([data-theme="light"]) .pj-head').waitFor();
});

await browser.close();
if (problems.length) { console.log(`\n${problems.length} problem(s):\n` + problems.map(p => ' - ' + p).join('\n')); process.exit(1); }
console.log(`\nAll ${n} steps passed. Screenshots in ${OUT}/`);
