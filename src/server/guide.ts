import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { GuideSceneSchema, type GuideScene } from '../shared/guide';
import { FfmpegRenderer } from './render';

type GuideStatus = { ok: boolean; message: string | null };
export interface GuideService {
  status(): Promise<GuideStatus>;
  preview(scene: GuideScene, frame: number, signal?: AbortSignal): Promise<Uint8Array>;
  render(scene: GuideScene, signal?: AbortSignal): Promise<{ mp4: string; cleanup(): Promise<void> }>;
  close(): void;
}

const VERSION = 'noor-guide 1.0';
const nativeBinary = process.platform === 'win32' ? 'noor-guide.exe' : 'noor-guide';

/** Numeric wire format. Even object names, notes, marker labels and fixed flags stay in Noor. */
export function guideInput(input: GuideScene, start: number, count: number): string {
  const s = GuideSceneSchema.parse(input);
  if (!Number.isInteger(start) || !Number.isInteger(count) || start < 0 || count < 1 || start + count > s.frames) {
    throw new Error('Guide range outside the shot.');
  }
  const rows: number[][] = [[s.version, s.width, s.height, s.frames, start, count, s.camera.length]];
  const mode = { hold: 0, linear: 1, ease: 2 };
  for (const k of s.camera) rows.push([k.frame, mode[k.interpolation ?? 'linear'], ...k.eye, ...k.target, k.lensMm]);
  rows.push([s.objects.length]);
  const index = new Map(s.objects.map((o, i) => [o.id, i]));
  for (const o of s.objects) {
    const rgb = parseInt(o.color.slice(1), 16);
    rows.push([o.primitive === 'box' ? 0 : 1, o.parent ? index.get(o.parent)! : -1,
      ...o.size, rgb >> 16, rgb >> 8 & 255, rgb & 255, o.poses.length]);
    for (const k of o.poses) rows.push([k.frame, mode[k.interpolation ?? 'linear'], ...k.position, ...k.rotation]);
  }
  return rows.map(r => r.join(' ')).join('\n') + '\n';
}

