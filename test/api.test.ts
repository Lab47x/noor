// API tests: the Hono app with the test Postgres and an in-memory media bucket.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseModelAnswer } from '../src/api/coordinator';
import { memoryForPrompt } from '../src/api/queries';
import type { LlmRequest, Provider } from '../src/api/providers/types';
import { NO_RULES } from '../src/shared/rules';
import { scriptedProviders } from './fakes';
import { api, db, makeEnv, resetDb } from './helpers';

/** A connected model that answers from a script, for the coordinator and runner tests. */
function withModel(answer: (req: LlmRequest) => string | Error, estimateUsd = 0.01) {
  const calls: LlmRequest[] = [];
  const llm: Provider<'llm'> = {
    id: 'anthropic', capability: 'llm', model: 'claude-opus-5-5', estimate: () => estimateUsd,
    async run(req) {
      calls.push(req);
      const a = answer(req);
      if (a instanceof Error) return { status: 'failed', error: a.message };
      return { status: 'succeeded', costUsd: 0.02, outputs: [{ kind: 'subtitle', role: 'text', mime: 'text/plain', ext: 'txt', body: a }] };
    },
  };
  return { env: makeEnv({ PROVIDERS: scriptedProviders({ llm }) }), calls };
}

const env = makeEnv();
const sql = db();
let cave: { id: string; workspace_id: string };
let lhk: { id: string; workspace_id: string };

beforeAll(async () => {
  await resetDb();
  [cave] = (await sql`SELECT id, workspace_id FROM projects WHERE key = 'CAVE'`) as unknown as typeof cave[];
  [lhk] = (await sql`SELECT id, workspace_id FROM projects WHERE key = 'LHK'`) as unknown as typeof lhk[];
});
afterAll(() => sql.end());

const recitationLine = async (ref: string) =>
  (await sql`SELECT l.id FROM lines l JOIN scenes sc ON sc.id = l.scene_id JOIN current_scripts cs ON cs.id = sc.script_id
             WHERE cs.project_id = ${cave.id} AND l.kind = 'recitation' AND l.source_ref = ${ref}`)[0].id as string;

describe('auth and access', () => {
  it('serves nothing unless AUTH_MODE is set explicitly', async () => {
    const r = await api(makeEnv({ AUTH_MODE: undefined }), 'GET', '/api/me');
    expect(r.status).toBe(501);
    const h = await api(makeEnv({ AUTH_MODE: undefined }), 'GET', '/api/health');
    expect(h.status).toBe(200);
  });

  it('returns the user and their workspaces', async () => {
    const r = await api(env, 'GET', '/api/me');
    expect(r.status).toBe(200);
    expect(r.data.user.display_name).toBe('Abu');
    expect(r.data.workspaces.map((w: any) => w.slug)).toEqual(['al-noor-studio', 'tidewater']);
  });

  it('hides workspaces the user is not in and blocks viewers from writing', async () => {
    const r = await api(env, 'GET', '/api/workspaces/tidewater', undefined, 'hana@example.com');
    expect(r.status).toBe(404);
    const w = await api(env, 'POST', `/api/projects/${lhk.id}/messages`, { body: 'Draft scene 3' }, 'maryam@example.com');
    expect(w.status).toBe(403);
  });
});

