import { Hono } from 'hono';
import { z } from 'zod';
import { PROJECT_STATUSES, THREAD_TYPES, UUID_RE } from '../../shared/domain';
import { RuleOverridesSchema, RuleSetSchema, effectiveRules } from '../../shared/rules';
import { playingAsset, selectAsset } from '../assets';
import { fail, json, projectAccess, type AppEnv, type Tx } from '../context';
import { reply } from '../coordinator';
import { listThreads, readiness } from '../queries';
import { createThread, followUp } from '../threadLifecycle';
import { buildTimeline } from '../timeline';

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
  const t = await createThread(c.get('sql'), {
    projectId: p.id, type: b.type, title: b.title, brief: b.brief, dependsOn: b.depends_on, budgetUsd: b.budget_usd,
    startedBy: { kind: 'user', user: c.get('user') },
  });
  if (!t.ok) return fail(t.status, t.message, t.code);
  return c.json({ id: t.id, ref: t.ref }, 201);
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
      coalesce(scene_link.logical_id, sc.id) AS logical_id, scene_link.state AS continuity_state,
      coalesce((SELECT json_agg(json_build_object(
        'id', l.id, 'ord', l.ord, 'kind', l.kind, 'speaker', l.speaker_label, 'text', l.text, 'direction', l.direction,
        'logical_id', coalesce(line_link.logical_id, l.id), 'continuity_state', line_link.state,
        'source_ref', l.source_ref,
        'recording', (SELECT json_build_object('id', a.id, 'license', a.license, 'credit', a.license_credit,
                                               'duration_ms', a.duration_ms, 'source', a.provenance->>'source', 'created_at', a.created_at)
                      FROM (${playingAsset(sql, { owner: 'line_id', id: sql`l.id`, kind: 'audio_recitation' })}) a),
        'voice', (SELECT json_build_object('id', a.id, 'duration_ms', a.duration_ms, 'stub', (a.provenance->>'stub')::boolean)
                  FROM (${playingAsset(sql, { owner: 'line_id', id: sql`l.id`, kind: 'audio_voice', language: script.language })}) a)
      ) ORDER BY l.ord) FROM lines l LEFT JOIN script_continuity line_link ON line_link.line_id = l.id WHERE l.scene_id = sc.id), '[]') AS lines
    FROM scenes sc LEFT JOIN script_continuity scene_link ON scene_link.scene_id = sc.id
    WHERE sc.script_id = ${script.id} ORDER BY sc.number`;
  // How long each scene plays comes from the timeline, the same clock as Play scene and the render.
  const tl = await buildTimeline(sql, p.id, { language: script.language });
  const playMs = new Map(tl?.scenes.map(sc => [sc.id, sc.duration_ms]));
  return c.json({ script, scenes: scenes.map(sc => ({ ...sc, duration_ms: playMs.get(sc.id) ?? null })), versions });
});

projects.get('/projects/:id/storyboard', async c => {
  const p = await projectAccess(c, c.req.param('id'));
  const sql = c.get('sql');
  const board = await sql<{ scene_id: string; shots: { id: string; duration_ms: number | null }[] }[]>`
    SELECT sc.id AS scene_id, sc.number AS scene_number, sc.title AS scene_title, sc.slug AS scene_slug,
      coalesce((SELECT json_agg(json_build_object(
        'id', sh.id, 'number', sh.number, 'description', sh.description, 'prompt', sh.prompt, 'camera', sh.camera,
        'logical_id', coalesce(shot_link.logical_id, sh.id), 'continuity_state', shot_link.state,
        'duration_ms', sh.duration_ms, 'status', sh.status, 'keyframe_asset_id', sh.keyframe_asset_id,
        'characters', (SELECT coalesce(json_agg(json_build_object('name', ch.name, 'depiction', ch.depiction)), '[]')
                       FROM characters ch WHERE ch.id = ANY (sh.character_ids)),
        'candidates', (SELECT coalesce(json_agg(json_build_object('id', a.id, 'status', a.status) ORDER BY a.created_at), '[]')
                       FROM assets a WHERE a.shot_id = sh.id AND a.kind = 'image' AND a.status <> 'rejected'),
        'playing', (SELECT a.id FROM (${playingAsset(sql, { owner: 'shot_id', id: sql`sh.id`, kind: 'image' })}) a),
        'needs_recording', EXISTS (SELECT 1 FROM missing_recitations(${p.id}) m WHERE m.line_id = ANY (sh.line_ids))
      ) ORDER BY string_to_array(sh.number, '.')::int[]) FROM shots sh
        LEFT JOIN script_continuity shot_link ON shot_link.shot_id = sh.id WHERE sh.scene_id = sc.id), '[]') AS shots
    FROM current_scripts cs JOIN scenes sc ON sc.script_id = cs.id
    WHERE cs.project_id = ${p.id} ORDER BY sc.number`;
  // Shot lengths from the timeline, so they follow the voiced lines like Play scene does.
  const tl = await buildTimeline(sql, p.id);
  const playMs = new Map(tl?.scenes.flatMap(sc => sc.shots.map(sh => [sh.id, sh.duration_ms] as const)));
  for (const sc of board) for (const sh of sc.shots) sh.duration_ms = playMs.get(sh.id) ?? sh.duration_ms;
  const sceneMs = new Map(tl?.scenes.map(sc => [sc.id, sc.duration_ms]));
  return c.json(board.map(sc => ({ ...sc, scene_duration_ms: sceneMs.get(sc.scene_id) ?? null })));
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
    await selectAsset(tx, asset_id);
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
    SELECT m.id::text AS id, m.author_kind, m.body, m.refs, m.memory_path, m.created_at, m.pinned_at, m.handover_id,
           u.display_name AS user_name, u.initials AS user_initials, u.color AS user_color,
           coalesce((SELECT json_agg(json_build_object('ref', r.ref, 'id', t.id, 'title', t.title, 'status', t.status,
                                                       'type', t.type, 'agent_abbrev', a.abbrev, 'agent_color', a.color, 'agent_name', a.name))
                     FROM jsonb_array_elements_text(m.refs) AS r(ref)
                     JOIN threads t ON t.project_id = m.project_id AND (${p.key}::text || '-' || t.number) = r.ref
                     LEFT JOIN agent_definitions a ON a.id = t.agent_id), '[]') AS threads
    FROM coordinator_messages m LEFT JOIN users u ON u.id = m.author_user_id
    WHERE m.project_id = ${p.id} ORDER BY m.created_at, m.id`);
});

