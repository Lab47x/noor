// Renders: start one (blocked while a recitation line has no recording), follow its progress, and list the
// finished files (MP4, WAV mix, SRT subtitles).
import { Hono } from 'hono';
import { z } from 'zod';
import { UUID_RE } from '../../shared/domain';
import { dbRuleError, fail, json, projectAccess, type AppEnv } from '../context';
import { readiness } from '../queries';
import { startRender } from '../render';

export const renders = new Hono<AppEnv>();

renders.post('/projects/:id/renders', async c => {
  const p = await projectAccess(c, c.req.param('id'), 'editor');
  const sql = c.get('sql'), user = c.get('user');
  const { language } = await json(c, z.object({ language: z.string().min(2).max(10).optional() }));
  const [proj] = await sql<{ source_language: string; dub_languages: string[] }[]>`SELECT source_language, dub_languages FROM projects WHERE id = ${p.id}`;
  const lang = language || proj.source_language;
  if (lang !== proj.source_language && !proj.dub_languages.includes(lang)) fail(422, `${lang} is not one of this project's languages`);
  const r = await readiness(sql, p.id);
  if (!r.ready) {
    const [row] = await sql`
      INSERT INTO renders (project_id, language, status, blocked_reason, requested_by)
      VALUES (${p.id}, ${lang}, 'blocked', ${sql.json({ blockers: r.blockers } as never)}, ${user.id}) RETURNING id`;
    return c.json({ id: row.id, status: 'blocked', blockers: r.blockers, message: 'Render blocked: recitation recordings are missing.' }, 409);
  }
  try {
    const out = await startRender(sql, c.env, { projectId: p.id, language: lang, userId: user.id });
    return c.json(out, 201);
  } catch (e) {
    const rule = dbRuleError(e);
    if (rule) return c.json({ status: 'blocked', code: rule.code, message: rule.message }, rule.status);
    throw e;
  }
});

const RENDER_COLUMNS = (sql: AppEnv['Variables']['sql']) => sql`
  r.id, r.language, r.status, r.progress, r.stage, r.error, r.outputs, r.loudness_lufs::float AS loudness_lufs, r.duration_ms, r.encoder,
  r.created_at, r.updated_at, r.blocked_reason, u.display_name AS requested_by_name,
  (SELECT a.bytes::float8 FROM assets a WHERE a.id = (r.outputs->>'mp4')::uuid) AS mp4_bytes`;

renders.get('/projects/:id/renders', async c => {
  const p = await projectAccess(c, c.req.param('id'));
  const sql = c.get('sql');
  const rows = await sql`
    SELECT ${RENDER_COLUMNS(sql)} FROM renders r LEFT JOIN users u ON u.id = r.requested_by
    WHERE r.project_id = ${p.id} ORDER BY r.created_at DESC LIMIT 20`;
  return c.json({ renders: rows, renderer: c.env.RENDERER ? await c.env.RENDERER.status() : null });
});

renders.get('/renders/:id', async c => {
  const id = c.req.param('id');
  if (!UUID_RE.test(id)) fail(404, 'Render not found');
  const sql = c.get('sql');
  const [row] = await sql<{ project_id: string }[]>`
    SELECT r.project_id, ${RENDER_COLUMNS(sql)} FROM renders r LEFT JOIN users u ON u.id = r.requested_by WHERE r.id = ${id}`;
  if (!row) fail(404, 'Render not found');
  await projectAccess(c, row.project_id);
  return c.json(row);
});
