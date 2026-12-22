import type { Context, MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { AccountsService } from './accounts';
import type { ConnectorService } from './connectors';
import type { GuideService } from '../server/guide';
import type { MediaKeysService } from './mediaKeys';
import type { ProviderSource } from './providers/registry';
import type { RenderService } from './render';
import postgres from 'postgres';
import { roleRank, type Role, UUID_RE } from '../shared/domain';

export type Sql = postgres.Sql<Record<string, unknown>>;
export type Tx = postgres.TransactionSql<Record<string, unknown>>;
/** A connection or an open transaction: for work that may run inside a caller's transaction. */
export type Query = Sql | Tx;

/** Where media files live. The desktop app stores them on disk (src/server/files.ts); tests use memory. */
export interface MediaBucket {
  put(key: string, value: ArrayBuffer | Uint8Array | string | ReadableStream, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  /** With `range`, a bucket that can read part of a file returns only that part and says which (for video seeking). */
  get(key: string, o?: { range?: { offset: number; length?: number } }): Promise<{ body: ReadableStream; httpMetadata?: { contentType?: string }; size: number; range?: { offset: number; length: number } } | null>;
  /** Moves a finished file on this computer into the library, when the bucket is on the same disk (FileBucket). */
  putFile?(key: string, file: string): Promise<void>;
}

export interface Env {
  /** A shared connection pool (the desktop app). When absent, each request opens one from DATABASE_URL (tests). */
  SQL?: Sql;
  DATABASE_URL?: string;
  MEDIA: MediaBucket;
  /**
   * "local": the desktop app. The person at this computer owns the data; the server only accepts requests
   * that carry the app's launch secret (src/server/http.ts), so no sign-in is needed.
   * "dev": trusts the x-noor-user header, for development and tests only.
   * Anything else serves nothing.
   */
  AUTH_MODE?: string;
  DEV_USER_EMAIL?: string;
  /** Model connections (Settings, Accounts). Only the desktop backend sets it; without it the coordinator runs offline. */
  ACCOUNTS?: AccountsService;
  CONNECTORS?: ConnectorService;
  GUIDE?: GuideService;
  /** Media provider keys (Settings, Media providers). Without it every image, voice and sound is a placeholder. */
  MEDIA_KEYS?: MediaKeysService;
  /**
   * Where providers come from. Without it they come from ACCOUNTS and MEDIA_KEYS (providers/registry.ts
   * keyedProviders); tests set a scripted source instead.
   */
  PROVIDERS?: ProviderSource;
  /** Loads the sample workspaces into the database, when the app ships them (first run, src/api/routes/setup.ts). */
  loadSample?: () => Promise<void>;
  /** Renders to MP4, WAV and SRT with FFmpeg on this computer (src/server/render.ts). Without it renders stay queued. */
  RENDERER?: RenderService;
  /** The file on this computer for a media key, when the library is a folder (lets FFmpeg read it in place). */
  MEDIA_PATH?: (key: string) => string | null;
  /** Called with each background task (renders), so tests can wait for it. */
  onBackground?: (task: Promise<unknown>) => void;
}

export interface CurrentUser {
  id: string;
  email: string;
  display_name: string;
  initials: string;
  color: string;
}

export type AppEnv = { Bindings: Env; Variables: { sql: Sql; user: CurrentUser } };
export type Ctx = Context<AppEnv>;

export const fail = (status: 400 | 401 | 403 | 404 | 409 | 422 | 501, message: string, code?: string): never => {
  throw new HTTPException(status, { message, cause: code });
};

/** Connection options shared by the desktop pool and per-request connections. */
export const sqlOptions = {
  prepare: true,
  onnotice: () => {},
  types: { bigint: postgres.BigInt },
  transform: { undefined: null },
} as const;

export const withDb: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.env.SQL) {
    c.set('sql', c.env.SQL);
    return next();
  }
  if (!c.env.DATABASE_URL) fail(501, 'No database is configured.', 'no_database');
  // fetch_types stays on: the schema uses array columns (uuid[], text[]).
  const sql = postgres(c.env.DATABASE_URL!, { max: 5, ...sqlOptions }) as unknown as Sql;
  c.set('sql', sql);
  try {
    await next();
  } finally {
    await sql.end({ timeout: 5 });
  }
};

