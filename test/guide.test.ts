import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { guideInput, NativeGuide } from '../src/server/guide';
import { GuideSceneSchema, staircaseGuide, type GuideScene } from '../src/shared/guide';

const binary = resolve(process.env.NOOR_GUIDE || 'vendor/guide/noor-guide' + (process.platform === 'win32' ? '.exe' : ''));
const ffprobe = process.env.NOOR_FFPROBE || 'ffprobe';
const ffmpeg = process.env.NOOR_FFMPEG || 'ffmpeg';
const scene = staircaseGuide();
const stride = scene.width * scene.height * 3;

describe('rehearsal contract', () => {
  it('preserves unrelated tracks when directing a camera change', () => {
    const revised = staircaseGuide({ followFrame: 72, lensMm: 49 });
    expect(revised.objects).toEqual(scene.objects);
    expect(revised.camera[1]).toMatchObject({ frame: 72, lensMm: 49 });
    expect(revised.objects.find(o => o.id === 'lantern')?.parent).toBe('hand');
    expect(staircaseGuide({ frames: 1 }).camera).toHaveLength(1);
  });

  it('rejects cycles, paths, non-finite coordinates, invalid ranges and future versions', () => {
    const a = scene.objects[0], b = scene.objects[1];
    const bad = [
      { version: 2 }, { objects: [{ ...a, parent: b.id }, { ...b, parent: a.id }] },
      { objects: [{ ...a, path: '/input.mp4' }] }, { objects: [{ ...a, size: [1, NaN, 1] }] },
      { width: 401 }, { markers: [{ frame: 120, label: 'out' }] },
      { camera: [scene.camera[0], scene.camera[0]] }, { camera: [{ ...scene.camera[0], lensMm: Infinity }] },
    ];
    for (const patch of bad) expect(GuideSceneSchema.safeParse({ ...scene, ...patch }).success).toBe(false);
    expect(() => guideInput(scene, 0, 121)).toThrow();
    expect(() => guideInput(scene, 1.5, 1)).toThrow();
  });

  it('reports a missing executable without blocking the rest of Noor', async () => {
    const svc = new NativeGuide(binary + '.missing');
    expect(await svc.status()).toMatchObject({ ok: false });
    await expect(svc.preview(scene, 0)).rejects.toThrow(/unavailable/);
    svc.close();
  });
});

describe.skipIf(!existsSync(binary))('native motion guide', () => {
  function raw(s: GuideScene, frame: number, count = 1) {
    return execFileSync(binary, [], { input: guideInput(s, frame, count), maxBuffer: (stride + 64) * count,
      stdio: ['pipe', 'pipe', 'pipe'], timeout: 15_000 });
  }

  it('matches sequential playback byte-for-byte on a direct seek to frame 72', () => {
    const shot = raw(scene, 0, scene.frames);
    expect(shot.byteLength).toBe(120 * stride);
    expect(shot.subarray(72 * stride, 73 * stride).equals(raw(scene, 72))).toBe(true);
  });

  it('occludes the lantern behind the near rail, then reveals it during the follow', () => {
    const hidden = { ...scene, objects: scene.objects.map(o => o.id === 'lantern' ? { ...o, color: '#000000' } : o) };
    function visiblePixels(frame: number) {
      const a = raw(scene, frame), b = raw(hidden, frame);
      let pixels = 0;
      for (let i = 0; i < a.length; i += 3) if (a[i] !== b[i]) pixels++;
      return pixels;
    }
    expect(visiblePixels(0)).toBeLessThan(120);
    expect(visiblePixels(72)).toBeGreaterThan(300);
  });

  it('holds a camera then cuts when directed', () => {
    const locked = { ...scene, objects: scene.objects.filter(o => o.fixed),
      camera: [scene.camera[0], { ...scene.camera[2], frame: 72, lensMm: 55 }] };
    const first = raw(locked, 0);
    expect(first.equals(raw(locked, 71))).toBe(true);
    expect(first.equals(raw(locked, 72))).toBe(false);
  });

  it('rejects malformed numeric transport before emitting pixels', () => {
    const good = guideInput(scene, 0, 1);
    for (const input of ['2', '1 1920 1920', good + 'extra', good.slice(0, -20)]) {
      const result = spawnSync(binary, [], { input, timeout: 3000 });
      expect(result.status).toBe(2);
      expect(result.stdout.length).toBe(0);
    }
  });

  it('returns bounded PNG previews, keeps cache entries private and supports shutdown', async () => {
    const svc = new NativeGuide(binary);
    expect((await svc.status()).ok).toBe(true);
    const image = await svc.preview(scene, 72);
    expect(Buffer.from(image).readUInt32BE(16)).toBe(640);
    image[0] = 0;
    const cached = await svc.preview(scene, 72);
    expect(cached[0]).toBe(137);
    const changed = await svc.preview(staircaseGuide({ lensMm: 24 }), 72);
    expect(Buffer.from(changed).equals(cached)).toBe(false);
    const controller = new AbortController();
    const pending = svc.preview(scene, 71, controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow();
    svc.close();
    await expect(svc.preview(scene, 72)).rejects.toThrow();
  });

  const canEncode = spawnSync(ffmpeg, ['-version']).status === 0;
  it.skipIf(!canEncode)('decodes to exactly 120 silent frames at 24 fps and cleans temporary files', async () => {
    const svc = new NativeGuide(binary);
    const out = await svc.render(scene);
    try {
      if (spawnSync(ffprobe, ['-version']).status === 0) {
        const result = JSON.parse(execFileSync(ffprobe, ['-v', 'error', '-count_frames', '-show_streams',
          '-of', 'json', out.mp4], { encoding: 'utf8' }));
        expect(result.streams).toHaveLength(1);
        expect(result.streams[0]).toMatchObject({ codec_type: 'video', width: 640, height: 360,
          nb_read_frames: '120', avg_frame_rate: '24/1', r_frame_rate: '24/1' });
      } else {
        // Packaged Noor ships FFmpeg without ffprobe. Decode using that binary alone.
        const result = spawnSync(ffmpeg, ['-hide_banner', '-nostdin', '-i', out.mp4, '-progress', 'pipe:1',
          '-f', 'null', '-'], { encoding: 'utf8', timeout: 10_000 });
        expect(result.status).toBe(0);
        expect(result.stderr).not.toContain('Audio:');
        expect(result.stderr).toMatch(/640x360.*24 fps/);
        expect(result.stdout).toMatch(/^frame=120$/m);
      }
      const launch = vi.spyOn(svc as unknown as { run(): void }, 'run');
      try {
        const repeated = await svc.render({ ...scene, markers: [] });
        try {
          expect(launch).not.toHaveBeenCalled();
          expect(readFileSync(repeated.mp4).equals(readFileSync(out.mp4))).toBe(true);
        } finally {
          await repeated.cleanup();
        }
      } finally {
        launch.mockRestore();
      }
      const controller = new AbortController();
      const pending = svc.render(staircaseGuide({ frames: 1200 }), controller.signal);
      const timer = setTimeout(() => controller.abort(), 120);
      try {
        await expect(pending).rejects.toThrow(/cancelled|abort/i);
      } finally {
        clearTimeout(timer);
      }
    } finally {
      await out.cleanup();
      svc.close();
    }
    expect(existsSync(out.mp4)).toBe(false);
  });
});
