import { Hono } from 'hono';
import { z } from 'zod';
import { AGENT_FOR_TYPE, PROJECT_STATUSES, THREAD_TYPES, THREAD_TYPE_LABEL, UUID_RE, VIDEO_COMING_SOON, parseThreadRef, threadTypeComingSoon } from '../../shared/domain';
import { RuleOverridesSchema, RuleSetSchema, effectiveRules } from '../../shared/rules';
import { dbRuleError, fail, json, projectAccess, type AppEnv } from '../context';
import { reply } from '../coordinator';
import { connectedLlm } from '../providers/registry';
import { listThreads, readiness } from '../queries';

export const projects = new Hono<AppEnv>();

projects.get('/projects/:id', async c => {
  const p = await projectAccess(c, c.req.param('id'));
  const sql = c.get('sql');
  const [row] = await sql`
    SELECT p.id, p.key, p.name, p.name_native, p.description, p.source_note, p.color, p.mode, p.status, p.target_duration_s,
           p.aspect_ratio, p.source_language, p.dub_languages, p.subtitle_languages, p.rule_overrides, p.instructions,
           p.budget_usd::float8 AS budget_usd, s.spent_usd::float8 AS spent_usd, p.target_date, p.created_at,
           w.slug AS workspace_slug, w.name AS workspace_name,
           st.name AS style_name, st.token AS style_token,
           u.display_name AS lead_name, u.initials AS lead_initials, u.color AS lead_color,
           rp.id AS preset_id, rp.name AS preset_name, rp.rules AS preset_rules
    FROM projects p JOIN workspaces w ON w.id = p.workspace_id JOIN project_spend s ON s.project_id = p.id
    JOIN rule_presets rp ON rp.id = p.rule_preset_id
    LEFT JOIN styles st ON st.id = p.style_id LEFT JOIN users u ON u.id = p.lead_user_id
    WHERE p.id = ${p.id}`;
  const rules = effectiveRules(RuleSetSchema.parse(row.preset_rules), RuleOverridesSchema.parse(row.rule_overrides));
  const cast = await sql`
    SELECT ch.id, ch.slug, ch.name, ch.name_native, ch.role, ch.depiction, ch.token, ch.palette
    FROM project_cast pc JOIN characters ch ON ch.id = pc.character_id WHERE pc.project_id = ${p.id} ORDER BY ch.created_at`;
  const memory = await sql`
    SELECT path, version, updated_by_kind, updated_at FROM memory_files WHERE project_id = ${p.id} ORDER BY path = 'MEMORY.md' DESC, path`;
  const gates = await sql`
    SELECT DISTINCT ON (d.gate) d.gate, d.status, d.answered_option, d.options, u.display_name AS answered_by, d.answered_at
    FROM decisions d JOIN threads t ON t.id = d.thread_id LEFT JOIN users u ON u.id = d.answered_by_user_id
    WHERE t.project_id = ${p.id} AND d.gate IS NOT NULL ORDER BY d.gate, d.created_at DESC`;
  const imported = await sql`
    SELECT id, role, license_credit, duration_ms, created_at FROM assets
    WHERE project_id = ${p.id} AND kind = 'audio_music' AND license <> 'generated' ORDER BY created_at DESC`;
  return c.json({ ...row, role: p.role, rules, cast, memory, gates, imported_music: imported, readiness: await readiness(sql, p.id) });
});

const ProjectPatch = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(2000),
  status: z.enum(PROJECT_STATUSES),
  instructions: z.string().max(16000),
  budget_usd: z.number().min(0).max(1_000_000),
  rule_preset_id: z.string().regex(UUID_RE),
  rule_overrides: RuleOverridesSchema,
}).partial().strict();

projects.patch('/projects/:id', async c => {
  const p = await projectAccess(c, c.req.param('id'), 'editor');
  const b = await json(c, ProjectPatch);
  const sql = c.get('sql'), user = c.get('user');
  const changes: string[] = [];
  await sql.begin(async tx => {
    for (const [k, v] of Object.entries(b)) {
      if (k === 'rule_overrides') {
        await tx`UPDATE projects SET rule_overrides = ${tx.json(v as never)} WHERE id = ${p.id}`;
        const keys = Object.keys(v as object);
        changes.push(keys.length ? `rule overrides set for ${keys.join(', ').replace(/_/g, ' ')}` : 'rule overrides cleared');
      } else if (k === 'rule_preset_id') {
        const [rp] = await tx<{ name: string }[]>`SELECT name FROM rule_presets WHERE id = ${v as string} AND workspace_id = ${p.workspace_id}`;
        if (!rp) fail(422, 'That preset is not in this workspace', 'bad_preset');
        await tx`UPDATE projects SET rule_preset_id = ${v as string} WHERE id = ${p.id}`;
        changes.push(`preset changed to ${rp.name}`);
      } else {
        await tx`UPDATE projects SET ${tx({ [k]: v } as Record<string, unknown>, k)} WHERE id = ${p.id}`;
      }
    }
    if (changes.length) {
      await tx`INSERT INTO coordinator_messages (project_id, author_kind, body)
               VALUES (${p.id}, 'system', ${`${user.display_name} changed the rules: ${changes.join('; ')}. Threads read the new rules from their next step.`})`;
    }
  });
  return c.json({ ok: true });
});

