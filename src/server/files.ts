// Media files on disk, under the Noor library folder. Keys look like ws/<workspace>/<project>/<kind>/<asset>.<ext>
// (see src/api/routes/media.ts and src/api/jobs.ts) and map to the same relative path.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { MediaBucket } from '../api/context';

const TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', webm: 'audio/webm', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac',
  mp4: 'video/mp4', mov: 'video/quicktime', json: 'application/json', txt: 'text/plain', srt: 'text/plain; charset=utf-8',
};

export class FileBucket implements MediaBucket {
  constructor(readonly root: string) {
    fs.mkdirSync(root, { recursive: true });
  }

  /** The file for a key. Refuses anything that could leave the library folder. */
  file(key: string): string {
    const parts = key.split('/');
    if (!/^[A-Za-z0-9_\-./]+$/.test(key) || parts.some(p => p === '' || p === '.' || p === '..')) {
      throw new Error(`Not a valid media key: ${key}`);
    }
    return path.join(this.root, ...parts);
  }

  async put(key: string, value: ArrayBuffer | Uint8Array | string | ReadableStream) {
    const file = this.file(key);
    await fsp.mkdir(path.dirname(file), { recursive: true });
    let data: Uint8Array;
    if (typeof value === 'string') data = new TextEncoder().encode(value);
    else if (value instanceof Uint8Array) data = value;
    else if (value instanceof ArrayBuffer) data = new Uint8Array(value);
    else data = new Uint8Array(await new Response(value).arrayBuffer());
    // Write to a temporary name first, so a crash never leaves half a file under the real name.
    const tmp = `${file}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, data);
    await fsp.rename(tmp, file);
    return {};
  }

  /** The file for a key when it exists, for tools that read files in place (FFmpeg). */
  existing(key: string): string | null {
    try {
      const file = this.file(key);
      return fs.statSync(file).isFile() ? file : null;
    } catch { return null; }
  }

  /** Moves (or copies, across disks) a finished file into the library. */
  async putFile(key: string, from: string) {
    const file = this.file(key);
    await fsp.mkdir(path.dirname(file), { recursive: true });
    try { await fsp.rename(from, file); }
    catch { await fsp.copyFile(from, `${file}.${process.pid}.tmp`); await fsp.rename(`${file}.${process.pid}.tmp`, file); }
  }

  async get(key: string, o: { range?: { offset: number; length?: number } } = {}) {
    const file = this.file(key);
    let size: number;
    try { size = (await fsp.stat(file)).size; } catch { return null; }
    const ext = path.extname(file).slice(1).toLowerCase();
    let range: { offset: number; length: number } | undefined;
    if (o.range && size > 0 && o.range.offset < size) {
      const length = Math.min(o.range.length ?? size - o.range.offset, size - o.range.offset);
      range = { offset: o.range.offset, length };
    }
    const stream = range ? fs.createReadStream(file, { start: range.offset, end: range.offset + range.length - 1 }) : fs.createReadStream(file);
    return {
      body: Readable.toWeb(stream) as unknown as ReadableStream,
      httpMetadata: { contentType: TYPES[ext] },
      size,
      range,
    };
  }
}
