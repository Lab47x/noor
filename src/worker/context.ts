import type { Context, MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import postgres from 'postgres';
import { roleRank, type Role, UUID_RE } from '../shared/domain';

export type Sql = postgres.Sql<Record<string, unknown>>;

/** The subset of R2 the app uses, so tests can pass an in-memory bucket. */
export interface MediaBucket {
  put(key: string, value: ArrayBuffer | Uint8Array | string | ReadableStream, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  get(key: string): Promise<{ body: ReadableStream; httpMetadata?: { contentType?: string }; size: number } | null>;
}

export interface Env {
  HYPERDRIVE: { connectionString: string };
  MEDIA: MediaBucket;
  ASSETS?: { fetch: (req: Request) => Promise<Response> };
  /** "dev" trusts the x-noor-user header (local development only). "neon" will verify Neon Auth sessions. */
  AUTH_MODE?: string;
  DEV_USER_EMAIL?: string;
  ANTHROPIC_API_KEY?: string;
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

export const withDb: MiddlewareHandler<AppEnv> = async (c, next) => {
  // fetch_types stays on: the schema uses array columns (uuid[], text[]).
  const sql = postgres(c.env.HYPERDRIVE.connectionString, {
    max: 5,
    prepare: true,
    onnotice: () => {},
    types: { bigint: postgres.BigInt },
    transform: { undefined: null },
  }) as unknown as Sql;
  c.set('sql', sql);
  try {
    await next();
  } finally {
    const end = sql.end({ timeout: 5 });
    try { c.executionCtx.waitUntil(end); } catch { await end; }
  }
};

/**
 * Who is calling. Production will verify a Neon Managed Better Auth session (AUTH_MODE "neon").
 * Until that lands, only AUTH_MODE "dev" is accepted, which trusts a header and is for local use.
 */
export const withUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  // Safe default: without an explicit AUTH_MODE=dev (set in .dev.vars, never in wrangler.jsonc) nothing is served.
  const mode = c.env.AUTH_MODE || 'neon';
  if (mode !== 'dev') fail(501, 'Sign-in is not set up yet. Set AUTH_MODE=dev in .dev.vars for local development.', 'auth_not_configured');
  const sql = c.get('sql');
  const email = c.req.header('x-noor-user') || c.env.DEV_USER_EMAIL || '';
  const rows = email
    ? await sql<CurrentUser[]>`SELECT id, email, display_name, initials, color FROM users WHERE lower(email) = lower(${email})`
    : await sql<CurrentUser[]>`
        SELECT u.id, u.email, u.display_name, u.initials, u.color FROM users u
        JOIN workspace_members m ON m.user_id = u.id AND m.role = 'owner'
        ORDER BY u.created_at LIMIT 1`;
  if (!rows[0]) fail(401, 'No user. Seed the database or send x-noor-user.', 'no_user');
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
