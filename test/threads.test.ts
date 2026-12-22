// The Thread lifecycle, through its own interface: what may start, follow-ups, review transitions, runs with a
// scripted pass of work, and the outside events that move a waiting thread on.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Sql } from '../src/api/context';
import {
  createThread, followUp, recordingsArrived, renderFinished, runThread, transition, type PassOutcome, type Work,
} from '../src/api/threadLifecycle';
import { db, resetDb } from './helpers';

const sql = db() as unknown as Sql;
let cave: { id: string }, lhk: { id: string };
let abu: { id: string; display_name: string };

beforeAll(async () => {
  await resetDb();
  [cave] = await sql<{ id: string }[]>`SELECT id FROM projects WHERE key = 'CAVE'`;
  [lhk] = await sql<{ id: string }[]>`SELECT id FROM projects WHERE key = 'LHK'`;
  [abu] = await sql<{ id: string; display_name: string }[]>`SELECT id, display_name FROM users WHERE email = 'abu@example.com'`;
});
afterAll(() => sql.end());

const thread = async (id: string) =>
  (await sql<{ status: string; progress: number; wait_reason: string; checklist: { text: string; state: string }[] }[]>`
    SELECT status, progress, wait_reason, checklist FROM threads WHERE id = ${id}`)[0];
const events = async (id: string) => (await sql<{ kind: string; body: string }[]>`SELECT kind, body FROM thread_events WHERE thread_id = ${id} ORDER BY id`);
const start = async (projectId: string, type: Parameters<typeof createThread>[1]['type'], title = 'Some work') => {
  const t = await createThread(sql, { projectId, type, title, startedBy: { kind: 'user', user: abu } });
  if (!t.ok) throw new Error(t.message);
  return t;
};
const pass = (out: Partial<PassOutcome>): Work => async () => ({ status: 'ready_for_review', checklist: [], outcomes: [], ...out });

describe('starting a thread', () => {
  it('gives it the agent for its type and says who started it', async () => {
    const t = await start(lhk.id, 'script', 'Draft the storm');
    expect(t.ref).toMatch(/^LHK-\d+$/);
    const [row] = await sql`SELECT t.status, t.budget_usd::float8 AS budget, a.slug FROM threads t JOIN agent_definitions a ON a.id = t.agent_id WHERE t.id = ${t.id}`;
    expect(row).toMatchObject({ status: 'queued', slug: 'screenwriter' });
    expect((await events(t.id))[0].body).toBe('Abu started this thread.');
  });

  it('the project rules decide what may start, whoever asks', async () => {
    const music = await createThread(sql, { projectId: cave.id, type: 'music', title: 'Score', startedBy: { kind: 'coordinator', userId: abu.id } });
    expect(music).toMatchObject({ ok: false, code: 'music_not_enabled' });
    const video = await createThread(sql, { projectId: lhk.id, type: 'animation', title: 'Animate', startedBy: { kind: 'user', user: abu } });
    expect(video).toMatchObject({ ok: false, code: 'coming_soon' });
    expect((await createThread(sql, { projectId: lhk.id, type: 'music', title: 'Score', startedBy: { kind: 'user', user: abu } })).ok).toBe(true);
    // Research is open to every project, with source review on or off.
    expect((await createThread(sql, { projectId: lhk.id, type: 'research', title: 'Sources', startedBy: { kind: 'user', user: abu } })).ok).toBe(true);
  });

  it('names the threads it waits on by ref, in the same project only', async () => {
    const first = await start(lhk.id, 'script');
    const next = await createThread(sql, { projectId: lhk.id, type: 'voice', title: 'Voice it', dependsOn: [first.ref], startedBy: { kind: 'user', user: abu } });
    expect(next.ok).toBe(true);
    const bad = await createThread(sql, { projectId: lhk.id, type: 'voice', title: 'Voice it', dependsOn: ['CAVE-1'], startedBy: { kind: 'user', user: abu } });
    expect(bad).toMatchObject({ ok: false, code: 'bad_dependency' });
    const r = await runThread(sql, (next as { id: string }).id, pass({}));
    expect(r).toMatchObject({ ok: false, code: 'blocked' });
  });
});

describe('follow-ups and review', () => {
  it('a follow-up sends finished work back to work, from the thread or the project chat', async () => {
    const t = await start(lhk.id, 'script');
    await runThread(sql, t.id, pass({}));
    expect((await thread(t.id)).status).toBe('ready_for_review');
    await followUp(sql, t.id, { body: 'Shorter, please', userId: abu.id, via: 'project_chat' });
    expect((await thread(t.id)).status).toBe('queued');
    expect((await events(t.id)).at(-1)).toEqual({ kind: 'handoff', body: 'Shorter, please' });
  });

  it('only a thread ready for review is approved, and never with a decision open', async () => {
    const t = await start(lhk.id, 'script');
    expect(await transition(sql, t.id, 'approve', { user: abu })).toMatchObject({ ok: false, code: 'not_ready' });
    expect(await transition(sql, t.id, 'pause', { user: abu })).toEqual({ ok: true, status: 'idle' });
    expect((await thread(t.id)).wait_reason).toBe('Paused by Abu');
    expect(await transition(sql, t.id, 'resume', { user: abu })).toEqual({ ok: true, status: 'queued' });
    await runThread(sql, t.id, pass({}));
    await sql`INSERT INTO decisions (thread_id, question, options) VALUES (${t.id}, 'Which ending?', ${sql.json([{ label: 'A', consequence: 'a' }, { label: 'B', consequence: 'b' }] as never)})`;
    expect(await transition(sql, t.id, 'approve', { user: abu })).toMatchObject({ ok: false, code: 'pending_decisions' });
  });
});

