// The Asset module, through its own interface: keeping a file with its provenance, choosing the one that plays,
// setting aside, and the one question every reader asks (which Asset plays for this line, scene, shot or project).
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { holdBack, keepAsset, playingAsset, selectAsset, setAside, setAsideFor, type KeepAsset } from '../src/api/assets';
import type { Sql } from '../src/api/context';
import { db, MemoryBucket, resetDb } from './helpers';

const sql = db() as unknown as Sql;
let ws: string, project: string, narration: string, recitation: string, scene: string, shot: string;

beforeAll(async () => {
  await resetDb();
  [{ id: project, workspace_id: ws }] = await sql<{ id: string; workspace_id: string }[]>`SELECT id, workspace_id FROM projects WHERE key = 'CAVE'`;
  const lineOf = async (kind: string) => (await sql<{ id: string }[]>`
    SELECT l.id FROM lines l JOIN scenes sc ON sc.id = l.scene_id JOIN current_scripts cs ON cs.id = sc.script_id
    WHERE cs.project_id = ${project} AND l.kind = ${kind} ORDER BY sc.number, l.ord LIMIT 1`)[0].id;
  narration = await lineOf('narration');
  [{ line_id: recitation }] = await sql<{ line_id: string }[]>`SELECT line_id FROM missing_recitations(${project}) LIMIT 1`;
  [{ id: scene }] = await sql<{ id: string }[]>`SELECT sc.id FROM scenes sc JOIN current_scripts cs ON cs.id = sc.script_id WHERE cs.project_id = ${project} LIMIT 1`;
  [{ id: shot }] = await sql<{ id: string }[]>`SELECT id FROM shots WHERE project_id = ${project} LIMIT 1`;
});
afterAll(() => sql.end());

const voice = (o: Partial<KeepAsset> = {}): KeepAsset => ({
  workspaceId: ws, projectId: project, kind: 'audio_voice', role: 'narration', mime: 'audio/mpeg', body: 'voice',
  owner: { lineId: narration }, provenance: { provider: 'stub' }, license: 'generated', status: 'candidate', ...o,
});
const statusOf = async (id: string) => (await sql<{ status: string }[]>`SELECT status FROM assets WHERE id = ${id}`)[0].status;
const playing = async (o: Parameters<typeof playingAsset>[1]) => (await sql<{ id: string }[]>`SELECT id FROM (${playingAsset(sql, o)}) p`)[0]?.id ?? null;

describe('keeping a file', () => {
  it('stores the bytes under the workspace, project and kind, and records where they came from', async () => {
    const media = new MemoryBucket();
    const kept = await keepAsset(sql, media, voice({ mime: 'audio/webm;codecs=opus', body: new Uint8Array([1, 2, 3]) }));
    expect(kept.key).toBe(`ws/${ws}/${project}/audio_voice/${kept.id}.webm`);
    expect(kept.bytes).toBe(3);
    expect(media.store.get(kept.key)?.type).toBe('audio/webm;codecs=opus');
    const [row] = await sql`SELECT r2_key, bytes::int, line_id, license, status, provenance FROM assets WHERE id = ${kept.id}`;
    expect(row).toMatchObject({ r2_key: kept.key, bytes: 3, line_id: narration, license: 'generated', status: 'candidate', provenance: { provider: 'stub' } });
  });

  it('moves a finished file into the library when the bucket can, and reads it in when it cannot', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'noor-assets-'));
    const file = path.join(dir, 'out.mp4');
    await fs.writeFile(file, 'mp4 bytes');
    const moved: string[] = [];
    const disk = Object.assign(new MemoryBucket(), { putFile: async (key: string, from: string) => { moved.push(`${from} -> ${key}`); } });
    const a = await keepAsset(sql, disk, { ...voice(), kind: 'render', role: 'render', mime: 'video/mp4', body: { file }, owner: {}, status: 'selected' });
    expect(a.bytes).toBe(9);
    expect(moved).toEqual([`${file} -> ${a.key}`]);
    const plain = new MemoryBucket();
    const b = await keepAsset(sql, plain, { ...voice(), kind: 'render', role: 'render', mime: 'video/mp4', body: { file }, owner: {}, status: 'selected' });
    expect(new TextDecoder().decode(plain.store.get(b.key)!.data)).toBe('mp4 bytes');
    // Renders have no line, scene or shot: both stay selected.
    expect([await statusOf(a.id), await statusOf(b.id)]).toEqual(['selected', 'selected']);
  });

  it('refuses a generated recitation where the project takes recordings only (the database holds it too)', async () => {
    const e = await keepAsset(sql, new MemoryBucket(), voice({ kind: 'audio_recitation', owner: { lineId: recitation } })).catch(err => err);
    expect(e).toBeInstanceOf(Error);
    expect(`${e.message} ${e.constraint_name ?? ''}`).toMatch(/recordings_only/);
    expect(await playing({ owner: 'line_id', id: recitation, kind: 'audio_recitation' })).toBeNull();
  });
});