describe('workspace and project reads', () => {
  it('lists projects with spend and presets', async () => {
    const r = await api(env, 'GET', '/api/workspaces/al-noor-studio/projects');
    expect(r.status).toBe(200);
    const c = r.data.find((p: any) => p.key === 'CAVE');
    expect(c.spent_usd).toBe(186);
    expect(c.preset_name).toBe('Narrated Quran story');
  });

  it('loads a project with effective rules and render readiness', async () => {
    const r = await api(env, 'GET', `/api/projects/${cave.id}`);
    expect(r.status).toBe(200);
    expect(r.data.rules.music).toBe('none');
    expect(r.data.readiness.ready).toBe(false);
    expect(r.data.readiness.blockers.map((b: any) => b.source_ref)).toEqual(['18:25', '18:26']);
    const l = await api(env, 'GET', `/api/projects/${lhk.id}`);
    expect(l.data.rules.music).toBe('generated');
  });

  it('opens a thread by its ref, with events, decisions and dependencies', async () => {
    const r = await api(env, 'GET', '/api/workspaces/al-noor-studio/threads/CAVE-19');
    expect(r.status).toBe(200);
    expect(r.data.ref).toBe('CAVE-19');
    expect(r.data.blocked).toBe(true);
    expect(r.data.depends_on.map((d: any) => d.ref)).toEqual(['CAVE-9', 'CAVE-15', 'CAVE-16']);
    const t17 = await api(env, 'GET', '/api/workspaces/al-noor-studio/threads/CAVE-17');
    expect(t17.data.decisions).toHaveLength(2);
  });

  it('builds the inbox from threads and decisions that need a person', async () => {
    const r = await api(env, 'GET', '/api/workspaces/al-noor-studio/inbox');
    const refs = r.data.threads.map((t: any) => t.ref).sort();
    expect(refs).toEqual(['CAVE-11', 'CAVE-17', 'CAVE-9', 'GRDN-6'].sort());
    expect(r.data.decisions).toHaveLength(3);
  });

  it('returns the script with recording status per recitation line', async () => {
    const r = await api(env, 'GET', `/api/projects/${cave.id}/script`);
    const lines = r.data.scenes.flatMap((s: any) => s.lines).filter((l: any) => l.kind === 'recitation');
    expect(lines.map((l: any) => [l.source_ref, !!l.recording])).toEqual([['18:13', true], ['18:10', true], ['18:25', false], ['18:26', false]]);
    expect(lines.every((l: any) => l.text === '')).toBe(true);
  });
});

describe('job layer', () => {
  it('refuses speech for a recitation line where the project takes recordings only, and records the refusal', async () => {
    const line = await recitationLine('18:25');
    const r = await api(env, 'POST', '/api/jobs', { project_id: cave.id, capability: 'speech', line_id: line, request: { text: 'anything' } });
    expect(r.status).toBe(422);
    expect(r.data.code).toBe('recordings_only');
    const [j] = await sql`SELECT status FROM jobs WHERE id = ${r.data.jobId}`;
    expect(j.status).toBe('refused');
  });

  it('reads audio prompts for recitation only where the project takes recordings only', async () => {
    const ask = (project_id: string) => api(env, 'POST', '/api/jobs', { project_id, capability: 'sfx', request: { prompt: 'Quran recitation with reverb', durationMs: 5000 } });
    const recorded = await ask(cave.id);
    expect(recorded.status).toBe(422);
    expect(recorded.data.code).toBe('recordings_only');
    expect((await ask(lhk.id)).status).toBe(201);
  });

  it('refuses music where the project has it off, allows it where it is on', async () => {
    const off = await api(env, 'POST', '/api/jobs', { project_id: cave.id, capability: 'music', request: { prompt: 'soft strings', durationMs: 5000 } });
    expect(off.status).toBe(422);
    expect(off.data.code).toBe('music_not_enabled');
    const on = await api(env, 'POST', '/api/jobs', { project_id: lhk.id, capability: 'music', request: { prompt: 'sparse piano', durationMs: 5000 } });
    expect(on.status).toBe(201);
    expect(on.data.assetIds).toHaveLength(1);
  });

  it('generates stub images into storage and serves them back', async () => {
    const [shot] = await sql`SELECT id FROM shots WHERE project_id = ${cave.id} AND number = '3.2'`;
    const r = await api(env, 'POST', '/api/jobs', { project_id: cave.id, capability: 'image', shot_id: shot.id, request: { prompt: 'cave at dawn', count: 2, label: '3.2' } });
    expect(r.status).toBe(201);
    expect(r.data.assetIds).toHaveLength(2);
    const f = await api(env, 'GET', `/api/assets/${r.data.assetIds[0]}/file`);
    expect(f.status).toBe(200);
    expect(f.headers.get('content-type')).toBe('image/svg+xml');
    expect(String(f.data)).toContain('STUB');
    const pick = await api(env, 'POST', `/api/shots/${shot.id}/keyframe`, { asset_id: r.data.assetIds[1] });
    expect(pick.status).toBe(200);
    const [s] = await sql`SELECT status, keyframe_asset_id FROM shots WHERE id = ${shot.id}`;
    expect(s).toEqual({ status: 'approved', keyframe_asset_id: r.data.assetIds[1] });
  });

  it('voices a narration line with word timings', async () => {
    const [line] = await sql`SELECT l.id FROM lines l JOIN scenes sc ON sc.id = l.scene_id JOIN current_scripts cs ON cs.id = sc.script_id
                             WHERE cs.project_id = ${cave.id} AND l.kind = 'narration' ORDER BY sc.number, l.ord LIMIT 1`;
    const r = await api(env, 'POST', '/api/jobs', { project_id: cave.id, capability: 'speech', line_id: line.id, request: { text: 'In a city that bowed to idols', wordsPerMinute: 148 } });
    expect(r.status).toBe(201);
    const [a] = await sql`SELECT kind, license, provenance FROM assets WHERE id = ${r.data.assetIds[0]}`;
    expect(a.kind).toBe('audio_voice');
    expect(a.license).toBe('generated');
    expect(a.provenance.timings).toHaveLength(7);
  });

  it('stops a thread at its budget', async () => {
    const [t] = await sql`SELECT id FROM threads WHERE project_id = ${cave.id} AND number = 15`;
    await sql`UPDATE threads SET budget_usd = 0.01 WHERE id = ${t.id}`;
    const r = await api(env, 'POST', '/api/jobs', { project_id: cave.id, thread_id: t.id, capability: 'image', request: { prompt: 'x', count: 4 } });
    expect(r.status).toBe(422);
    expect(r.data.code).toBe('over_budget');
    await sql`UPDATE threads SET budget_usd = 5 WHERE id = ${t.id}`;
  });
});