projects.get('/projects/:id/threads', async c => {
  const p = await projectAccess(c, c.req.param('id'));
  const sql = c.get('sql');
  return c.json(await listThreads(sql, sql`t.project_id = ${p.id}`));
});

const NewThread = z.object({
  title: z.string().min(1).max(200),
  type: z.enum(THREAD_TYPES).default('general'),
  brief: z.string().max(8000).default(''),
  depends_on: z.array(z.string()).max(20).default([]),
  budget_usd: z.number().min(0).max(10_000).optional(),
});

projects.post('/projects/:id/threads', async c => {
  const p = await projectAccess(c, c.req.param('id'), 'editor');
  const b = await json(c, NewThread);
  if (threadTypeComingSoon(b.type)) fail(422, `${THREAD_TYPE_LABEL[b.type]} threads need video generation. ${VIDEO_COMING_SOON}`, 'coming_soon');
  const sql = c.get('sql'), user = c.get('user');
  const [agent] = await sql<{ id: string; model: string; default_budget_usd: number }[]>`
    SELECT id, model, default_budget_usd::float8 AS default_budget_usd FROM agent_definitions
    WHERE workspace_id IS NULL AND slug = ${AGENT_FOR_TYPE[b.type]}`;
  const depIds: string[] = [];
  for (const ref of b.depends_on) {
    const r = parseThreadRef(ref);
    const [d] = r ? await sql<{ id: string }[]>`SELECT id FROM threads WHERE project_id = ${p.id} AND number = ${r.number}` : [];
    if (!d || r!.key !== p.key) fail(422, `Unknown thread ${ref}`, 'bad_dependency');
    depIds.push(d.id);
  }
  const t = await sql.begin(async tx => {
    const [t] = await tx<{ id: string; number: number }[]>`
      INSERT INTO threads (project_id, type, title, brief, status, agent_id, model, budget_usd, started_by_kind, started_by_user_id)
      VALUES (${p.id}, ${b.type}, ${b.title}, ${b.brief}, 'queued', ${agent?.id ?? null}, ${agent?.model ?? null},
              ${b.budget_usd ?? agent?.default_budget_usd ?? 5}, 'user', ${user.id})
      RETURNING id, number`;
    for (const d of depIds) await tx`INSERT INTO thread_dependencies (thread_id, depends_on_thread_id) VALUES (${t.id}, ${d})`;
    await tx`INSERT INTO thread_events (thread_id, kind, author_kind, body) VALUES (${t.id}, 'system', 'system', ${`${user.display_name} started this thread.`})`;
    return t;
  });
  return c.json({ id: t.id, ref: `${p.key}-${t.number}` }, 201);
});

projects.get('/projects/:id/script', async c => {
  const p = await projectAccess(c, c.req.param('id'));
  const sql = c.get('sql');
  const [script] = await sql`
    SELECT s.id, s.version, s.title, s.status, s.language, s.logline, s.source_ref, s.locked_at, u.display_name AS locked_by
    FROM current_scripts s LEFT JOIN users u ON u.id = s.locked_by_user_id WHERE s.project_id = ${p.id}`;
  if (!script) return c.json({ script: null, scenes: [], versions: 0 });
  const [{ versions }] = await sql<{ versions: number }[]>`SELECT count(*)::int AS versions FROM scripts WHERE project_id = ${p.id}`;
  const scenes = await sql`
    SELECT sc.id, sc.number, sc.title, sc.slug, sc.summary, sc.time_of_day, sc.target_duration_s, sc.ambience,
      coalesce((SELECT json_agg(json_build_object(
        'id', l.id, 'ord', l.ord, 'kind', l.kind, 'speaker', l.speaker_label, 'text', l.text, 'direction', l.direction,
        'source_ref', l.source_ref,
        'recording', (SELECT json_build_object('id', a.id, 'license', a.license, 'credit', a.license_credit,
                                               'duration_ms', a.duration_ms, 'source', a.provenance->>'source', 'created_at', a.created_at)
                      FROM assets a WHERE a.line_id = l.id AND a.kind = 'audio_recitation' AND a.status = 'selected'),
        'voice', (SELECT json_build_object('id', a.id, 'duration_ms', a.duration_ms, 'stub', (a.provenance->>'stub')::boolean)
                  FROM assets a WHERE a.line_id = l.id AND a.kind = 'audio_voice' AND a.status <> 'rejected'
                  ORDER BY a.created_at DESC LIMIT 1)
      ) ORDER BY l.ord) FROM lines l WHERE l.scene_id = sc.id), '[]') AS lines
    FROM scenes sc WHERE sc.script_id = ${script.id} ORDER BY sc.number`;
  return c.json({ script, scenes, versions });
});

