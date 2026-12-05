// Database tasks for local Postgres or any DATABASE_URL.
//   node scripts/db.mjs migrate   apply db/migrations/*.sql not yet applied
//   node scripts/db.mjs seed      load db/seed/dev_seed.sql (development data)
//   node scripts/db.mjs reset     drop and recreate the public schema, then migrate and seed (local only)
// Neon branches are migrated with the same files; see README.md.
import fs from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';
import { splitSql } from './split-sql.mjs';

const url = process.env.DATABASE_URL || 'postgres://noor:noor@localhost:5432/noor';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const sql = postgres(url, { max: 1, onnotice: () => {} });

async function migrate() {
  await sql`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
  const done = new Set((await sql`SELECT name FROM schema_migrations`).map(r => r.name));
  const dir = path.join(root, 'db/migrations');
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
    if (done.has(f)) continue;
    const statements = splitSql(fs.readFileSync(path.join(dir, f), 'utf8'));
    await sql.begin(async tx => {
      for (const s of statements) await tx.unsafe(s);
      await tx`INSERT INTO schema_migrations (name) VALUES (${f})`;
    });
    console.log(`applied ${f} (${statements.length} statements)`);
  }
}

async function seed() {
  const [{ n }] = await sql`SELECT count(*)::int AS n FROM workspaces`;
  if (n > 0) { console.log('seed skipped: workspaces already exist'); return; }
  const statements = splitSql(fs.readFileSync(path.join(root, 'db/seed/dev_seed.sql'), 'utf8'));
  await sql.begin(async tx => { for (const s of statements) await tx.unsafe(s); });
  console.log(`seeded (${statements.length} statements)`);
}

async function reset() {
  if (!/localhost|127\.0\.0\.1/.test(url)) throw new Error('reset only runs against a local database');
  await sql.unsafe('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate();
  await seed();
}

const task = process.argv[2];
try {
  if (task === 'migrate') await migrate();
  else if (task === 'seed') await seed();
  else if (task === 'reset') await reset();
  else { console.error('usage: db.mjs migrate|seed|reset'); process.exitCode = 1; }
} finally {
  await sql.end();
}