/**
 * Who is calling. In the desktop app ("local") it is the workspace owner on this computer.
 * "dev" also lets a request act as another user with the x-noor-user header, for tests and development.
 */
export const withUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  // Safe default: without an explicit AUTH_MODE nothing is served.
  const mode = c.env.AUTH_MODE || '';
  if (mode !== 'dev' && mode !== 'local') fail(501, 'This server has no AUTH_MODE set.', 'auth_not_configured');
  const sql = c.get('sql');
  const email = (mode === 'dev' && c.req.header('x-noor-user')) || c.env.DEV_USER_EMAIL || '';
  const rows = email
    ? await sql<CurrentUser[]>`SELECT id, email, display_name, initials, color FROM users WHERE lower(email) = lower(${email})`
    : await sql<CurrentUser[]>`
        SELECT u.id, u.email, u.display_name, u.initials, u.color FROM users u
        JOIN workspace_members m ON m.user_id = u.id AND m.role = 'owner'
        ORDER BY (u.auth_user_id = 'local:owner') DESC NULLS LAST, u.created_at LIMIT 1`;
  if (!rows[0]) fail(401, 'Noor is not set up on this computer yet.', 'no_user');
  c.set('user', rows[0]);
  await next();
};

export interface WorkspaceAccess { id: string; slug: string; name: string; role: Role }

/** Resolve a workspace by slug or id and check the caller's role. */
export async function workspaceAccess(c: Ctx, ref: string, min: Role = 'viewer'): Promise<WorkspaceAccess> {
  const sql = c.get('sql'), user = c.get('user');
  const byId = UUID_RE.test(ref);
  const rows = await sql<WorkspaceAccess[]>`
    SELECT w.id, w.slug, w.name, m.role FROM workspaces w
    JOIN workspace_members m ON m.workspace_id = w.id AND m.user_id = ${user.id}
    WHERE ${byId ? sql`w.id = ${ref}` : sql`w.slug = ${ref}`}`;
  const ws = rows[0];
  if (!ws) fail(404, 'Workspace not found');
  if (roleRank(ws.role) < roleRank(min)) fail(403, `This needs the ${min} role or higher`, 'forbidden');
  return ws;
}

export interface ProjectAccess { id: string; key: string; name: string; workspace_id: string; role: Role }

export async function projectAccess(c: Ctx, projectId: string, min: Role = 'viewer'): Promise<ProjectAccess> {
  if (!UUID_RE.test(projectId)) fail(404, 'Project not found');
  const sql = c.get('sql'), user = c.get('user');
  const rows = await sql<ProjectAccess[]>`
    SELECT p.id, p.key, p.name, p.workspace_id, m.role FROM projects p
    JOIN workspace_members m ON m.workspace_id = p.workspace_id AND m.user_id = ${user.id}
    WHERE p.id = ${projectId}`;
  const p = rows[0];
  if (!p) fail(404, 'Project not found');
  if (roleRank(p.role) < roleRank(min)) fail(403, `This needs the ${min} role or higher`, 'forbidden');
  return p;
}

export async function json<T>(c: Ctx, schema: { parse: (v: unknown) => T }): Promise<T> {
  let body: unknown;
  try { body = await c.req.json(); } catch { fail(400, 'Expected a JSON body'); }
  try { return schema.parse(body); } catch (e) {
    const issues = (e as { issues?: { path: (string | number)[]; message: string }[] }).issues;
    fail(422, issues ? issues.map(i => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ') : 'Invalid body', 'invalid_body');
    throw e;
  }
}

/** Postgres raises our guard triggers with these prefixes; turn them into clean API errors. */
export function dbRuleError(e: unknown): { status: 409 | 422; code: string; message: string } | null {
  const msg = (e as { message?: string })?.message || '';
  const m = /^(recitation_never_generated|music_not_enabled|render_blocked)\b:?\s*(.*)$/.exec(msg);
  if (!m) return null;
  return { status: m[1] === 'render_blocked' ? 409 : 422, code: m[1], message: m[2] || msg };
}