projects.get('/projects/:id/storyboard', async c => {
  const p = await projectAccess(c, c.req.param('id'));
  const sql = c.get('sql');
  return c.json(await sql`
    SELECT sc.number AS scene_number, sc.title AS scene_title, sc.slug AS scene_slug,
      coalesce((SELECT json_agg(json_build_object(
        'id', sh.id, 'number', sh.number, 'description', sh.description, 'prompt', sh.prompt, 'camera', sh.camera,
        'duration_ms', sh.duration_ms, 'status', sh.status, 'keyframe_asset_id', sh.keyframe_asset_id,
        'characters', (SELECT coalesce(json_agg(json_build_object('name', ch.name, 'depiction', ch.depiction)), '[]')
                       FROM characters ch WHERE ch.id = ANY (sh.character_ids)),
        'candidates', (SELECT coalesce(json_agg(json_build_object('id', a.id, 'status', a.status) ORDER BY a.created_at), '[]')
                       FROM assets a WHERE a.shot_id = sh.id AND a.kind = 'image' AND a.status <> 'rejected'),
        'needs_recording', EXISTS (SELECT 1 FROM missing_recitations(${p.id}) m WHERE m.line_id = ANY (sh.line_ids))
      ) ORDER BY string_to_array(sh.number, '.')::int[]) FROM shots sh WHERE sh.scene_id = sc.id), '[]') AS shots
    FROM current_scripts cs JOIN scenes sc ON sc.script_id = cs.id
    WHERE cs.project_id = ${p.id} ORDER BY sc.number`);
});

projects.post('/shots/:id/keyframe', async c => {
  const id = c.req.param('id');
  if (!UUID_RE.test(id)) fail(404, 'Shot not found');
  const sql = c.get('sql');
  const [sh] = await sql<{ project_id: string }[]>`SELECT project_id FROM shots WHERE id = ${id}`;
  if (!sh) fail(404, 'Shot not found');
  await projectAccess(c, sh.project_id, 'editor');
  const { asset_id } = await json(c, z.object({ asset_id: z.string().regex(UUID_RE) }));
  const [a] = await sql`SELECT 1 FROM assets WHERE id = ${asset_id} AND shot_id = ${id} AND kind = 'image'`;
  if (!a) fail(422, 'That image is not a candidate for this shot');
  await sql.begin(async tx => {
    await tx`UPDATE assets SET status = 'candidate' WHERE shot_id = ${id} AND kind = 'image' AND status = 'selected'`;
    await tx`UPDATE assets SET status = 'selected' WHERE id = ${asset_id}`;
    await tx`UPDATE shots SET keyframe_asset_id = ${asset_id}, status = 'approved' WHERE id = ${id}`;
  });
  return c.json({ ok: true });
});

projects.get('/projects/:id/memory', async c => {
  const p = await projectAccess(c, c.req.param('id'));
  const sql = c.get('sql');
  const files = await sql`
    SELECT m.path, m.content, m.version, m.updated_by_kind, m.updated_at, u.display_name AS updated_by, a.display_name AS approved_by,
           m.project_id IS NULL AS workspace_level
    FROM memory_files m LEFT JOIN users u ON u.id = m.updated_by_user_id LEFT JOIN users a ON a.id = m.approved_by_user_id
    WHERE m.project_id = ${p.id} OR (m.project_id IS NULL AND m.workspace_id = ${p.workspace_id})
    ORDER BY m.project_id IS NULL, m.path = 'MEMORY.md' DESC, m.path`;
  return c.json(files);
});

