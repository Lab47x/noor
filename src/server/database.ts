// The desktop app's database: Postgres compiled to WebAssembly (PGlite), kept in a folder on this computer.
// The schema, triggers and guards in db/migrations run unchanged. The API talks to it with postgres.js over a
// private socket (a Unix socket in an owner-only folder, or a named pipe on Windows), never a network port.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import postgres from 'postgres';
import { sqlOptions, type Sql } from '../api/context';

export interface DatabaseOptions {
  /** Folder for the database files, or "memory://" for a throwaway database. */
  dataDir: string;
  /** Folder of numbered .sql migrations, applied in order and recorded in schema_migrations. */
  migrationsDir: string;
  /** SQL loaded once, when the database has no workspaces yet. */
  seedFile?: string;
}

export interface Database {
  sql: Sql;
  /** The socket or pipe postgres.js connects to. */
  socket: string;
  /** Runs a .sql file in one transaction (the sample workspaces, added on first run). */
  runFile(file: string): Promise<void>;
  close(): Promise<void>;
}

export async function openDatabase(o: DatabaseOptions): Promise<Database> {
  if (o.dataDir !== 'memory://') fs.mkdirSync(o.dataDir, { recursive: true });
  const pg = new PGlite(o.dataDir);
  await pg.waitReady;
  await migrate(pg, o.migrationsDir);
  if (o.seedFile) await seed(pg, o.seedFile);

  const { socket, cleanup } = privateSocket();
  const server = new PGLiteSocketServer({ db: pg, path: socket, maxConnections: 2 });
  await server.start();
  // One connection, on purpose. PGlite is a single Postgres session, and the socket server hands it the messages of all
  // connections one by one, so two of them at once can run each other's statements and get each other's rows. On one
  // connection postgres.js keeps queries in order, and a transaction has the database to itself (it did before, too).
  const sql = postgres({ path: socket, username: 'postgres', database: 'postgres', max: 1, ...sqlOptions }) as unknown as Sql;

  return {
    sql,
    socket,
    async runFile(file) {
      const text = fs.readFileSync(file, 'utf8');
      await pg.transaction(async tx => { await tx.exec(text); });
    },
    async close() {
      await sql.end({ timeout: 5 });
      await server.stop();
      await pg.close();
      cleanup();
    },
  };
}

export async function migrate(pg: PGlite, dir: string) {
  await pg.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  const done = new Set((await pg.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map(r => r.name));
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
    if (done.has(f)) continue;
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    await pg.transaction(async tx => {
      await tx.exec(text);
      await tx.query('INSERT INTO schema_migrations (name) VALUES ($1)', [f]);
    });
  }
}

async function seed(pg: PGlite, file: string) {
  const { rows } = await pg.query<{ n: number }>('SELECT count(*)::int AS n FROM workspaces');
  if (rows[0].n > 0) return;
  const text = fs.readFileSync(file, 'utf8');
  await pg.transaction(async tx => { await tx.exec(text); });
}

/** A socket only this user can reach: an owner-only temp folder on macOS and Linux, a random pipe name on Windows. */
function privateSocket(): { socket: string; cleanup: () => void } {
  if (process.platform === 'win32') {
    return { socket: `\\\\.\\pipe\\noor-db-${crypto.randomUUID()}`, cleanup: () => {} };
  }
  // macOS limits socket paths to 104 bytes, so keep this short and in the system temp folder.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'noor-'));
  fs.chmodSync(dir, 0o700);
  return {
    socket: path.join(dir, '.s.PGSQL.5432'),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
