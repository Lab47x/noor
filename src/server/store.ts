// Small local stores for the desktop backend.
//   SettingsFile  plain JSON preferences (which model the coordinator uses, the Claude Code path, ...)
//   SecretStore   API keys and sign-in tokens, each sealed with AES-256-GCM.
// The secret store's key comes from the Electron main process, which keeps it in the system keychain
// (safeStorage: Keychain on macOS, DPAPI on Windows). Nothing here ever logs a secret.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

/** Writes a file so that a crash never leaves half of it: temp file (owner-only), then rename. */
export async function writeFileAtomic(file: string, data: string) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  await fs.writeFile(tmp, data, { mode: 0o600 });
  try {
    await fs.rename(tmp, file);
  } catch (e) {
    await fs.rm(tmp, { force: true });
    throw e;
  }
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

/** Runs tasks one at a time, in order. */
class Queue {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(task: () => Promise<T>): Promise<T> {
    const next = this.tail.then(task, task);
    this.tail = next.catch(() => {});
    return next;
  }
}

export class SettingsFile<T extends object> {
  private queue = new Queue();
  constructor(private file: string, private defaults: T) {}

  async read(): Promise<T> {
    return { ...this.defaults, ...((await readJson<Partial<T>>(this.file)) ?? {}) };
  }

  update(change: (current: T) => T | Promise<T>): Promise<T> {
    return this.queue.run(async () => {
      const next = await change(await this.read());
      await writeFileAtomic(this.file, JSON.stringify(next, null, 2));
      return next;
    });
  }
}

export interface SecretStore {
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
}

interface Sealed { iv: string; tag: string; data: string }
interface SecretFile { version: 1; secrets: Record<string, Sealed> }

export class FileSecretStore implements SecretStore {
  private queue = new Queue();
  private key: Promise<Buffer>;

  /** `key` is 32 bytes; it may arrive later (the main process sends it after start). */
  constructor(private file: string, key: Buffer | Promise<Buffer>) {
    this.key = Promise.resolve(key).then(k => {
      if (k.length !== 32) throw new Error('The secret key must be 32 bytes');
      return k;
    });
  }

  private async load(): Promise<SecretFile> {
    return (await readJson<SecretFile>(this.file)) ?? { version: 1, secrets: {} };
  }

  async get(name: string): Promise<string | null> {
    const sealed = (await this.load()).secrets[name];
    if (!sealed) return null;
    try {
      const d = createDecipheriv('aes-256-gcm', await this.key, Buffer.from(sealed.iv, 'base64'));
      d.setAAD(Buffer.from(name));
      d.setAuthTag(Buffer.from(sealed.tag, 'base64'));
      return Buffer.concat([d.update(Buffer.from(sealed.data, 'base64')), d.final()]).toString('utf8');
    } catch {
      // Sealed with another key (for example the keychain entry was reset): treat it as gone.
      return null;
    }
  }

  set(name: string, value: string): Promise<void> {
    return this.queue.run(async () => {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', await this.key, iv);
      c.setAAD(Buffer.from(name));
      const data = Buffer.concat([c.update(value, 'utf8'), c.final()]);
      const file = await this.load();
      file.secrets[name] = { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
      await writeFileAtomic(this.file, JSON.stringify(file, null, 2));
    });
  }

  delete(name: string): Promise<void> {
    return this.queue.run(async () => {
      const file = await this.load();
      if (!(name in file.secrets)) return;
      delete file.secrets[name];
      await writeFileAtomic(this.file, JSON.stringify(file, null, 2));
    });
  }
}