function png(width: number, height: number, rgb: Buffer): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8); // 8-bit, truecolour
  const stride = width * 3;
  const scan = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) rgb.copy(scan, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  function chunk(type: string, payload: Buffer) {
    const buf = Buffer.alloc(payload.length + 12);
    buf.writeUInt32BE(payload.length);
    buf.write(type, 4, 'ascii');
    payload.copy(buf, 8);
    buf.writeUInt32BE(crc32(buf.subarray(4, -4)), payload.length + 8);
    return buf;
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(scan, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
}

interface Encode { bin: string; args: string[] }

/** Local renderer. No shell, no provider credentials and no file paths supplied by a scene. */
export class NativeGuide implements GuideService {
  private checked?: Promise<GuideStatus>;
  private stopped = new AbortController();
  private active = 0;
  private cache = new Map<string, Buffer>();
  private cacheBytes = 0;
  private readonly binary: string;
  private readonly renderer = new FfmpegRenderer();

  constructor(binary = process.env.NOOR_GUIDE || join('vendor', 'guide', nativeBinary)) {
    this.binary = resolve(binary);
  }

  close() {
    this.stopped.abort();
    this.cache.clear();
    this.cacheBytes = 0;
  }

  status(): Promise<GuideStatus> {
    if (this.stopped.signal.aborted) return Promise.resolve({ ok: false, message: 'Motion guide stopped.' });
    this.checked ??= this.run(null, 128).then(bytes => bytes.toString().trim() === VERSION
      ? { ok: true, message: null }
      : { ok: false, message: 'Incompatible motion guide. Rebuild the native helper.' })
      .catch(() => ({ ok: false, message: 'Motion guide unavailable. Install the desktop helper or run npm run build:guide.' }))
      .then(status => {
        if (!status.ok) this.checked = undefined;
        return status;
      });
    return this.checked;
  }

  private async ready(signal?: AbortSignal) {
    signal?.throwIfAborted();
    const status = await this.status();
    if (!status.ok) throw new Error(status.message!);
    this.stopped.signal.throwIfAborted();
    signal?.throwIfAborted();
  }

  private cached(hash: string) {
    const hit = this.cache.get(hash);
    if (hit) {
      this.cache.delete(hash);
      this.cache.set(hash, hit);
    }
    return hit;
  }

  private remember(hash: string, image: Buffer) {
    if (!this.cache.has(hash) && !this.stopped.signal.aborted) {
      this.cache.set(hash, image);
      this.cacheBytes += image.length;
      while (this.cacheBytes > 24 * 1024 * 1024 || this.cache.size > 240) {
        const oldest = this.cache.keys().next().value!;
        this.cacheBytes -= this.cache.get(oldest)!.length;
        this.cache.delete(oldest);
      }
    }
  }

  async preview(scene: GuideScene, frame: number, signal?: AbortSignal): Promise<Uint8Array> {
    const input = guideInput(scene, frame, 1);
    const { width, height, fps } = scene;
    const hash = createHash('sha256').update(VERSION + '/png/' + fps + '/').update(input).digest('hex');
    await this.ready(signal);
    const hit = this.cached(hash);
    if (hit) return Buffer.from(hit);
    const rgb = await this.run(input, width * height * 3, signal);
    const image = png(width, height, rgb);
    this.remember(hash, image);
    return Buffer.from(image);
  }

  async render(scene: GuideScene, signal?: AbortSignal) {
    const input = guideInput(scene, 0, scene.frames);
    const { width, height, fps, frames } = scene;
    await this.ready(signal);
    const { ok, ffmpeg, encoder, message, version } = await this.renderer.status();
    if (!ok || !ffmpeg || !encoder) throw new Error(message || 'No video encoder available.');
    const hash = createHash('sha256').update([VERSION, 'mp4', fps, version, encoder].join('/') + '/').update(input).digest('hex');
    this.stopped.signal.throwIfAborted();
    signal?.throwIfAborted();
    const folder = await mkdtemp(join(tmpdir(), 'noor-guide-'));
    const mp4 = join(folder, 'guide.mp4');
    const cleanup = () => rm(folder, { recursive: true, force: true, maxRetries: 3 });
    try {
      const args = ['-hide_banner', '-nostdin', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24',
        '-s:v', width + 'x' + height, '-framerate', String(fps), '-i', 'pipe:0', '-an',
        '-c:v', encoder, '-pix_fmt', 'yuv420p', '-b:v', '4M', '-movflags', '+faststart', mp4];
      if (encoder === 'h264_videotoolbox') args.splice(-1, 0, '-allow_sw', '1');
      const hit = this.cached(hash);
      if (hit) {
        await writeFile(mp4, hit, { signal });
      } else {
        await this.run(input, width * height * 3 * frames, signal, { bin: ffmpeg, args });
        const { size } = await stat(mp4);
        if (!size) throw new Error('Guide export is empty.');
        if (size <= 8 * 1024 * 1024) this.remember(hash, await readFile(mp4, { signal }));
      }
      this.stopped.signal.throwIfAborted();
      signal?.throwIfAborted();
      return { mp4, cleanup };
    } catch (error) {
      await cleanup();
      throw error;
    }
  }

  /** Pipe the whole shot directly to the encoder with stream backpressure. Wait for both
   * close events before resolving or removing any temporary files (especially on Windows). */
  private async run(input: string | null, expected: number, signal?: AbortSignal, encode?: Encode): Promise<Buffer> {
    this.stopped.signal.throwIfAborted();
    signal?.throwIfAborted();
    if (this.active >= 4) throw new Error('Motion guide busy.');
    this.active++;
    const children: ChildProcessWithoutNullStreams[] = [];
    const exits: Promise<void>[] = [];
    const env: NodeJS.ProcessEnv = {};
    for (const k of ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR']) {
      if (process.env[k]) env[k] = process.env[k];
    }
    let failure: Error | undefined;
    function fail(error: Error) {
      if (failure) return;
      failure = error;
      for (const child of children) if (child.exitCode === null) child.kill('SIGKILL');
    }
    function launch(bin: string, args: string[]) {
      const child = spawn(bin, args, { env, windowsHide: true, stdio: 'pipe' });
      children.push(child);
      let diagnostics = '';
      child.stderr.on('data', (chunk: Buffer) => { diagnostics = (diagnostics + chunk.toString()).slice(-1024); });
      child.on('error', fail);
      child.stdout.on('error', fail);
      child.stdin.on('error', fail);
      child.stderr.on('error', fail);
      exits.push(new Promise<void>(done => child.once('close', code => {
        if (code !== 0) fail(new Error('Guide process failed. ' + diagnostics.trim()));
        done();
      })));
      return child;
    }
    const cancel = () => fail(new Error('Motion guide cancelled.'));
    const timer = setTimeout(() => fail(new Error('Motion guide timed out.')), encode ? 180_000 : 8_000);
    signal?.addEventListener('abort', cancel, { once: true });
    this.stopped.signal.addEventListener('abort', cancel, { once: true });
    try {
      const guide = launch(this.binary, input === null ? ['--version'] : []);
      const chunks: Buffer[] = [];
      let size = 0;
      if (encode) {
        const encoder = launch(encode.bin, encode.args);
        encoder.stdout.resume();
        guide.stdout.pipe(encoder.stdin);
      }
      guide.stdout.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > expected) fail(new Error('Guide response exceeded the requested size.'));
        else if (!encode) chunks.push(chunk);
      });
      guide.stdin.end(input ?? '');
      await Promise.all(exits);
      if (failure) throw failure;
      if (input !== null && size !== expected) throw new Error('Incomplete guide response.');
      return Buffer.concat(chunks);
    } catch (error) {
      fail(error as Error);
      await Promise.all(exits);
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      this.stopped.signal.removeEventListener('abort', cancel);
      this.active--;
    }
  }
}
