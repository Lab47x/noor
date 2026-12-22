// First run and new workspaces. A fresh install has an empty database: the person at this computer names
// themselves and their first workspace, and can add the sample projects to look around. After that, more
// workspaces come from the workspace menu. There are no Noor accounts in the offline app.
import { Hono } from 'hono';
import { z } from 'zod';
import { NEW_WORKSPACE_BUDGET_USD } from '../../shared/budget';
import { PRESET_TEMPLATES } from '../../shared/rules';
import { fail, json, withDb, type AppEnv, type Sql } from '../context';

export const setup = new Hono<AppEnv>();
setup.use('/setup', withDb);

/** users.auth_user_id of the person at this computer (the desktop app has no sign-in). */
export const LOCAL_OWNER = 'local:owner';
/** Workspaces the sample data creates; a person's own workspace never takes these slugs. */
const SAMPLE_SLUGS = ['al-noor-studio', 'tidewater'];
const COLORS = ['#e5a03c', '#9b8ae6', '#5fb3a1', '#7d8fe0', '#c879a8', '#55a7e8', '#d77a5a', '#c9b04a'];

export const initialsOf = (name: string) => {
  const words = name.trim().split(/\s+/).filter(w => /[\p{L}\p{N}]/u.test(w));
  const s = words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? 'N').slice(0, 2);
  return s.toUpperCase();
};

const slugify = (name: string) => {
  const s = name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36).replace(/-+$/, '');
  return s.length >= 2 ? s : 'workspace';
};

/** Makes a workspace owned by `userId`, with the built-in rule presets (the first one is the default). */
export async function createWorkspace(sql: Sql, userId: string, name: string, avoid: string[] = []): Promise<{ id: string; slug: string }> {
  const base = slugify(name);
  const taken = new Set([...avoid, ...(await sql<{ slug: string }[]>`SELECT slug FROM workspaces WHERE slug LIKE ${base + '%'}`).map(r => r.slug)]);
  let slug = base;
  for (let i = 2; taken.has(slug); i++) slug = `${base}-${i}`;
  const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM workspaces`;
  const [ws] = await sql<{ id: string }[]>`
    INSERT INTO workspaces (slug, name, initials, color, monthly_budget_usd)
    VALUES (${slug}, ${name.trim()}, ${initialsOf(name)}, ${COLORS[n % COLORS.length]}, ${NEW_WORKSPACE_BUDGET_USD})
    RETURNING id`;
  await sql`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${ws.id}, ${userId}, 'owner')`;
  for (const [i, p] of PRESET_TEMPLATES.entries()) {
    await sql`
      INSERT INTO rule_presets (workspace_id, slug, name, description, rules, is_default)
      VALUES (${ws.id}, ${p.slug}, ${p.name}, ${p.description}, ${sql.json(p.rules as never)}, ${i === 0})`;
  }
  return { id: ws.id, slug };
}

/** Whether this install still needs its first workspace, and whether sample projects can be added. */
setup.get('/setup', async c => {
  const sql = c.get('sql');
  const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM workspaces`;
  return c.json({ needed: n === 0, sample: !!c.env.loadSample });
});

const SetupBody = z.object({
  name: z.string().trim().min(1, 'Add your name').max(80),
  workspace_name: z.string().trim().min(1, 'Name your workspace').max(80),
  sample: z.boolean().default(false),
});

setup.post('/setup', async c => {
  if (c.env.AUTH_MODE !== 'local' && c.env.AUTH_MODE !== 'dev') fail(501, 'This server has no AUTH_MODE set.', 'auth_not_configured');
  const b = await json(c, SetupBody);
  const sql = c.get('sql');
  const ws = await sql.begin(async tx => {
    const [{ n }] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM workspaces`;
    if (n > 0) fail(409, 'Noor is already set up on this computer.', 'already_set_up');
    const [u] = await tx<{ id: string }[]>`
      INSERT INTO users (auth_user_id, email, display_name, initials)
      VALUES (${LOCAL_OWNER}, 'owner@noor.local', ${b.name}, ${initialsOf(b.name)})
      ON CONFLICT (auth_user_id) DO UPDATE SET display_name = EXCLUDED.display_name, initials = EXCLUDED.initials
      RETURNING id`;
    const w = await createWorkspace(tx as unknown as Sql, u.id, b.workspace_name, b.sample ? SAMPLE_SLUGS : []);
    return { ...w, userId: u.id };
  });
  let sample = false;
  if (b.sample && c.env.loadSample) {
    // The person's own workspace is already made, so a sample that fails to load never blocks the app.
    try {
      await c.env.loadSample();
      // The person at this computer owns the sample workspaces too, so they show in the workspace menu.
      await sql`
        INSERT INTO workspace_members (workspace_id, user_id, role)
        SELECT id, ${ws.userId}, 'owner' FROM workspaces WHERE id <> ${ws.id}
        ON CONFLICT (workspace_id, user_id) DO NOTHING`;
      sample = true;
    } catch (e) {
      console.error('sample data failed to load', e);
    }
  }
  return c.json({ slug: ws.slug, sample }, 201);
});

const NewWorkspace = z.object({ name: z.string().trim().min(1, 'Name your workspace').max(80) });

/** A new workspace from the workspace menu. Needs a signed-in user (the routes below run after withUser). */
export const workspaceCreate = new Hono<AppEnv>();
workspaceCreate.post('/workspaces', async c => {
  const b = await json(c, NewWorkspace);
  const sql = c.get('sql'), user = c.get('user');
  const ws = await sql.begin(tx => createWorkspace(tx as unknown as Sql, user.id, b.name, SAMPLE_SLUGS));
  return c.json(ws, 201);
});
