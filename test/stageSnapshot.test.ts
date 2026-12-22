import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Sql } from '../src/api/context';
import { checkStageMedia, readStageSnapshots } from '../src/api/stageSnapshot';
import { defaultGuide } from '../src/shared/shotGuide';
import { api, db, makeEnv, MemoryBucket, resetDb } from './helpers';

const sql = db() as Sql;
let project: string, script: string;
const read = () => sql.begin('isolation level repeatable read, read only', tx => readStageSnapshots(tx, project));

beforeEach(async () => {
  await resetDb();
  const [p] = await sql`SELECT p.id, s.id AS script FROM projects p JOIN current_scripts s ON s.project_id = p.id WHERE p.key = 'LHK'`;
  project = p.id;
  script = p.script;
});
afterAll(async () => { await sql.end(); });

async function ready() {
  await sql`UPDATE scripts SET status = 'locked', locked_by_user_id = (SELECT id FROM users WHERE email = 'abu@example.com')
    WHERE id = ${script}`;
  await sql`INSERT INTO shots (project_id, scene_id, number, description)
    SELECT ${project}, id, '2.1', 'The stairwell' FROM scenes WHERE script_id = ${script} AND number = 2`;
  await sql`INSERT INTO assets (workspace_id, project_id, kind, r2_key, mime_type, shot_id, license, status, provenance)
    SELECT p.workspace_id, p.id, 'image', 'private/' || sh.id, 'image/svg+xml', sh.id, 'generated', 'selected', '{"stub":true}'
    FROM projects p JOIN current_shots sh ON sh.project_id = p.id WHERE p.id = ${project}`;
  await sql`UPDATE shots SET keyframe_asset_id = a.id FROM assets a WHERE shots.id = a.shot_id AND shots.project_id = ${project}`;
  return read();
}

