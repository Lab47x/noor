import { Hono } from 'hono';
import { z } from 'zod';
import { DEPICTIONS, PROJECT_MODES, UUID_RE, VIDEO_COMING_SOON, modeComingSoon, parseThreadRef } from '../../shared/domain';
import { RuleSetSchema } from '../../shared/rules';
import { MAX_BUDGET_USD } from '../../shared/budget';
import { budgetView, spentThisMonth } from '../budget';
import { fail, json, workspaceAccess, type AppEnv } from '../context';
import { listThreads, threadDetail } from '../queries';

export const workspaces = new Hono<AppEnv>();

workspaces.get('/me', async c => {
  const sql = c.get('sql'), user = c.get('user');
  const rows = await sql`
    SELECT w.id, w.slug, w.name, w.initials, w.color, w.plan, m.role
    FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
    WHERE m.user_id = ${user.id} ORDER BY w.created_at`;
  return c.json({ user, workspaces: rows });
});

workspaces.get('/workspaces/:ws', async c => {
  const ws = await workspaceAccess(c, c.req.param('ws'));
  const sql = c.get('sql');
  const [w] = await sql`
    SELECT w.id, w.slug, w.name, w.initials, w.color, w.plan, w.default_models,
           w.monthly_budget_usd::float8 AS monthly_budget_usd
    FROM workspaces w WHERE w.id = ${ws.id}`;
  const members = await sql`
    SELECT u.id, u.display_name, u.initials, u.color, m.role FROM workspace_members m JOIN users u ON u.id = m.user_id
    WHERE m.workspace_id = ${ws.id} ORDER BY m.created_at`;
  const projects = await sql`
    SELECT p.id, p.key, p.name, p.color, p.mode,
           EXISTS (SELECT 1 FROM threads t WHERE t.project_id = p.id AND t.status = 'working') AS live
    FROM projects p WHERE p.workspace_id = ${ws.id} AND p.archived_at IS NULL ORDER BY p.created_at, p.key`;
  const [counts] = await sql`
    SELECT count(*) FILTER (WHERE t.status = 'working')::int AS working,
           count(*) FILTER (WHERE t.status IN ('waiting_on_you','ready_for_review','failed')
                            OR EXISTS (SELECT 1 FROM decisions d WHERE d.thread_id = t.id AND d.status = 'pending'))::int AS needs_you
    FROM threads t JOIN projects p ON p.id = t.project_id WHERE p.workspace_id = ${ws.id}`;
  return c.json({ ...w, spent_this_month_usd: await spentThisMonth(sql, ws.id), role: ws.role, members, projects, counts });
});

workspaces.get('/workspaces/:ws/budget', async c => {
  const ws = await workspaceAccess(c, c.req.param('ws'));
  return c.json(await budgetView(c.get('sql'), ws.id));
});

/** The most Noor may spend on the person's own accounts each month: null for no limit, 0 for plans and free work only. */
workspaces.put('/workspaces/:ws/budget', async c => {
  const ws = await workspaceAccess(c, c.req.param('ws'), 'admin');
  const { monthly_budget_usd } = await json(c, z.object({ monthly_budget_usd: z.number().min(0).max(MAX_BUDGET_USD).nullable() }));
  const sql = c.get('sql');
  await sql`UPDATE workspaces SET monthly_budget_usd = ${monthly_budget_usd} WHERE id = ${ws.id}`;
  return c.json(await budgetView(sql, ws.id));
});

workspaces.get('/workspaces/:ws/projects', async c => {
  const ws = await workspaceAccess(c, c.req.param('ws'));
  const sql = c.get('sql');
  const rows = await sql`
    SELECT p.id, p.key, p.name, p.name_native, p.color, p.mode, p.status, p.aspect_ratio, p.target_duration_s, p.target_date,
           p.budget_usd::float8 AS budget_usd, s.spent_usd::float8 AS spent_usd,
           cardinality(p.dub_languages) AS dub_count, cardinality(p.subtitle_languages) AS subtitle_count,
           rp.name AS preset_name, u.display_name AS lead_name, u.initials AS lead_initials, u.color AS lead_color,
           (SELECT count(*)::int FROM threads t WHERE t.project_id = p.id) AS thread_count,
           (SELECT count(*)::int FROM threads t WHERE t.project_id = p.id AND t.status = 'working') AS working_count,
           (SELECT count(*)::int FROM threads t WHERE t.project_id = p.id AND t.status = 'resolved') AS resolved_count
    FROM projects p
    JOIN project_spend s ON s.project_id = p.id
    JOIN rule_presets rp ON rp.id = p.rule_preset_id
    LEFT JOIN users u ON u.id = p.lead_user_id
    WHERE p.workspace_id = ${ws.id} AND p.archived_at IS NULL
    ORDER BY p.created_at, p.key`;
  return c.json(rows);
});

