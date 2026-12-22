import fs from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';
// @ts-expect-error plain ESM helper without types
import { splitSql } from '../scripts/split-sql.mjs';
import { app } from '../src/api/index';
import type { Env, MediaBucket } from '../src/api/context';

// test/global-setup.ts starts an in-memory PGlite for the run unless TEST_DATABASE_URL names another Postgres.
export const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://noor:noor@localhost:5432/noor_test';
const root = path.resolve(__dirname, '..');

export async function resetDb() {
  if (!/localhost|127\.0\.0\.1/.test(TEST_DB)) throw new Error('tests only reset a local database');
  const sql = postgres(TEST_DB, { max: 1, onnotice: () => {} });
  try {
    await sql.unsafe('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    for (const f of fs.readdirSync(path.join(root, 'db/migrations')).sort()) {
      for (const s of splitSql(fs.readFileSync(path.join(root, 'db/migrations', f), 'utf8')) as string[]) await sql.unsafe(s);
    }
    for (const s of splitSql(fs.readFileSync(path.join(root, 'db/seed/dev_seed.sql'), 'utf8')) as string[]) await sql.unsafe(s);
  } finally {
    await sql.end();
  }
}

export function db() {
  // PGlite shares one backend session. Match the desktop pool, keeping real Postgres concurrent.
  return postgres(TEST_DB, { max: process.env.NOOR_TEST_PGLITE ? 1 : 2, onnotice: () => {} });
}

export class MemoryBucket implements MediaBucket {
  store = new Map<string, { data: Uint8Array; type?: string }>();
  async put(key: string, value: ArrayBuffer | Uint8Array | string | ReadableStream, options?: { httpMetadata?: { contentType?: string } }) {
    let data: Uint8Array;
    if (typeof value === 'string') data = new TextEncoder().encode(value);
    else if (value instanceof Uint8Array) data = value;
    else if (value instanceof ArrayBuffer) data = new Uint8Array(value);
    else data = new Uint8Array(await new Response(value).arrayBuffer());
    this.store.set(key, { data, type: options?.httpMetadata?.contentType });
    return {};
  }
  async get(key: string) {
    const o = this.store.get(key);
    if (!o) return null;
    return { body: new Response(o.data.slice()).body!, httpMetadata: { contentType: o.type }, size: o.data.byteLength };
  }
}

export function makeEnv(over: Partial<Env> = {}): Env {
  return { DATABASE_URL: TEST_DB, MEDIA: new MemoryBucket(), AUTH_MODE: 'dev', ...over };
}

export async function api(env: Env, method: string, url: string, body?: unknown, user = 'abu@example.com') {
  const init: RequestInit = { method, headers: { 'x-noor-user': user } };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) { init.body = JSON.stringify(body); (init.headers as Record<string, string>)['content-type'] = 'application/json'; }
  const res = await app.request(url, init, env);
  const text = await res.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, data, headers: res.headers };
}