describe('recordings and render readiness', () => {
  it('blocks the render while recordings are missing', async () => {
    const r = await api(env, 'POST', `/api/projects/${cave.id}/renders`, {});
    expect(r.status).toBe(409);
    expect(r.data.blockers).toHaveLength(2);
  });

  it('only accepts recordings on recitation lines, and imports need a credit', async () => {
    const [narr] = await sql`SELECT l.id FROM lines l JOIN scenes sc ON sc.id = l.scene_id WHERE l.kind = 'narration' LIMIT 1`;
    const fd = () => { const f = new FormData(); f.append('file', new Blob([new Uint8Array(200)], { type: 'audio/webm' }), 'take.webm'); return f; };
    const bad = await api(env, 'POST', `/api/lines/${narr.id}/recording`, fd());
    expect(bad.status).toBe(422);
    const noCredit = fd(); noCredit.append('source', 'imported');
    const nc = await api(env, 'POST', `/api/lines/${await recitationLine('18:25')}/recording`, noCredit);
    expect(nc.status).toBe(422);
  });

  it('unblocks the voice thread and the render once a person records both lines', async () => {
    await api(env, 'POST', `/api/threads/${(await sql`SELECT id FROM threads WHERE project_id = ${cave.id} AND number = 9`)[0].id}/run`);
    for (const [ref, source] of [['18:25', 'recorded'], ['18:26', 'imported']] as const) {
      const f = new FormData();
      f.append('file', new Blob([new Uint8Array(400)], { type: 'audio/webm' }), `${ref}.webm`);
      f.append('source', source);
      if (source === 'imported') f.append('credit', 'Example reciter, licensed for this film');
      const r = await api(env, 'POST', `/api/lines/${await recitationLine(ref)}/recording`, f);
      expect(r.status).toBe(201);
    }
    const ready = await api(env, 'GET', `/api/projects/${cave.id}/readiness`);
    expect(ready.data.ready).toBe(true);
    const [t9] = await sql`SELECT status FROM threads WHERE project_id = ${cave.id} AND number = 9`;
    expect(t9.status).toBe('ready_for_review');
    const render = await api(env, 'POST', `/api/projects/${cave.id}/renders`, {});
    expect(render.status).toBe(201);
  });
});

describe('imported music', () => {
  const track = (credit?: string) => { const f = new FormData(); f.append('file', new Blob([new Uint8Array(300)], { type: 'audio/mpeg' }), 'nasheed.mp3'); if (credit) f.append('credit', credit); return f; };
  it('is refused while the project music setting is None', async () => {
    const r = await api(env, 'POST', `/api/projects/${cave.id}/music`, track('Vocal-only nasheed, licensed'));
    expect(r.status).toBe(409);
    expect(r.data.code).toBe('music_not_enabled');
  });
  it('needs a credit, then shows up in the project once music is imported-only', async () => {
    const set = await api(env, 'PATCH', `/api/projects/${cave.id}`, { rule_overrides: { music: 'imported' } });
    expect(set.status).toBe(200);
    expect((await api(env, 'POST', `/api/projects/${cave.id}/music`, track())).status).toBe(422);
    const ok = await api(env, 'POST', `/api/projects/${cave.id}/music`, track('Vocal-only nasheed, licensed'));
    expect(ok.status).toBe(201);
    const p = await api(env, 'GET', `/api/projects/${cave.id}`);
    expect(p.data.rules.music).toBe('imported');
    expect(p.data.imported_music.map((m: any) => m.license_credit)).toEqual(['Vocal-only nasheed, licensed']);
    // Importing a track never opens the door to generated music.
    const gen = await api(env, 'POST', '/api/jobs', { project_id: cave.id, capability: 'music', request: { prompt: 'soft strings', durationMs: 4000 } });
    expect(gen.status).toBe(422);
    await api(env, 'PATCH', `/api/projects/${cave.id}`, { rule_overrides: {} });
  });
});