describe('evidence for storyboard and prototype approvals', () => {
  it('reports a missing script without inheriting old shots or creating a cut', async () => {
    await sql`UPDATE scripts SET status = 'superseded' WHERE project_id = ${project}`;
    const inputs = await read();
    expect(inputs.storyboard.snapshot).toMatchObject({ script_id: null, script: null, version: null, shots: [] });
    expect(inputs.storyboard.blockers.join(' ')).toContain('script');
    expect(inputs.prototype.snapshot.timeline).toBeNull();
    expect(inputs.prototype.blockers.join(' ')).toContain('playable');
  });

  it('requires the current locked script and a deliberate pick in every scene, even when playback has a fallback', async () => {
    const incomplete = await read();
    expect(incomplete.storyboard.blockers.join(' ')).toMatch(/Approve the current script.*scene 2.*keyframe/);
    const approved = await ready();
    expect(approved.storyboard.blockers).toEqual([]);
    expect(approved.prototype.blockers).toEqual([]);
    expect(approved.storyboard.warnings.join(' ')).toContain('Placeholder artwork');
    expect(approved.prototype.warnings.join(' ')).toContain('missing audio');
    expect(approved.prototype.snapshot.timeline?.review_key).toMatch(/^[0-9a-f]{64}$/);
    expect(approved.storyboard.snapshot.timeline).toBeNull();
    expect(approved.storyboard.snapshot.shots.map(s => s.number)).toEqual(['1.1', '1.2', '2.1']);
    expect(approved.storyboard.snapshot.shots.every(s => s.placeholder && s.asset_id)).toBe(true);
    expect(approved.storyboard.snapshot.script?.scenes?.[0].lines?.[0].text).toMatch(/night the storm/);
    expect(JSON.stringify(approved)).not.toContain('private/');
    expect(await read()).toEqual(approved);
    await sql`UPDATE shots SET keyframe_asset_id = NULL WHERE number = '1.1' AND project_id = ${project}`;
    const fallback = await read();
    expect(fallback.prototype.snapshot.timeline?.scenes[0].shots[0].asset_id).toBeTruthy();
    expect(fallback.storyboard.blockers).toEqual(['Pick a keyframe for shot 1.1.']);
    expect(fallback.prototype.blockers).toEqual(fallback.storyboard.blockers);
    await sql`INSERT INTO scripts (project_id, version) VALUES (${project}, 3)`;
    expect((await read()).storyboard.snapshot.shots).toEqual([]);
  });

  it('ignores unused takes and project housekeeping, tracks visual direction and actual pick identity', async () => {
    let previous = await ready();
    await sql`UPDATE projects SET budget_usd = 1000 WHERE id = ${project}`;
    await sql`INSERT INTO assets (workspace_id, project_id, kind, r2_key, shot_id, license)
      SELECT workspace_id, project_id, 'image', 'extra.png', shot_id, 'generated' FROM assets WHERE project_id = ${project}`;
    expect(await read()).toEqual(previous);
    const changed = async () => {
      const current = await read();
      expect(current.storyboard.key).not.toBe(previous.storyboard.key);
      expect(current.prototype.key).not.toBe(previous.prototype.key);
      previous = current;
    };
    await sql`UPDATE assets SET r2_key = 'replacement.png' WHERE project_id = ${project} AND status = 'selected'`;
    await changed();
    await sql`UPDATE characters SET wardrobe = ARRAY['blue coat'] WHERE id = ${previous.storyboard.snapshot.cast[0].id}`;
    await changed();
    await sql`UPDATE styles SET palette = ARRAY['#ffffff'] WHERE id = ${previous.storyboard.snapshot.style!.id}`;
    await changed();
    await sql`UPDATE projects SET rule_overrides = '{"custom":["No text on screen"]}' WHERE id = ${project}`;
    await changed();
    await sql`INSERT INTO coordinator_messages (project_id, author_kind, author_user_id, body, pinned_at)
      SELECT ${project}, 'user', id, 'Frame against the sky', now() FROM users WHERE email = 'abu@example.com'`;
    await changed();
    expect(previous.storyboard.snapshot.directions).toContain('Frame against the sky');
    await sql`UPDATE shots SET prompt = 'New framing' WHERE project_id = ${project}`;
    await changed();
    expect(previous.storyboard.warnings.join(' ')).toContain('Check the pick');
  });

  it('isolates actual audio, changes to levels and timing conflicts to the prototype', async () => {
    const first = await ready();
    const [audio] = await sql`INSERT INTO assets (workspace_id, project_id, kind, duration_ms, r2_key, line_id, license, provenance)
      SELECT p.workspace_id, p.id, 'audio_voice', 2000, 'voice.wav', l.id, 'generated', '{"stub":true}'
      FROM projects p JOIN scenes s ON s.script_id = ${script} JOIN lines l ON l.scene_id = s.id
      WHERE p.id = ${project} AND s.number = 1 AND l.ord = 1 RETURNING id`;
    const voiced = await read();
    expect(voiced.storyboard).toEqual(first.storyboard);
    expect(voiced.prototype.key).not.toBe(first.prototype.key);
    expect(voiced.prototype.snapshot.assets.some(a => a.id === audio.id && a.placeholder)).toBe(true);
    expect(voiced.prototype.snapshot.timeline?.scenes[0].lines[0].asset_id).toBe(audio.id);
    await sql`INSERT INTO timelines (project_id, language, levels) VALUES (${project}, 'en', '{"narration":-6}')
      ON CONFLICT (project_id, language) DO UPDATE SET levels = excluded.levels`;
    const mixed = await read();
    expect(mixed.storyboard).toEqual(first.storyboard);
    expect(mixed.prototype.key).not.toBe(voiced.prototype.key);
    await sql`INSERT INTO film_timing_revisions (script_id, version, fps, shots)
      VALUES (${script}, 1, 30, '[{"id":"obsolete","frames":30}]')`;
    const conflict = await read();
    expect(conflict.storyboard).toEqual(first.storyboard);
    expect(conflict.prototype.blockers.join(' ')).toContain('save timing');
  });

  it('preflights the selected artwork and audible tracks without probing unused references or reading whole files', async () => {
    await ready();
    const bucket = new MemoryBucket();
    const get = vi.spyOn(bucket, 'get');
    await sql`WITH ref AS (
      INSERT INTO assets (workspace_id, kind, r2_key, license)
      SELECT workspace_id, 'image', 'unused.jpg', 'generated' FROM projects WHERE id = ${project} RETURNING id
    ) UPDATE styles SET reference_asset_ids = ARRAY[ref.id] FROM ref
      WHERE styles.id = (SELECT style_id FROM projects WHERE id = ${project})`;
    await sql`INSERT INTO assets (workspace_id, project_id, kind, r2_key, bytes, license, status)
      SELECT workspace_id, id, 'audio_music', 'track.wav', 5, 'generated', 'selected' FROM projects WHERE id = ${project}`;
    const { storyboard, prototype } = await read();
    const board = storyboard.snapshot;
    const cut = prototype.snapshot;
    expect(await checkStageMedia(sql, undefined, board)).toEqual([]);
    expect(await checkStageMedia(sql, bucket, board)).toHaveLength(3);
    expect(get).toHaveBeenCalledTimes(3);
    for (const shot of board.shots) await bucket.put('private/' + shot.id, 'image');
    expect(await checkStageMedia(sql, bucket, board)).toEqual([]);
    expect((await checkStageMedia(sql, bucket, cut)).join(' ')).toMatch(/music track/);
    await bucket.put('track.wav', 'bad');
    expect(await checkStageMedia(sql, bucket, cut)).toHaveLength(1);
    await bucket.put('track.wav', 'sound');
    expect(await checkStageMedia(sql, bucket, cut)).toEqual([]);
    expect(get).toHaveBeenCalledWith('track.wav', { range: { offset: 0, length: 1 } });
    expect(get.mock.calls.some(([key]) => key === 'unused.jpg')).toBe(false);
    await bucket.put('private/' + board.shots[1].id, '');
    const missing = await checkStageMedia(sql, bucket, cut);
    expect(missing).toHaveLength(1);
    expect(missing[0]).toContain('shot 1.2');
    expect(missing[0]).not.toContain('private/');
  });

  it('keeps an approved native rehearsal across unapproved drafts and drops it after a framing change', async () => {
    const before = await ready();
    const shot = before.storyboard.snapshot.shots[0];
    const url = `/api/projects/${project}/guide/shots/${shot.id}`;
    const env = makeEnv({ SQL: sql, GUIDE: {
      status: vi.fn(), preview: vi.fn(), close: vi.fn(),
      render: vi.fn(async () => ({ mp4: 'package.json', cleanup: vi.fn() })),
    } });
    const { data: sheet } = await api(env, 'GET', url);
    const settings = defaultGuide(sheet);
    const request = { settings, source_hash: sheet.source_hash, expected_revision: null };
    expect((await api(env, 'POST', url, request)).status).toBe(201);
    expect(await read()).toEqual(before);
    const { id, media_hash, source_hash } = (await api(env, 'GET', url)).data.versions[0];
    expect((await api(env, 'POST', url + '/approve', { revision: id, media_hash, source_hash })).status).toBe(200);
    const signed = await read();
    expect(signed.storyboard).toEqual(before.storyboard);
    expect(signed.prototype.snapshot.guides).toMatchObject([{ id, media_hash, settings }]);
    expect((await api(env, 'POST', url, { ...request, expected_revision: id, settings: { ...settings, lensMm: 50 } })).status).toBe(201);
    expect(await read()).toEqual(signed);
    await sql`UPDATE shots SET camera = '{"move":"pull"}' WHERE id = ${shot.id}`;
    const revised = await read();
    expect(revised.prototype.snapshot.guides).toEqual([]);
    expect(revised.prototype.warnings.join(' ')).toContain('earlier camera guide');
  });
});