describe('a run', () => {
  it('writes where the pass landed; the pass never sets a status itself', async () => {
    const t = await start(lhk.id, 'script');
    const seen: string[] = [];
    const r = await runThread(sql, t.id, async th => {
      seen.push((await thread(th.id)).status);
      return { status: 'failed', checklist: [{ text: 'Draft', state: 'doing' }], reason: 'The model did not answer.', outcomes: [] };
    });
    expect(r).toMatchObject({ ok: true, status: 'failed' });
    expect(seen).toEqual(['working']);
    expect(await thread(t.id)).toMatchObject({ status: 'failed', progress: 0, wait_reason: 'The model did not answer.', checklist: [{ text: 'Draft', state: 'doing' }] });
  });

  it('a pass that throws leaves the thread failed with the reason, not stuck working', async () => {
    const t = await start(lhk.id, 'script');
    const r = await runThread(sql, t.id, async () => { throw new Error('disk full'); });
    expect(r).toMatchObject({ ok: true, status: 'failed' });
    expect((await thread(t.id)).wait_reason).toBe('The run stopped: disk full');
  });

  it('refuses a resolved thread', async () => {
    const t = await start(lhk.id, 'script');
    await runThread(sql, t.id, pass({}));
    await transition(sql, t.id, 'approve', { user: abu });
    expect(await runThread(sql, t.id, pass({}))).toMatchObject({ ok: false, code: 'resolved' });
  });
});

describe('waiting on recordings', () => {
  const missing = async () => sql<{ line_id: string; source_ref: string }[]>`SELECT line_id, source_ref FROM missing_recitations(${cave.id})`;

  it('voice and localization threads wait for the recordings, and both move on once they are in', async () => {
    const lines = await missing();
    expect(lines.map(l => l.source_ref)).toEqual(['18:25', '18:26']);
    const asks: Work = pass({ checklist: [{ text: 'Voice the lines', state: 'done' }], recordings: lines.map(l => ({ lineId: l.line_id, ref: l.source_ref })) });
    const voice = await start(cave.id, 'voice', 'Voice scene 6');
    const dub = await start(cave.id, 'localization', 'Arabic dub');
    for (const t of [voice, dub]) {
      expect(await runThread(sql, t.id, asks)).toMatchObject({ ok: true, status: 'waiting_on_you' });
      expect(await thread(t.id)).toMatchObject({
        status: 'waiting_on_you', wait_reason: '2 recitation lines need a recording: 18:25 and 18:26.',
        checklist: [{ text: 'Voice the lines', state: 'done' }, { text: 'Ask for 18:25 and 18:26', state: 'doing' }],
      });
      expect((await events(t.id)).find(e => e.kind === 'flag')?.body).toMatch(/^This project takes recordings only for recitation\. 18:25 and 18:26 have no recording/);
    }
    // One recording in: still waiting.
    const [owner] = await sql<{ id: string }[]>`SELECT id FROM users WHERE email = 'abu@example.com'`;
    const record = (lineId: string) => sql`
      INSERT INTO assets (workspace_id, project_id, kind, role, status, line_id, license, license_credit, created_by)
      SELECT p.workspace_id, p.id, 'audio_recitation', 'recitation', 'selected', ${lineId}, 'user_recording', 'Recorded by Abu', ${owner.id}
      FROM projects p WHERE p.id = ${cave.id}`;
    await record(lines[0].line_id);
    await recordingsArrived(sql, cave.id);
    expect((await thread(dub.id)).status).toBe('waiting_on_you');
    await record(lines[1].line_id);
    await recordingsArrived(sql, cave.id);
    for (const t of [voice, dub]) {
      expect(await thread(t.id)).toMatchObject({ status: 'ready_for_review', progress: 100, wait_reason: '', checklist: [{ state: 'done' }, { text: 'Ask for 18:25 and 18:26', state: 'done' }] });
    }
  });
});

describe('a render a thread asked for', () => {
  it('puts the files on the thread when it finishes, or says why it failed', async () => {
    const t = await start(lhk.id, 'edit');
    await runThread(sql, t.id, pass({ status: 'working', checklist: [] }));
    await renderFinished(sql, t.id, { ok: true, body: 'Rendered 40 seconds.', assetIds: [] });
    expect(await thread(t.id)).toMatchObject({ status: 'ready_for_review', progress: 100, checklist: [{ state: 'done' }, { text: 'Render', state: 'done' }] });
    await renderFinished(sql, t.id, { ok: false, body: 'The render failed: no space left.', assetIds: [] });
    expect(await thread(t.id)).toMatchObject({ status: 'failed', wait_reason: 'The render failed: no space left.' });
  });

  it('a render that finishes before the run writes its outcome is not put back to working', async () => {
    const t = await start(lhk.id, 'edit');
    const fast: Work = async th => {
      await renderFinished(sql, th.id, { ok: true, body: 'Rendered 3 seconds.', assetIds: [] });
      return { status: 'working', checklist: [], outcomes: [] };
    };
    expect(await runThread(sql, t.id, fast)).toMatchObject({ ok: true, status: 'ready_for_review' });
    expect(await thread(t.id)).toMatchObject({ status: 'ready_for_review', progress: 100 });
  });
});