describe('choosing the one that plays', () => {
  it('a newly kept selected Asset replaces the one that played; selectAsset switches back', async () => {
    const media = new MemoryBucket();
    const first = await keepAsset(sql, media, voice({ owner: { sceneId: scene }, kind: 'audio_sfx', role: 'ambience', status: 'selected' }));
    const second = await keepAsset(sql, media, voice({ owner: { sceneId: scene }, kind: 'audio_sfx', role: 'ambience', status: 'selected' }));
    expect([await statusOf(first.id), await statusOf(second.id)]).toEqual(['candidate', 'selected']);
    await selectAsset(sql, first.id);
    expect([await statusOf(first.id), await statusOf(second.id)]).toEqual(['selected', 'candidate']);
    expect(await playing({ owner: 'scene_id', id: scene, kind: 'audio_sfx' })).toBe(first.id);
  });

  it('plays the selected one, else the newest not set aside', async () => {
    const media = new MemoryBucket();
    // A moment apart, so "newest" is plain (the clock can give two quick inserts the same time).
    const img = async (n: number) => {
      await new Promise(r => setTimeout(r, 5));
      return keepAsset(sql, media, voice({ kind: 'image', role: 'keyframe', mime: 'image/png', body: `img${n}`, owner: { shotId: shot } }));
    };
    const a = await img(1);
    const b = await img(2);
    expect(await playing({ owner: 'shot_id', id: shot, kind: 'image' })).toBe(b.id);
    await setAside(sql, b.id);
    expect(await playing({ owner: 'shot_id', id: shot, kind: 'image' })).toBe(a.id);
    const c = await img(3);
    await selectAsset(sql, a.id);
    expect(await playing({ owner: 'shot_id', id: shot, kind: 'image' })).toBe(a.id);
    expect(await statusOf(c.id)).toBe('candidate');
  });

  it('plays a voice only in its language, and a recitation only when a person chose the recording', async () => {
    const media = new MemoryBucket();
    const en = await keepAsset(sql, media, voice({ language: 'en' }));
    await keepAsset(sql, media, voice({ language: 'ur' }));
    expect(await playing({ owner: 'line_id', id: narration, kind: 'audio_voice', language: 'en' })).toBe(en.id);

    const rec = await keepAsset(sql, media, voice({
      kind: 'audio_recitation', role: 'recitation', owner: { lineId: recitation }, license: 'user_recording', status: 'selected', language: 'ar',
    }));
    expect(await playing({ owner: 'line_id', id: recitation, kind: 'audio_recitation' })).toBe(rec.id);
    // A changed reference holds the recording back: it stays in the library but no longer plays.
    expect(await holdBack(sql, { lineId: recitation, kind: 'audio_recitation' })).toBe(1);
    expect(await statusOf(rec.id)).toBe('candidate');
    expect(await playing({ owner: 'line_id', id: recitation, kind: 'audio_recitation' })).toBeNull();
  });

  it('setAsideFor sets aside every Asset of a kind on a line and says how many', async () => {
    const n = await setAsideFor(sql, { lineId: narration, kind: 'audio_voice' });
    expect(n).toBeGreaterThanOrEqual(3);
    expect(await playing({ owner: 'line_id', id: narration, kind: 'audio_voice' })).toBeNull();
    expect(await setAsideFor(sql, { lineId: narration, kind: 'audio_voice' })).toBe(0);
  });
});