projects.put('/projects/:id/memory', async c => {
  const p = await projectAccess(c, c.req.param('id'), 'editor');
  const b = await json(c, z.object({ path: z.string().regex(/^(MEMORY\.md|[a-z0-9][a-z0-9_./-]*\.md)$/).max(120), content: z.string().max(64000) }));
  const sql = c.get('sql'), user = c.get('user');
  await sql`
    INSERT INTO memory_files (workspace_id, project_id, path, content, updated_by_kind, updated_by_user_id)
    VALUES (${p.workspace_id}, ${p.id}, ${b.path}, ${b.content}, 'user', ${user.id})
    ON CONFLICT (workspace_id, project_id, path)
    DO UPDATE SET content = EXCLUDED.content, updated_by_kind = 'user', updated_by_user_id = EXCLUDED.updated_by_user_id, approved_by_user_id = NULL`;
  return c.json({ ok: true });
});

projects.get('/projects/:id/messages', async c => {
  const p = await projectAccess(c, c.req.param('id'));
  const sql = c.get('sql');
  return c.json(await sql`
    SELECT m.id::text AS id, m.author_kind, m.body, m.refs, m.memory_path, m.created_at,
           u.display_name AS user_name, u.initials AS user_initials, u.color AS user_color,
           coalesce((SELECT json_agg(json_build_object('ref', r.ref, 'id', t.id, 'title', t.title, 'status', t.status,
                                                       'agent_abbrev', a.abbrev, 'agent_color', a.color, 'agent_name', a.name))
                     FROM jsonb_array_elements_text(m.refs) AS r(ref)
                     JOIN threads t ON t.project_id = m.project_id AND (${p.key}::text || '-' || t.number) = r.ref
                     LEFT JOIN agent_definitions a ON a.id = t.agent_id), '[]') AS threads
    FROM coordinator_messages m LEFT JOIN users u ON u.id = m.author_user_id
    WHERE m.project_id = ${p.id} ORDER BY m.created_at, m.id`);
});

projects.post('/projects/:id/messages', async c => {
  const p = await projectAccess(c, c.req.param('id'), 'editor');
  const { body } = await json(c, z.object({ body: z.string().trim().min(1).max(8000) }));
  const sql = c.get('sql'), user = c.get('user');
  await sql`INSERT INTO coordinator_messages (project_id, author_kind, author_user_id, body) VALUES (${p.id}, 'user', ${user.id}, ${body})`;
  const r = await reply(sql, p.id, user.id, body, connectedLlm(c.env));
  await sql`INSERT INTO coordinator_messages (project_id, author_kind, body, refs) VALUES (${p.id}, 'coordinator', ${r.body}, ${sql.json(r.refs)})`;
  return c.json({ reply: r.body, created: r.created, mode: r.mode }, 201);
});

projects.get('/projects/:id/readiness', async c => {
  const p = await projectAccess(c, c.req.param('id'));
  return c.json(await readiness(c.get('sql'), p.id));
});

projects.post('/projects/:id/renders', async c => {
  const p = await projectAccess(c, c.req.param('id'), 'editor');
  const sql = c.get('sql'), user = c.get('user');
  const { language } = await json(c, z.object({ language: z.string().min(2).max(10).optional() }));
  const r = await readiness(sql, p.id);
  const [proj] = await sql<{ source_language: string }[]>`SELECT source_language FROM projects WHERE id = ${p.id}`;
  const lang = language || proj.source_language;
  if (!r.ready) {
    const [row] = await sql`
      INSERT INTO renders (project_id, language, status, blocked_reason, requested_by)
      VALUES (${p.id}, ${lang}, 'blocked', ${sql.json({ blockers: r.blockers } as never)}, ${user.id}) RETURNING id`;
    return c.json({ id: row.id, status: 'blocked', blockers: r.blockers, message: 'Render blocked: recitation recordings are missing.' }, 409);
  }
  try {
    const [row] = await sql`INSERT INTO renders (project_id, language, status, requested_by) VALUES (${p.id}, ${lang}, 'queued', ${user.id}) RETURNING id`;
    return c.json({ id: row.id, status: 'queued' }, 201);
  } catch (e) {
    const rule = dbRuleError(e);
    if (rule) return c.json({ status: 'blocked', code: rule.code, message: rule.message }, rule.status);
    throw e;
  }
});

projects.get('/projects/:id/assets', async c => {
  const p = await projectAccess(c, c.req.param('id'));
  const sql = c.get('sql');
  return c.json(await sql`
    SELECT a.id, a.kind, a.role, a.mime_type, a.status, a.duration_ms, a.license, a.license_credit, a.created_at,
           a.provenance->>'prompt' AS prompt, sh.number AS shot_number, l.source_ref AS line_ref
    FROM assets a LEFT JOIN shots sh ON sh.id = a.shot_id LEFT JOIN lines l ON l.id = a.line_id
    WHERE a.project_id = ${p.id} ORDER BY a.created_at DESC LIMIT 200`);
});
