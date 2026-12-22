import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GuideService } from '../src/server/guide';
import type { Sql } from '../src/api/context';
import { cameraGuide, defaultGuide, type ShotGuideSheet } from '../src/shared/shotGuide';
import { api, db, makeEnv, MemoryBucket, resetDb } from './helpers';

const sql = db() as Sql;
const temp = await mkdtemp(join(tmpdir(), 'noor-guide-save-'));
const mp4 = join(temp, 'saved.mp4');
const cleanup = vi.fn(async () => {});
const guide: GuideService = {
  status: vi.fn(async () => ({ ok: true, message: null })),
  preview: vi.fn(), close: vi.fn(),
  render: vi.fn(async () => ({ mp4, cleanup })),
};
const media = new MemoryBucket();
const env = makeEnv({ SQL: sql, MEDIA: media, GUIDE: guide });
let shot: string, other: string, url: string, project: string;

beforeAll(async () => {
  await resetDb();
  await writeFile(mp4, 'guide-fixture');
  const rows = await sql<{ id: string; project_id: string }[]>`
    SELECT sh.id, sh.project_id FROM shots sh JOIN projects p ON p.id = sh.project_id
    WHERE p.key = 'LHK' ORDER BY sh.number`;
  [shot, other] = rows.map(r => r.id);
  project = '/api/projects/' + rows[0].project_id;
  url = project + '/guide/shots/' + shot;
});
afterAll(async () => { await sql.end(); await rm(temp, { recursive: true, force: true }); });
beforeEach(async () => {
  vi.clearAllMocks();
  media.store.clear();
  await writeFile(mp4, 'guide-fixture');
  await sql`DELETE FROM shot_guide_revisions WHERE shot_id = ${shot}`;
  await sql`DELETE FROM film_timing_revisions WHERE script_id = (SELECT sc.script_id FROM scenes sc JOIN shots sh ON sh.scene_id = sc.id WHERE sh.id = ${shot})`;
});

async function read(): Promise<ShotGuideSheet> {
  const res = await api(env, 'GET', url);
  expect(res.status).toBe(200);
  return res.data;
}

function request(sheet: ShotGuideSheet) {
  return { settings: defaultGuide(sheet), source_hash: sheet.source_hash, expected_revision: sheet.versions[0]?.id ?? null };
}

function approval(sheet: ShotGuideSheet) {
  return { revision: sheet.versions[0].id, source_hash: sheet.source_hash, media_hash: sheet.versions[0].media_hash };
}