describe('coordinator (offline mode)', () => {
  it('splits an ask into parallel threads by type', async () => {
    const r = await api(env, 'POST', `/api/projects/${lhk.id}/messages`, { body: 'Keyframes for scene 1, a soundscape for the storm, and translate the subtitles into Spanish' });
    expect(r.status).toBe(201);
    expect(r.data.created).toHaveLength(3);
    const types = await sql`SELECT type FROM threads WHERE id = ANY (${r.data.created.map((c: any) => c.id)}::uuid[]) ORDER BY number`;
    expect(types.map(t => t.type)).toEqual(['storyboard', 'sound', 'localization']);
  });

  it('points to recording where the project takes recordings only, and opens a voice thread anywhere else', async () => {
    const r = await api(env, 'POST', `/api/projects/${cave.id}/messages`, { body: 'Generate the recitation for 18:25 please' });
    expect(r.data.created).toHaveLength(0);
    expect(r.data.reply).toMatch(/^This project takes recordings only for recitation/);
    const open = await api(env, 'POST', `/api/projects/${lhk.id}/messages`, { body: 'Generate the recitation for 18:25 please' });
    expect(open.data.created).toHaveLength(1);
    const [t] = await sql`SELECT type FROM threads WHERE id = ${open.data.created[0].id}`;
    expect(t.type).toBe('voice');
  });

  it('respects the project music setting', async () => {
    const r = await api(env, 'POST', `/api/projects/${cave.id}/messages`, { body: 'Add a music score under scene 1' });
    expect(r.data.created).toHaveLength(0);
    expect(r.data.reply).toMatch(/Music is off/);
  });

  it('routes a follow-up to the open thread already on that scene', async () => {
    const r = await api(env, 'POST', `/api/projects/${cave.id}/messages`, { body: 'Keyframes for scene 3 should keep the sun on the right' });
    expect(r.data.created).toHaveLength(0);
    expect(r.data.reply).toMatch(/CAVE-15 is already on that/);
    const [e] = await sql`SELECT e.kind, e.body FROM thread_events e JOIN threads t ON t.id = e.thread_id
                          WHERE t.project_id = ${cave.id} AND t.number = 15 ORDER BY e.id DESC LIMIT 1`;
    expect(e.kind).toBe('handoff');
    expect(e.body).toMatch(/sun on the right/);
  });

  it('answers what needs me', async () => {
    const r = await api(env, 'POST', `/api/projects/${cave.id}/messages`, { body: 'What needs me?' });
    expect(r.data.reply).toMatch(/CAVE-17/);
  });
});