// Call with the project locked so two concurrent pins cannot both consume the last space.
async function checkPinRoom(tx: Tx, projectId: string, body: string) {
  const [total] = await tx`SELECT coalesce(sum(length(body)), 0)::int AS n FROM coordinator_messages
    WHERE project_id = ${projectId} AND pinned_at IS NOT NULL`;
  if (total.n + [...body].length > 4000) fail(422, 'Pinned direction is limited to 4,000 characters. Shorten the note or unpin another first.');
}

projects.put('/projects/:id/messages/:message/pin', async c => {
  const p = await projectAccess(c, c.req.param('id'), 'editor');
  const id = c.req.param('message');
  if (!/^\d{1,18}$/.test(id)) fail(404, 'Message not found.');
  const { pinned } = await json(c, z.strictObject({ pinned: z.boolean() }));
  await c.get('sql').begin(async tx => {
    await tx`SELECT id FROM projects WHERE id = ${p.id} FOR UPDATE`;
    const [m] = await tx`SELECT body, pinned_at FROM coordinator_messages
      WHERE project_id = ${p.id} AND id = ${id} AND author_kind = 'user'`;
    if (!m) fail(404, 'Creator message not found.');
    if (!!m.pinned_at === pinned) return;
    if (pinned) await checkPinRoom(tx, p.id, m.body);
    await tx`UPDATE coordinator_messages SET pinned_at = CASE WHEN ${pinned} THEN now() ELSE NULL END,
      pinned_by = ${pinned ? c.get('user').id : null} WHERE id = ${id} AND project_id = ${p.id}`;
  });
  return c.json({ pinned });
});

projects.post('/projects/:id/messages', async c => {
  const p = await projectAccess(c, c.req.param('id'), 'editor');
  const { body, thread_id, pin } = await json(c, z.strictObject({
    body: z.string().trim().min(1).max(8000), thread_id: z.uuid().optional(), pin: z.literal(true).optional(),
  }));
  const sql = c.get('sql'), user = c.get('user');
  if (pin && thread_id) fail(422, 'Choose a project direction or a reply.');
  if (thread_id || pin) {
    const reply = await sql.begin(async tx => {
      let ref: string | undefined;
      if (thread_id) {
        const [t] = await tx`SELECT number FROM threads WHERE id = ${thread_id} AND project_id = ${p.id} FOR UPDATE`;
        if (!t) fail(404, 'Work not found in this project.');
        ref = p.key + '-' + t.number;
        await followUp(tx, thread_id, { body, userId: user.id, via: 'project_chat' });
      } else {
        await tx`SELECT id FROM projects WHERE id = ${p.id} FOR UPDATE`;
        await checkPinRoom(tx, p.id, body);
      }
      const receipt = ref ? 'Added your change to ' + ref + '. It will apply on the next run.'
        : 'Pinned for future project conversations, writing and image prompts. Existing work is unchanged.';
      await tx`INSERT INTO coordinator_messages (project_id, author_kind, author_user_id, body, pinned_at, pinned_by)
        VALUES (${p.id}, 'user', ${user.id}, ${body}, CASE WHEN ${!!pin} THEN now() ELSE NULL END, ${pin ? user.id : null})`;
      await tx`INSERT INTO coordinator_messages (project_id, author_kind, body, refs)
        VALUES (${p.id}, 'coordinator', ${receipt}, ${tx.json(ref ? [ref] : [])})`;
      return receipt;
    });
    return c.json({ reply, mode: 'offline', created: [] }, 201);
  }
  await sql`INSERT INTO coordinator_messages (project_id, author_kind, author_user_id, body) VALUES (${p.id}, 'user', ${user.id}, ${body})`;
  const r = await reply(sql, c.env, p.id, user.id, body);
  await sql`INSERT INTO coordinator_messages (project_id, author_kind, body, refs) VALUES (${p.id}, 'coordinator', ${r.body}, ${sql.json(r.refs)})`;
  return c.json({ reply: r.body, created: r.created, mode: r.mode }, 201);
});

projects.get('/projects/:id/readiness', async c => {
  const p = await projectAccess(c, c.req.param('id'));
  return c.json(await readiness(c.get('sql'), p.id));
});

projects.get('/projects/:id/assets', async c => {
  const p = await projectAccess(c, c.req.param('id'));
  const sql = c.get('sql');
  return c.json(await sql`
    SELECT a.id, a.kind, a.role, a.mime_type, a.status, a.duration_ms, a.license, a.license_credit, a.created_at,
           a.provenance->>'prompt' AS prompt, sh.number AS shot_number, l.source_ref AS line_ref
    FROM assets a LEFT JOIN shots sh ON sh.id = a.shot_id LEFT JOIN lines l ON l.id = a.line_id
    WHERE a.project_id = ${p.id} AND a.reused_from_asset_id IS NULL ORDER BY a.created_at DESC LIMIT 200`);
});
