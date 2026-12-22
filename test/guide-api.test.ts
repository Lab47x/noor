import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { GuideService } from '../src/server/guide';
import { staircaseGuide } from '../src/shared/guide';
import { api, db, makeEnv, resetDb } from './helpers';

const sql = db();
const scene = staircaseGuide();
let path: string;

beforeAll(async () => {
  await resetDb();
  const [project] = await sql<[{ id: string }]>`SELECT id FROM projects WHERE key = 'LHK'`;
  path = '/api/projects/' + project.id + '/guide';
});
afterAll(() => sql.end());

function service() {
  return {
    status: vi.fn<GuideService['status']>().mockResolvedValue({ ok: true, message: null }),
    preview: vi.fn<GuideService['preview']>().mockResolvedValue(new Uint8Array([80, 78, 71])),
    render: vi.fn<GuideService['render']>().mockRejectedValue(new Error('private diagnostic')),
    close: vi.fn<GuideService['close']>(),
  };
}

describe('motion guide API', () => {
  it('limits availability to project members and rehearsal work to editors', async () => {
    const guide = service();
    const env = makeEnv({ GUIDE: guide });
    const viewer = 'maryam@example.com', outsider = 'hana@example.com';
    expect((await api(env, 'GET', path, undefined, outsider)).status).toBe(404);
    expect(guide.status).not.toHaveBeenCalled();
    expect((await api(env, 'GET', path, undefined, viewer)).data).toEqual({ ok: true, message: null });
    for (const user of [viewer, outsider]) {
      const denied = user === viewer ? 403 : 404;
      expect((await api(env, 'POST', path + '/preview', { scene, frame: 1 }, user)).status).toBe(denied);
      expect((await api(env, 'POST', path + '/render', { scene }, user)).status).toBe(denied);
    }
    expect(guide.preview).not.toHaveBeenCalled();
    expect(guide.render).not.toHaveBeenCalled();
  });

  it('rejects oversized or malformed scenes and invalid frames before launching a process', async () => {
    const guide = service();
    const env = makeEnv({ GUIDE: guide });
    for (const body of [{ scene, frame: 120 }, { scene, frame: -1 }, { scene: { ...scene, bin: 'other.exe' }, frame: 0 }]) {
      expect((await api(env, 'POST', path + '/preview', body)).status).toBe(422);
    }
    expect((await api(env, 'POST', path + '/render', { scene: 'x'.repeat(2 * 1024 * 1024) })).status).toBe(413);
    expect(guide.preview).not.toHaveBeenCalled();
    expect(guide.render).not.toHaveBeenCalled();
  });

  it('reports an absent helper and redacts internal encoder errors', async () => {
    expect((await api(makeEnv(), 'GET', path)).data.ok).toBe(false);
    expect((await api(makeEnv(), 'POST', path + '/preview', { scene, frame: 0 })).status).toBe(501);
    const result = await api(makeEnv({ GUIDE: service() }), 'POST', path + '/render', { scene });
    expect(result.status).toBe(422);
    expect(result.data.error).not.toContain('private diagnostic');
  });

  it('returns a private preview and cleans an exported guide without adding it to the library', async () => {
    const guide = service();
    const env = makeEnv({ GUIDE: guide });
    const put = vi.spyOn(env.MEDIA, 'put');
    const image = await api(env, 'POST', path + '/preview', { scene, frame: 72 });
    expect(image.status).toBe(200);
    expect(image.headers.get('content-type')).toBe('image/png');
    expect(image.headers.get('cache-control')).toBe('no-store');
    expect(guide.preview.mock.calls[0][1]).toBe(72);
    const dir = await mkdtemp(join(tmpdir(), 'noor-test-guide-'));
    try {
      const mp4 = join(dir, 'test.mp4');
      await writeFile(mp4, 'fixture');
      const cleanup = vi.fn(async () => {});
      guide.render.mockResolvedValueOnce({ mp4, cleanup });
      const video = await api(env, 'POST', path + '/render', { scene });
      expect(video.status).toBe(200);
      expect(video.headers.get('content-type')).toBe('video/mp4');
      expect(video.headers.get('content-disposition')).toContain('attachment');
      expect(video.data).toBe('fixture');
      expect(cleanup).toHaveBeenCalledOnce();
      expect(put).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