describe('coordinator with a connected model', () => {
  it('reads the JSON answer even inside a code fence, and rejects anything else', () => {
    expect(parseModelAnswer('```json\n{"reply": "On it.", "start": [{"type": "script", "title": "Draft scene 2"}]}\n```'))
      .toEqual({ reply: 'On it.', start: [{ type: 'script', title: 'Draft scene 2' }] });
    expect(parseModelAnswer('{"reply": "Hi"}')).toEqual({ reply: 'Hi', start: [] });
    expect(parseModelAnswer('{"reply": "x", "start": [{"type": "teleport", "title": "y"}]}')).toBeNull();
    expect(parseModelAnswer('Sure, I will do that.')).toBeNull();
  });

  it('answers with the model, starts the threads it picks, and still applies the project rules', async () => {
    const m = withModel(() => JSON.stringify({
      reply: 'I will draft the scene 4 narration, make style frames for the epilogue, and score it.',
      start: [{ type: 'script', title: 'Draft narration for scene 4' }, { type: 'cast_style', title: 'Style frames for the epilogue' }, { type: 'music', title: 'Score the epilogue' }],
    }));
    const r = await api(m.env, 'POST', `/api/projects/${cave.id}/messages`, { body: 'Write the narration for scene 4, style frames for the epilogue, and add some music' });
    expect(r.status).toBe(201);
    expect(r.data.mode).toBe('model');
    expect(r.data.reply).toMatch(/^I will draft the scene 4 narration/);
    // Scene 4 already has an open script thread, music is off, so only the style frames start.
    expect(r.data.reply).toMatch(/CAVE-14 is already on that/);
    expect(r.data.reply).toMatch(/Music is off for this project/);
    expect(r.data.created).toHaveLength(1);
    const [t] = await sql`SELECT type, title, status FROM threads WHERE id = ${r.data.created[0].id}`;
    expect(t).toMatchObject({ type: 'cast_style', title: 'Style frames for the epilogue', status: 'queued' });
    // The model is told the project's rules, and sees the open threads.
    expect(m.calls[0].system).toMatch(/The creator's rules for this project\. Follow every one:\n- Prophets appear only as light\./);
    expect(m.calls[0].system).toMatch(/Project settings: No music\. Recitation comes only from recordings a person makes or imports/);
    expect(m.calls[0].system).toMatch(/CAVE-14 Narration for scenes 4 to 6/);
    // It reads the project memory, MEMORY.md first, and the workspace's shared files after the project's own.
    const sys = m.calls[0].system ?? '';
    expect(sys).toMatch(/--- MEMORY\.md ---\n# The Sleepers of the Cave/);
    expect(sys).toMatch(/One silver coin|one silver coin/);
    expect(sys.indexOf('--- MEMORY.md ---')).toBeLessThan(sys.indexOf('--- continuity.md ---'));
    expect(sys.indexOf('--- continuity.md ---')).toBeLessThan(sys.indexOf('--- workspace/house-style.md ---'));
    const [job] = await sql`SELECT provider, status, cost_usd::float8 AS cost FROM jobs WHERE project_id = ${cave.id} AND request->>'purpose' = 'coordinator'`;
    expect(job).toMatchObject({ provider: 'anthropic', status: 'succeeded', cost: 0.02 });
  });

  it('answers an ask for recitation itself where the project takes recordings only', async () => {
    const m = withModel(() => '{"reply": "Sure"}');
    const r = await api(m.env, 'POST', `/api/projects/${cave.id}/messages`, { body: 'Generate the recitation for 18:26' });
    expect(r.data.reply).toMatch(/^This project takes recordings only for recitation/);
    expect(m.calls).toHaveLength(0);
  });

  it('falls back to keyword routing when the model fails, and says so', async () => {
    const m = withModel(() => new Error('Claude Code is not signed in. Sign in again in Settings, Accounts.'));
    const r = await api(m.env, 'POST', `/api/projects/${lhk.id}/messages`, { body: 'A soundscape for the harbour at night' });
    expect(r.data.mode).toBe('offline');
    expect(r.data.created).toHaveLength(1);
    expect(r.data.reply).toMatch(/could not reach the language model \(Claude Code is not signed in/);
  });

  it('counts the coordinator\'s model calls toward the project budget', async () => {
    const m = withModel(() => '{"reply": "On it.", "start": []}', 0.5);
    const [{ budget }] = await sql`SELECT budget_usd::float8 AS budget FROM projects WHERE id = ${lhk.id}`;
    await sql`UPDATE projects SET budget_usd = 0.01 WHERE id = ${lhk.id}`;
    try {
      const r = await api(m.env, 'POST', `/api/projects/${lhk.id}/messages`, { body: 'A soundscape for the harbour at dawn' });
      expect(m.calls).toHaveLength(0);
      expect(r.data.mode).toBe('offline');
      expect(r.data.reply).toMatch(/could not reach the language model \(This would take the project past its \$0\.01 budget/);
      const [job] = await sql`SELECT status FROM jobs WHERE project_id = ${lhk.id} AND request->>'purpose' = 'coordinator' ORDER BY created_at DESC LIMIT 1`;
      expect(job.status).toBe('refused');
    } finally {
      await sql`UPDATE projects SET budget_usd = ${budget} WHERE id = ${lhk.id}`;
    }
  });

  it('cuts the memory to fit and lists what it left out', async () => {
    const full = await memoryForPrompt(sql, cave.id);
    expect(full).toMatch(/^The project's memory/);
    const short = await memoryForPrompt(sql, cave.id, 600);
    expect(short.length).toBeLessThan(1200);
    expect(short).toMatch(/--- MEMORY\.md ---/);
    expect(short).toMatch(/Left out for length: .*workspace\/house-style\.md/);
  });

  it('runs a text thread through the model and posts the draft for review', async () => {
    const m = withModel(req => `Scene 4 narration draft. (${req.prompt.split('\n')[0]})`);
    const created = await api(m.env, 'POST', `/api/projects/${lhk.id}/threads`, { title: 'Rewrite the lighthouse opening', type: 'script' });
    const run = await api(m.env, 'POST', `/api/threads/${created.data.id}/run`);
    expect(run.data.status).toBe('ready_for_review');
    const [e] = await sql`SELECT body, data FROM thread_events WHERE thread_id = ${created.data.id} AND kind = 'message' ORDER BY id DESC LIMIT 1`;
    expect(e.body).toBe('Scene 4 narration draft. (Rewrite the lighthouse opening)');
    expect(m.calls[0].system).not.toMatch(/recitation/i);
    // The thread reads the project memory before it writes.
    expect(m.calls[0].system).toMatch(/--- style\.md ---\n# Style\n\n- Painterly 2D animation, warm amber inside the lighthouse/);
    // The model's text is the thread's message, not an Asset.
    const [job] = await sql`SELECT output_asset_ids FROM jobs WHERE thread_id = ${created.data.id} AND capability = 'llm'`;
    expect(job.output_asset_ids).toEqual([]);
    expect((await sql`SELECT 1 FROM assets WHERE provenance->>'thread_id' = ${created.data.id}`).length).toBe(0);
    const failing = withModel(() => new Error('OpenAI did not accept this API key.'));
    const t2 = await api(failing.env, 'POST', `/api/projects/${lhk.id}/threads`, { title: 'Tighten scene 2', type: 'script' });
    const r2 = await api(failing.env, 'POST', `/api/threads/${t2.data.id}/run`);
    expect(r2.data.status).toBe('failed');
    const [row] = await sql`SELECT status, wait_reason FROM threads WHERE id = ${t2.data.id}`;
    expect(row).toMatchObject({ status: 'failed', wait_reason: 'OpenAI did not accept this API key.' });
  });
});

describe('decisions and gates', () => {
  it('locks the script when a person approves the script-lock gate, and logs it in memory', async () => {
    const t = await api(env, 'GET', '/api/workspaces/tidewater/threads/LHK-3');
    const d = t.data.decisions[0];
    expect(d.gate).toBe('script_lock');
    const r = await api(env, 'POST', `/api/decisions/${d.id}/answer`, { option: 0 });
    expect(r.status).toBe(200);
    const [s] = await sql`SELECT status, locked_by_user_id FROM current_scripts WHERE project_id = ${lhk.id}`;
    expect(s.status).toBe('locked');
    expect(s.locked_by_user_id).toBeTruthy();
    const [m] = await sql`SELECT content, updated_by_kind, approved_by_user_id FROM memory_files WHERE project_id = ${lhk.id} AND path = 'decisions.md'`;
    expect(m.content).toMatch(/Lock the script/);
    expect(m.approved_by_user_id).toBeTruthy();
    const again = await api(env, 'POST', `/api/decisions/${d.id}/answer`, { option: 1 });
    expect(again.status).toBe(409);
  });

  it('sends a thread back to work when the answer asks for a revision', async () => {
    const t = await api(env, 'GET', '/api/workspaces/al-noor-studio/threads/CAVE-17');
    for (const d of t.data.decisions) await api(env, 'POST', `/api/decisions/${d.id}/answer`, { option: 0 });
    const [row] = await sql`SELECT status FROM threads WHERE project_id = ${cave.id} AND number = 17`;
    expect(row.status).toBe('queued');
  });
});

describe('stub runner', () => {
  it('runs a storyboard thread end to end and hands it over for picking', async () => {
    const created = await api(env, 'POST', `/api/projects/${cave.id}/threads`, { title: 'Keyframes for scene 3', type: 'storyboard' });
    expect(created.status).toBe(201);
    const run = await api(env, 'POST', `/api/threads/${created.data.id}/run`);
    expect(run.status).toBe(200);
    expect(run.data.status).toBe('ready_for_review');
    const t = await api(env, 'GET', `/api/threads/${created.data.id}`);
    expect(t.data.outputs.length).toBeGreaterThanOrEqual(2);
  });

  it('will not run a thread whose inputs are not resolved', async () => {
    const [t19] = await sql`SELECT id FROM threads WHERE project_id = ${cave.id} AND number = 19`;
    const r = await api(env, 'POST', `/api/threads/${t19.id}/run`);
    expect(r.status).toBe(409);
  });

  it('a music thread in a project with music off waits on a person instead of generating', async () => {
    const [comp] = await sql`SELECT id FROM agent_definitions WHERE slug = 'composer'`;
    const [t] = await sql`INSERT INTO threads (project_id, type, title, agent_id) VALUES (${cave.id}, 'music', 'Score', ${comp.id}) RETURNING id`;
    const r = await api(env, 'POST', `/api/threads/${t.id}/run`);
    expect(r.data.status).toBe('waiting_on_you');
    expect(r.data.outcomes[0].code).toBe('music_not_enabled');
  });
});

describe('rules editing', () => {
  it('validates overrides and announces the change in the project chat', async () => {
    const bad = await api(env, 'PATCH', `/api/projects/${cave.id}`, { rule_overrides: { no_such_rule: true } });
    expect(bad.status).toBe(422);
    const ok = await api(env, 'PATCH', `/api/projects/${cave.id}`, { rule_overrides: { music: 'imported' } });
    expect(ok.status).toBe(200);
    const p = await api(env, 'GET', `/api/projects/${cave.id}`);
    expect(p.data.rules.music).toBe('imported');
    const msgs = await api(env, 'GET', `/api/projects/${cave.id}/messages`);
    expect(msgs.data.at(-1).body).toMatch(/changed the rules/);
  });

  it('a written rule reaches the coordinator, the writing agents and every picture', async () => {
    const custom = ['Never show the sea before scene 3.', 'Omar always wears the green coat.'];
    expect((await api(env, 'PATCH', `/api/projects/${lhk.id}`, { rule_overrides: { custom } })).status).toBe(200);
    const m = withModel(req => (req.system?.includes('coordinator') ? '{"reply": "Noted."}' : 'Draft.'));
    await api(m.env, 'POST', `/api/projects/${lhk.id}/messages`, { body: 'How does the opening read?' });
    const t = await api(m.env, 'POST', `/api/projects/${lhk.id}/threads`, { title: 'Tighten the ending', type: 'script' });
    await api(m.env, 'POST', `/api/threads/${t.data.id}/run`);
    expect(m.calls).toHaveLength(2);
    for (const c of m.calls) expect(c.system).toContain(`Follow every one:\n- ${custom[0]}\n- ${custom[1]}`);
    const [shot] = await sql`SELECT id FROM current_shots WHERE project_id = ${lhk.id} LIMIT 1`;
    expect((await api(env, 'POST', `/api/shots/${shot.id}/draw`)).status).toBe(201);
    const [job] = await sql`SELECT request->>'prompt' AS prompt FROM jobs WHERE shot_id = ${shot.id} AND capability = 'image' ORDER BY created_at DESC LIMIT 1`;
    for (const rule of custom) expect(job.prompt).toContain(rule);
    await api(env, 'PATCH', `/api/projects/${lhk.id}`, { rule_overrides: {} });
  });
});

describe('rule presets', () => {
  const list = async () => (await api(env, 'GET', '/api/workspaces/tidewater/presets')).data as any[];

  it('people make, change, copy and delete their own', async () => {
    const made = await api(env, 'POST', '/api/workspaces/tidewater/presets', { name: 'Sea stories' });
    expect(made.status).toBe(201);
    const mine = (await list()).find(p => p.id === made.data.id);
    expect(mine).toMatchObject({ name: 'Sea stories', is_default: false, rules: { custom: [], music: 'generated', recitation: 'any', gates: [] } });

    const rules = { ...mine.rules, custom: ['No storms at night.'], gates: ['final'], recitation: 'recorded' };
    expect((await api(env, 'PATCH', `/api/presets/${mine.id}`, { rules })).status).toBe(200);
    expect((await api(env, 'PATCH', `/api/presets/${mine.id}`, { rules: { ...rules, custom: [''] } })).status).toBe(422);
    expect((await list()).find(p => p.id === mine.id).rules).toEqual(rules);

    const copy = await api(env, 'POST', '/api/workspaces/tidewater/presets', { name: 'Sea stories', rules });
    expect((await list()).find(p => p.id === copy.data.id)).toMatchObject({ slug: 'sea-stories-2', rules });

    expect((await api(env, 'PATCH', `/api/presets/${copy.data.id}`, { is_default: true })).status).toBe(200);
    expect((await list()).filter(p => p.is_default).map(p => p.id)).toEqual([copy.data.id]);

    // Deleting the default hands that place to another preset; the last one stays.
    expect((await api(env, 'DELETE', `/api/presets/${copy.data.id}`)).status).toBe(200);
    expect((await list()).filter(p => p.is_default)).toHaveLength(1);
    expect((await api(env, 'DELETE', `/api/presets/${mine.id}`)).status).toBe(200);
  });

  it('keeps a preset a project uses, and asks for an admin', async () => {
    const [used] = await sql`SELECT rule_preset_id AS id FROM projects WHERE id = ${lhk.id}`;
    const r = await api(env, 'DELETE', `/api/presets/${used.id}`);
    expect(r.status).toBe(409);
    expect(r.data.code).toBe('preset_in_use');
    expect((await api(env, 'POST', '/api/workspaces/tidewater/presets', { name: 'Mine' }, 'maryam@example.com')).status).toBe(403);
    expect((await api(env, 'DELETE', `/api/presets/${used.id}`, undefined, 'hana@example.com')).status).toBe(404);
  });

  it('a workspace always keeps one', async () => {
    const w = await api(env, 'POST', '/api/workspaces', { name: 'One preset' });
    const [only] = (await api(env, 'GET', `/api/workspaces/${w.data.slug}/presets`)).data;
    const r = await api(env, 'DELETE', `/api/presets/${only.id}`);
    expect(r.status).toBe(409);
    expect(r.data.code).toBe('last_preset');
  });
});

describe('video generation (coming soon)', () => {
  it('will not create animation projects or video threads, and refuses video jobs', async () => {
    const p = await api(env, 'POST', '/api/workspaces/tidewater/projects', { key: 'ANIM', name: 'Moving pictures', mode: 'animation' });
    expect(p.status).toBe(422);
    expect(p.data.code).toBe('coming_soon');
    const t = await api(env, 'POST', `/api/projects/${lhk.id}/threads`, { title: 'Animate shot 1.1', type: 'animation' });
    expect(t.status).toBe(422);
    expect(t.data.error).toMatch(/coming soon/i);
    const j = await api(env, 'POST', '/api/jobs', { project_id: lhk.id, capability: 'video', request: { prompt: 'Waves', durationMs: 4000 } });
    expect(j.status).toBe(422);
    expect(j.data.code).toBe('coming_soon');
    const providers = await api(env, 'GET', '/api/providers');
    expect(providers.data.providers.find((x: any) => x.capability === 'video').coming_soon).toBe(true);
  });

  it('the coordinator says video is coming soon instead of starting an animation thread', async () => {
    const r = await api(env, 'POST', `/api/projects/${lhk.id}/messages`, { body: 'Animate the opening shot' });
    expect(r.data.created).toHaveLength(0);
    expect(r.data.reply).toMatch(/coming soon/i);
  });

  it('an existing animation thread waits instead of running', async () => {
    const [anim] = await sql`SELECT id FROM agent_definitions WHERE slug = 'animator'`;
    const [t] = await sql`INSERT INTO threads (project_id, type, title, agent_id) VALUES (${lhk.id}, 'animation', 'Animate 1.1', ${anim.id}) RETURNING id`;
    const r = await api(env, 'POST', `/api/threads/${t.id}/run`);
    expect(r.data.status).toBe('idle');
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM jobs WHERE thread_id = ${t.id}`;
    expect(n).toBe(0);
  });
});

describe('workspaces', () => {
  it('creates a workspace with one empty preset, owned by the caller, ready for a project', async () => {
    const r = await api(env, 'POST', '/api/workspaces', { name: 'Harbour Stories' });
    expect(r.status).toBe(201);
    expect(r.data.slug).toBe('harbour-stories');
    const again = await api(env, 'POST', '/api/workspaces', { name: 'Harbour Stories' });
    expect(again.data.slug).toBe('harbour-stories-2');
    const me = await api(env, 'GET', '/api/me');
    expect(me.data.workspaces.find((w: any) => w.slug === 'harbour-stories').role).toBe('owner');
    const presets = await api(env, 'GET', '/api/workspaces/harbour-stories/presets');
    expect(presets.data).toHaveLength(1);
    expect(presets.data[0]).toMatchObject({ name: 'My rules', is_default: true, rules: NO_RULES });
    const p = await api(env, 'POST', '/api/workspaces/harbour-stories/projects', { key: 'CAFE', name: 'The coffee shop' });
    expect(p.status).toBe(201);
    expect((await api(env, 'POST', '/api/workspaces', { name: '' })).status).toBe(422);
  });

  it('first-run setup is refused once a workspace exists', async () => {
    expect((await api(env, 'GET', '/api/setup')).data.needed).toBe(false);
    const r = await api(env, 'POST', '/api/setup', { name: 'Sam', workspace_name: 'Sam studio' });
    expect(r.status).toBe(409);
  });
});
