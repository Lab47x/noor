// The story clock (shared/timeline.ts): one pace, one set of timing rules and one frame table, read by the script
// breakdown, the timeline, the render plan, image jobs and the placeholder voice. The Script tab and the storyboard
// show lengths from the timeline, so they agree with Play scene once lines are voiced.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { keepAsset } from '../src/api/assets';
import type { Sql } from '../src/api/context';
import { buildTimeline } from '../src/api/timeline';
import { TIMING, WORDS_PER_MINUTE, estimateLineMs, frameFor, readingMs, speechMs } from '../src/shared/timeline';
import { api, db, makeEnv, MemoryBucket, resetDb } from './helpers';

describe('the story clock', () => {
  it('estimates a line before it has a voice or a recording', () => {
    const twelve = 'one two three four five six seven eight nine ten eleven twelve';
    expect(speechMs(twelve)).toBe(Math.round((12 / WORDS_PER_MINUTE) * 60_000));
    expect(estimateLineMs('narration', twelve)).toBe(speechMs(twelve));
    expect(estimateLineMs('dialogue', 'Yes.')).toBe(TIMING.minSpeech);
    expect(estimateLineMs('recitation', '')).toBe(TIMING.recitationFallback);
    expect(estimateLineMs('sfx_cue', 'thunder rolls over the bay')).toBe(0);
    expect(readingMs('Two words')).toBe(TIMING.minReading);
  });

  it('has one frame table: the render frame and the size images are drawn at', () => {
    expect(frameFor('1:1')).toEqual({ render: { width: 1080, height: 1080 }, draw: { width: 1440, height: 1440 } });
    expect(frameFor('9:16').render).toEqual({ width: 1080, height: 1920 });
    expect(frameFor('not-a-ratio')).toEqual(frameFor('16:9'));
  });
});

describe('lengths the person sees', () => {
  const env = makeEnv();
  const sql = db() as unknown as Sql;
  let lhk: { id: string; workspace_id: string };
  beforeAll(async () => {
    await resetDb();
    [lhk] = await sql<{ id: string; workspace_id: string }[]>`SELECT id, workspace_id FROM projects WHERE key = 'LHK'`;
  });
  afterAll(() => sql.end());

  it('the Script tab and the storyboard follow the timeline, and grow when a line is voiced long', async () => {
    const before = await api(env, 'GET', `/api/projects/${lhk.id}/script`);
    const tl = await buildTimeline(sql, lhk.id, { language: before.data.script.language });
    const scene = before.data.scenes[0];
    expect(scene.duration_ms).toBe(tl!.scenes[0].duration_ms);
    const board = await api(env, 'GET', `/api/projects/${lhk.id}/storyboard`);
    expect(board.data[0].shots.map((s: any) => s.duration_ms)).toEqual(tl!.scenes[0].shots.map(s => s.duration_ms));

    // Voice the scene's first narration line at a minute: the scene and its shot get longer by the difference.
    const line = scene.lines.find((l: any) => l.kind === 'narration' && l.text.trim());
    const estimated = tl!.scenes[0].lines.find(l => l.id === line.id)!.duration_ms;
    await keepAsset(sql, new MemoryBucket(), {
      workspaceId: lhk.workspace_id, projectId: lhk.id, kind: 'audio_voice', role: 'narration', mime: 'audio/mpeg', body: 'x',
      durationMs: 60_000, owner: { lineId: line.id }, provenance: {}, license: 'generated', status: 'candidate',
    });
    const after = await api(env, 'GET', `/api/projects/${lhk.id}/script`);
    expect(after.data.scenes[0].duration_ms - scene.duration_ms).toBe(60_000 - estimated);
    const boardAfter = await api(env, 'GET', `/api/projects/${lhk.id}/storyboard`);
    const total = (b: any) => b.data[0].shots.reduce((n: number, s: any) => n + s.duration_ms, 0);
    expect(total(boardAfter) - total(board)).toBe(60_000 - estimated);
  });
});