describe('shot-bound rehearsals', () => {
  it('uses the actual shot length, project aspect and cut rate without inheriting another shot', async () => {
    const sheet = await read();
    expect(sheet.fps).toBe(30);
    for (const aspect of ['16:9', '9:16', '1:1', '4:5', '21:9']) {
      const scene = cameraGuide({ aspect, fps: 24, frames: 20 }, { ...defaultGuide(sheet), startFrame: 4 });
      expect(scene.camera.map(k => k.frame)).toEqual([0, 4, 19]);
      const [w, h] = aspect.split(':').map(Number);
      expect(scene.width / scene.height).toBeCloseTo(w / h);
      expect(scene.frames).toBe(20);
    }
    const data = request(sheet);
    expect((await api(env, 'GET', url, undefined, 'hana@example.com')).status).toBe(404);
    expect((await api(env, 'POST', url, data, 'maryam@example.com')).status).toBe(403);
    expect((await api(env, 'POST', url.replace(shot, other), data)).status).toBe(409);
    expect((await api(env, 'POST', url, { ...data, settings: { ...data.settings, startFrame: sheet.frames } })).status).toBe(422);
    expect((await api(env, 'POST', url, { ...data, approved: true })).status).toBe(422);
    expect(guide.render).not.toHaveBeenCalled();
  });

  it('keeps the exact clip after reopening without a helper, isolates history and logs one approval', async () => {
    const before = await read();
    const saved = await api(env, 'POST', url, request(before));
    expect(saved.status).toBe(201);
    expect(cleanup).toHaveBeenCalledOnce();
    const after = await read();
    const payload = approval(after);
    expect(after.versions[0]).toMatchObject({ id: saved.data.id, version: 1, approved_at: null });
    expect((await api(env, 'POST', url, request(before))).status).toBe(409);
    const body = { revision: payload.revision };
    expect((await api(env, 'POST', url.replace(shot, other) + '/clip', body)).status).toBe(404);
    const reopened = await api(makeEnv({ SQL: sql, MEDIA: media }), 'POST', url + '/clip', body);
    expect(reopened.data).toBe('guide-fixture');
    expect(guide.render).toHaveBeenCalledOnce();
    expect((await api(env, 'POST', url + '/approve', payload, 'maryam@example.com')).status).toBe(403);
    expect((await api(env, 'POST', url + '/approve', { ...payload, media_hash: '0'.repeat(64) })).status).toBe(409);
    expect((await api(env, 'POST', url + '/approve', payload)).status).toBe(200);
    expect((await api(env, 'POST', url + '/approve', payload)).data.code).toBe('already_approved');
    expect((await read()).versions[0].approved_at).toBeTruthy();
    const [row] = await sql`SELECT sh.clip_asset_id, r.scene, r.source, a.approved_by FROM shots sh
      JOIN shot_guide_revisions r ON r.shot_id = sh.id JOIN shot_guide_approvals a ON a.revision_id = r.id WHERE sh.id = ${shot}`;
    expect(row.clip_asset_id).toBeNull();
    expect(row.approved_by).toBeTruthy();
    expect(row.scene).toMatchObject({ frames: before.frames, fps: before.fps });
    expect(await sql`SELECT id FROM assets WHERE kind = 'video' AND shot_id = ${shot}`).toHaveLength(0);
  });

  it('preserves the approved file through revisions and refuses a stale shot, cut or changed clip', async () => {
    expect((await api(env, 'POST', url, request(await read()))).status).toBe(201);
    const first = await read();
    expect((await api(env, 'POST', url + '/approve', approval(first))).status).toBe(200);
    const edit = request(first);
    edit.settings.lensMm = 61;
    await writeFile(mp4, 'second-fixture');
    expect((await api(env, 'POST', url, edit)).status).toBe(201);
    const second = await read();
    expect(second.versions[0].version).toBe(2);
    expect(second.versions[0].approved_at).toBeNull();
    expect(second.versions[1].approved_at).toBeTruthy();
    expect((await api(env, 'POST', url + '/approve', approval(first))).data.code).toBe('stale_guide');
    expect((await api(env, 'POST', url + '/clip', { revision: first.versions[0].id })).data).toBe('guide-fixture');
    const key = [...media.store.keys()].find(k => k.includes(second.versions[0].id))!;
    await media.put(key, 'unexpected');
    expect((await api(env, 'POST', url + '/approve', approval(second))).data.code).toBe('guide_changed');
    expect((await api(env, 'POST', url + '/clip', { revision: second.versions[0].id })).data.code).toBe('guide_changed');
    await media.put(key, 'second-fixture');
    await sql`UPDATE shots SET description = 'New staging' WHERE id = ${shot}`;
    expect((await api(env, 'POST', url + '/approve', approval(second))).data.code).toBe('stale_guide');
    const current = await read();
    const cut = (await api(env, 'GET', project + '/timing')).data;
    expect((await api(env, 'POST', project + '/timing', {
      script_id: cut.script_id, fps: 24, expected_revision: null,
      shots: cut.shots.map((s: { id: string }) => ({ id: s.id, frames: s.id === shot ? 20 : 240 })),
    })).status).toBe(201);
    expect((await api(env, 'POST', url, request(current))).data.code).toBe('stale_guide');
    expect(await read()).toMatchObject({ fps: 24, frames: 20 });
    expect((await api(env, 'POST', url + '/approve', approval(await read()))).data.code).toBe('stale_guide');
  });

  it('discards a late encode if the shot changed and leaves no partial version on failure', async () => {
    const before = await read();
    vi.mocked(guide.render).mockImplementationOnce(async () => {
      await sql`UPDATE shots SET prompt = 'New shot intent' WHERE id = ${shot}`;
      return { mp4, cleanup };
    });
    const writes = media.store.size;
    expect((await api(env, 'POST', url, request(before))).data.code).toBe('stale_guide');
    vi.mocked(guide.render).mockRejectedValueOnce(new Error('private failure'));
    expect((await api(env, 'POST', url, request(await read()))).status).toBe(422);
    vi.spyOn(media, 'put').mockRejectedValueOnce(new Error('private path'));
    const write = await api(env, 'POST', url, request(await read()));
    expect(write.status).toBe(422);
    expect(write.data.error).not.toContain('private path');
    expect(media.store.size).toBe(writes);
    expect((await read()).versions).toEqual(before.versions);
  });

  it('can reuse a matching rehearsal after reimport without transferring approval or encoding again', async () => {
    const { data: { id } } = await api(env, 'POST', '/api/workspaces/tidewater/projects',
      { key: 'GDHR', name: 'Guide continuity', mode: 'stills_audio' });
    const base = '/api/projects/' + id;
    async function script(text: string) {
      expect((await api(env, 'POST', base + '/script/import', { text, mode: 'layout' })).status).toBe(201);
      const { data: scenes } = await api(env, 'GET', base + '/storyboard');
      return base + '/guide/shots/' + scenes.at(-1).shots[0].id;
    }
    const first = await script('## Garden\nA flower opens.');
    const a = (await api(env, 'GET', first)).data;
    expect((await api(env, 'POST', first, request(a))).status).toBe(201);
    const original = (await api(env, 'GET', first)).data;
    expect((await api(env, 'POST', first + '/approve', approval(original))).status).toBe(200);
    const second = await script('## Hill\nThe sun rises.\n\n## Garden\nA flower opens.');
    expect(second).not.toBe(first);
    const b = (await api(env, 'GET', second)).data;
    expect(b.versions[0].id).toBe(original.versions[0].id);
    expect(b.source_hash).not.toBe(a.source_hash);
    expect((await api(env, 'POST', second + '/approve', approval(b))).data.code).toBe('stale_guide');
    expect((await api(env, 'POST', second, request(b))).status).toBe(201);
    expect(guide.render).toHaveBeenCalledOnce();
    const current = (await api(env, 'GET', second)).data;
    expect(current.versions[0]).toMatchObject({ version: 2, approved_at: null, media_hash: b.versions[0].media_hash });
    expect(current.versions[1].approved_at).toBeTruthy();
  });
});