const NewProject = z.object({
  key: z.string().regex(/^[A-Z][A-Z0-9]{1,5}$/, 'Use 2 to 6 capital letters or digits, starting with a letter'),
  name: z.string().min(1).max(120),
  description: z.string().max(2000).default(''),
  mode: z.enum(PROJECT_MODES).default('stills_audio'),
  aspect_ratio: z.enum(['16:9', '9:16', '1:1', '4:5', '21:9']).default('16:9'),
  source_language: z.string().min(2).max(10).default('en'),
  preset_id: z.string().regex(UUID_RE).optional(),
  /** What the project may spend from start to finish; null for no budget of its own. */
  budget_usd: z.number().min(0).max(MAX_BUDGET_USD).nullable().default(null),
  instructions: z.string().max(16000).default(''),
});

workspaces.post('/workspaces/:ws/projects', async c => {
  const ws = await workspaceAccess(c, c.req.param('ws'), 'editor');
  const body = await json(c, NewProject);
  if (modeComingSoon(body.mode)) fail(422, VIDEO_COMING_SOON, 'coming_soon');
  const sql = c.get('sql'), user = c.get('user');
  const [preset] = body.preset_id
    ? await sql`SELECT id, name FROM rule_presets WHERE id = ${body.preset_id} AND workspace_id = ${ws.id}`
    : await sql`SELECT id, name FROM rule_presets WHERE workspace_id = ${ws.id} ORDER BY is_default DESC, created_at LIMIT 1`;
  if (!preset) fail(422, 'Pick a rule preset from this workspace', 'no_preset');
  const [dupe] = await sql`SELECT 1 FROM projects WHERE workspace_id = ${ws.id} AND key = ${body.key}`;
  if (dupe) fail(409, `The key ${body.key} is already used in this workspace`, 'duplicate_key');
  const [p] = await sql<{ id: string }[]>`
    INSERT INTO projects (workspace_id, key, name, description, mode, aspect_ratio, source_language, rule_preset_id,
                          budget_usd, instructions, lead_user_id, created_by)
    VALUES (${ws.id}, ${body.key}, ${body.name}, ${body.description}, ${body.mode}, ${body.aspect_ratio}, ${body.source_language},
            ${preset.id}, ${body.budget_usd}, ${body.instructions}, ${user.id}, ${user.id})
    RETURNING id`;
  await sql`INSERT INTO timelines (project_id, language) VALUES (${p.id}, ${body.source_language})`;
  await sql`
    INSERT INTO memory_files (workspace_id, project_id, path, content, updated_by_kind, updated_by_user_id)
    VALUES (${ws.id}, ${p.id}, 'MEMORY.md',
            ${`# ${body.name}\n\nIndex of this project's memory. Threads read; only the coordinator writes, after a person approves.\n\nPreset: ${preset.name}.`},
            'user', ${user.id})`;
  await sql`
    INSERT INTO coordinator_messages (project_id, author_kind, body)
    VALUES (${p.id}, 'coordinator', ${`I run ${body.name}. Tell me what you want made and I will open threads for it, then report back here.`})`;
  return c.json({ id: p.id }, 201);
});

workspaces.get('/workspaces/:ws/threads', async c => {
  const ws = await workspaceAccess(c, c.req.param('ws'));
  const sql = c.get('sql');
  return c.json(await listThreads(sql, sql`p.workspace_id = ${ws.id}`));
});

workspaces.get('/workspaces/:ws/threads/:ref', async c => {
  const ws = await workspaceAccess(c, c.req.param('ws'));
  const sql = c.get('sql');
  const ref = parseThreadRef(c.req.param('ref'));
  if (!ref) fail(404, 'Thread not found');
  const [t] = await sql<{ id: string }[]>`
    SELECT t.id FROM threads t JOIN projects p ON p.id = t.project_id
    WHERE p.workspace_id = ${ws.id} AND p.key = ${ref!.key} AND t.number = ${ref!.number}`;
  if (!t) fail(404, 'Thread not found');
  return c.json(await threadDetail(sql, t.id));
});

workspaces.get('/workspaces/:ws/inbox', async c => {
  const ws = await workspaceAccess(c, c.req.param('ws'));
  const sql = c.get('sql');
  const threads = await listThreads(sql, sql`p.workspace_id = ${ws.id} AND (t.status IN ('waiting_on_you','ready_for_review','failed')
    OR EXISTS (SELECT 1 FROM decisions d WHERE d.thread_id = t.id AND d.status = 'pending'))`);
  const decisions = await sql`
    SELECT d.id, d.thread_id, d.question, d.gate, d.created_at FROM decisions d
    JOIN threads t ON t.id = d.thread_id JOIN projects p ON p.id = t.project_id
    WHERE p.workspace_id = ${ws.id} AND d.status = 'pending' ORDER BY d.created_at DESC`;
  return c.json({ threads, decisions });
});

workspaces.get('/workspaces/:ws/characters', async c => {
  const ws = await workspaceAccess(c, c.req.param('ws'));
  const sql = c.get('sql');
  return c.json(await sql`
    SELECT ch.id, ch.slug, ch.name, ch.name_native, ch.role, ch.visual_description, ch.wardrobe, ch.depiction, ch.depiction_rules,
           ch.token, ch.palette, ch.voice_ids, ch.do_not_change, ch.updated_at,
           coalesce((SELECT json_agg(json_build_object('id', p.id, 'key', p.key, 'name', p.name, 'color', p.color) ORDER BY p.created_at)
                     FROM project_cast pc JOIN projects p ON p.id = pc.project_id WHERE pc.character_id = ch.id), '[]') AS projects,
           (SELECT count(*)::int FROM shots sh WHERE ch.id = ANY (sh.character_ids)) AS shot_count
    FROM characters ch WHERE ch.workspace_id = ${ws.id} ORDER BY ch.created_at`);
});

const CharacterBody = z.object({
  name: z.string().min(1).max(120),
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,60}$/).optional(),
  name_native: z.string().max(120).default(''),
  role: z.string().max(80).default(''),
  visual_description: z.string().max(4000).default(''),
  wardrobe: z.array(z.string().max(300)).max(20).default([]),
  depiction: z.enum(DEPICTIONS).default('full'),
  depiction_rules: z.array(z.string().max(300)).max(20).default([]),
  token: z.string().max(60).nullable().default(null),
  do_not_change: z.array(z.string().max(300)).max(20).default([]),
});

workspaces.post('/workspaces/:ws/characters', async c => {
  const ws = await workspaceAccess(c, c.req.param('ws'), 'editor');
  const b = await json(c, CharacterBody);
  const sql = c.get('sql');
  const slug = b.slug || b.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'character';
  const [dupe] = await sql`SELECT 1 FROM characters WHERE workspace_id = ${ws.id} AND slug = ${slug}`;
  if (dupe) fail(409, 'A character with that name already exists', 'duplicate_slug');
  const [row] = await sql`
    INSERT INTO characters (workspace_id, slug, name, name_native, role, visual_description, wardrobe, depiction, depiction_rules, token, do_not_change)
    VALUES (${ws.id}, ${slug}, ${b.name}, ${b.name_native}, ${b.role}, ${b.visual_description}, ${b.wardrobe}, ${b.depiction},
            ${b.depiction_rules}, ${b.token}, ${b.do_not_change})
    RETURNING id`;
  return c.json(row, 201);
});

workspaces.patch('/characters/:id', async c => {
  const id = c.req.param('id');
  if (!UUID_RE.test(id)) fail(404, 'Character not found');
  const sql = c.get('sql');
  const [ch] = await sql<{ workspace_id: string }[]>`SELECT workspace_id FROM characters WHERE id = ${id}`;
  if (!ch) fail(404, 'Character not found');
  await workspaceAccess(c, ch.workspace_id, 'editor');
  const b = await json(c, CharacterBody.partial().strict());
  const cols = Object.keys(b) as (keyof typeof b)[];
  if (!cols.length) return c.json({ ok: true });
  await sql`UPDATE characters SET ${sql(b as Record<string, unknown>, ...cols)} WHERE id = ${id}`;
  return c.json({ ok: true });
});

workspaces.get('/workspaces/:ws/agents', async c => {
  const ws = await workspaceAccess(c, c.req.param('ws'));
  const sql = c.get('sql');
  return c.json(await sql`
    SELECT a.id, a.slug, a.name, a.abbrev, a.color, a.thread_type, a.description, a.system_prompt, a.model, a.tools, a.skills,
           a.memory_access, a.default_budget_usd::float8 AS default_budget_usd, a.workspace_id IS NULL AS platform,
           (SELECT count(*)::int FROM threads t JOIN projects p ON p.id = t.project_id WHERE t.agent_id = a.id AND p.workspace_id = ${ws.id}) AS runs,
           (SELECT count(*)::int FROM threads t JOIN projects p ON p.id = t.project_id
              WHERE t.agent_id = a.id AND p.workspace_id = ${ws.id} AND t.status = 'working') AS working
    FROM agent_definitions a WHERE a.workspace_id IS NULL OR a.workspace_id = ${ws.id}
    ORDER BY a.workspace_id NULLS FIRST, a.created_at`);
});

workspaces.get('/workspaces/:ws/presets', async c => {
  const ws = await workspaceAccess(c, c.req.param('ws'));
  const sql = c.get('sql');
  return c.json(await sql`
    SELECT rp.id, rp.slug, rp.name, rp.description, rp.rules, rp.is_default,
           coalesce((SELECT json_agg(json_build_object('id', p.id, 'key', p.key, 'name', p.name, 'color', p.color, 'overrides', p.rule_overrides))
                     FROM projects p WHERE p.rule_preset_id = rp.id), '[]') AS projects
    FROM rule_presets rp WHERE rp.workspace_id = ${ws.id} ORDER BY rp.is_default DESC, rp.created_at`);
});

const PresetPatch = z.object({
  name: z.string().min(1).max(80).optional(),
  description: z.string().max(500).optional(),
  rules: RuleSetSchema.optional(),
}).strict();

workspaces.patch('/presets/:id', async c => {
  const id = c.req.param('id');
  if (!UUID_RE.test(id)) fail(404, 'Preset not found');
  const sql = c.get('sql');
  const [rp] = await sql<{ workspace_id: string }[]>`SELECT workspace_id FROM rule_presets WHERE id = ${id}`;
  if (!rp) fail(404, 'Preset not found');
  await workspaceAccess(c, rp.workspace_id, 'admin');
  const b = await json(c, PresetPatch);
  if (b.name !== undefined) await sql`UPDATE rule_presets SET name = ${b.name} WHERE id = ${id}`;
  if (b.description !== undefined) await sql`UPDATE rule_presets SET description = ${b.description} WHERE id = ${id}`;
  if (b.rules) await sql`UPDATE rule_presets SET rules = ${sql.json(b.rules as never)} WHERE id = ${id}`;
  return c.json({ ok: true });
});

workspaces.get('/workspaces/:ws/assets', async c => {
  const ws = await workspaceAccess(c, c.req.param('ws'));
  const sql = c.get('sql');
  const kind = c.req.query('kind');
  const kinds = kind === 'audio' ? ['audio_voice', 'audio_sfx', 'audio_music', 'audio_recitation'] : kind ? [kind] : null;
  return c.json(await sql`
    SELECT a.id, a.kind, a.role, a.mime_type, a.status, a.width, a.height, a.duration_ms, a.license, a.license_credit,
           a.created_at, a.provenance->>'prompt' AS prompt, a.provenance->>'model_id' AS model_id,
           (a.provenance->>'stub')::boolean AS stub,
           p.key AS project_key, p.name AS project_name, p.color AS project_color, sh.number AS shot_number,
           l.source_ref AS line_ref
    FROM assets a LEFT JOIN projects p ON p.id = a.project_id LEFT JOIN shots sh ON sh.id = a.shot_id
    LEFT JOIN lines l ON l.id = a.line_id
    WHERE a.workspace_id = ${ws.id} ${kinds ? sql`AND a.kind = ANY (${kinds})` : sql``}
    ORDER BY a.created_at DESC LIMIT 200`);
});

workspaces.get('/workspaces/:ws/scripts', async c => {
  const ws = await workspaceAccess(c, c.req.param('ws'));
  const sql = c.get('sql');
  return c.json(await sql`
    SELECT s.id, s.version, s.title, s.status, s.language, s.source_ref, s.updated_at, p.id AS project_id, p.key AS project_key,
           p.name AS project_name, p.color AS project_color,
           (SELECT count(*)::int FROM scenes sc WHERE sc.script_id = s.id) AS scene_count,
           (SELECT coalesce(sum(array_length(regexp_split_to_array(btrim(l.text), '\\s+'), 1)), 0)::int
              FROM lines l JOIN scenes sc ON sc.id = l.scene_id WHERE sc.script_id = s.id AND btrim(l.text) <> '') AS words
    FROM scripts s JOIN projects p ON p.id = s.project_id
    WHERE p.workspace_id = ${ws.id} ORDER BY s.updated_at DESC`);
});

workspaces.get('/workspaces/:ws/search', async c => {
  const ws = await workspaceAccess(c, c.req.param('ws'));
  const sql = c.get('sql');
  const q = (c.req.query('q') || '').trim().slice(0, 80);
  if (!q) return c.json({ projects: [], threads: [], characters: [] });
  const like = `%${q.replace(/[%_\\]/g, m => '\\' + m)}%`;
  const [projects, threads, characters] = await Promise.all([
    sql`SELECT id, key, name, color, mode FROM projects WHERE workspace_id = ${ws.id} AND (name ILIKE ${like} OR key ILIKE ${like}) LIMIT 8`,
    listThreads(sql, sql`p.workspace_id = ${ws.id} AND (t.title ILIKE ${like} OR (p.key || '-' || t.number) ILIKE ${like})`),
    sql`SELECT id, slug, name, depiction FROM characters WHERE workspace_id = ${ws.id} AND name ILIKE ${like} LIMIT 8`,
  ]);
  return c.json({ projects, threads: threads.slice(0, 10), characters });
});
