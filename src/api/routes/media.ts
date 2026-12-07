import { Hono } from 'hono';
import { z } from 'zod';
import { CAPABILITIES, UUID_RE } from '../../shared/domain';
import { RECITATION_RULE } from '../../shared/rules';
import { dbRuleError, fail, json, projectAccess, workspaceAccess, type AppEnv } from '../context';
import { runJob } from '../jobs';
import { providerStatus } from '../providers/registry';
import { workspaceSettings } from './mediaProviders';

export const media = new Hono<AppEnv>();

export const MAX_RECORDING_BYTES = 50 * 1024 * 1024;
export const AUDIO_TYPES = /^audio\/(webm|ogg|mpeg|mp3|mp4|aac|wav|x-wav|wave|flac|x-m4a|m4a)(;.*)?$/;

/**
 * Attach a recitation recording to a recitation line. This is the only way recitation audio enters Noor:
 * a person records it in the browser or imports a file. Imports need a credit line.
 */
media.post('/lines/:id/recording', async c => {
  const id = c.req.param('id');
  if (!UUID_RE.test(id)) fail(404, 'Line not found');
  const sql = c.get('sql'), user = c.get('user');
  const [line] = await sql<{ id: string; kind: string; project_id: string; source_ref: string }[]>`
    SELECT l.id, l.kind, s.project_id, l.source_ref FROM lines l JOIN scenes sc ON sc.id = l.scene_id JOIN scripts s ON s.id = sc.script_id
    WHERE l.id = ${id}`;
  if (!line) fail(404, 'Line not found');
  const p = await projectAccess(c, line.project_id, 'editor');
  if (line.kind !== 'recitation') fail(422, 'Recordings attach to recitation lines only. Narration and dialogue are voiced in voice threads.');

  const form = await c.req.formData().catch(() => null);
  if (!form) fail(400, 'Send multipart form data with a file');
  const file = form!.get('file');
  const source = String(form!.get('source') || 'recorded');
  const credit = String(form!.get('credit') || '').trim();
  const durationMs = Number(form!.get('duration_ms') || 0) || null;
  if (!(file instanceof File) || file.size === 0) fail(422, 'Attach an audio file');
  const f = file as File;
  if (f.size > MAX_RECORDING_BYTES) fail(422, 'Recordings are limited to 50 MB');
  if (!AUDIO_TYPES.test(f.type)) fail(422, `Unsupported audio type ${f.type || '(none)'}`);
  if (source !== 'recorded' && source !== 'imported') fail(422, 'source must be recorded or imported');
  if (source === 'imported' && !credit) fail(422, 'Imported recordings need a credit line (reciter and licence).');

  const assetId = crypto.randomUUID();
  const ext = (f.type.split('/')[1] || 'webm').split(';')[0].replace('x-', '').replace('mpeg', 'mp3');
  const key = `ws/${p.workspace_id}/${p.id}/audio_recitation/${assetId}.${ext}`;
  await c.env.MEDIA.put(key, await f.arrayBuffer(), { httpMetadata: { contentType: f.type } });
  const license = source === 'imported' ? 'licensed_import' : 'user_recording';
  try {
    await sql.begin(async tx => {
      await tx`UPDATE assets SET status = 'candidate' WHERE line_id = ${line.id} AND kind = 'audio_recitation' AND status = 'selected'`;
      await tx`
        INSERT INTO assets (id, workspace_id, project_id, kind, role, r2_key, mime_type, bytes, duration_ms, language, status,
                            line_id, provenance, license, license_credit, created_by)
        VALUES (${assetId}, ${p.workspace_id}, ${p.id}, 'audio_recitation', 'recitation', ${key}, ${f.type}, ${f.size}, ${durationMs},
                'ar', 'selected', ${line.id}, ${tx.json({ source, file_name: f.name || null } as never)}, ${license},
                ${credit || `Recorded in Noor by ${user.display_name}`}, ${user.id})`;
      // A voice thread waiting on recordings can move on once none are missing.
      await tx`
        UPDATE threads SET status = 'ready_for_review', wait_reason = ''
        WHERE project_id = ${p.id} AND type = 'voice' AND status = 'waiting_on_you'
          AND NOT EXISTS (SELECT 1 FROM missing_recitations(${p.id}))`;
    });
  } catch (e) {
    const rule = dbRuleError(e);
    if (rule) fail(rule.status, rule.message, rule.code);
    throw e;
  }
  return c.json({ id: assetId, license }, 201);
});

/** Import a music track the person has the right to use (for example a vocal-only nasheed). Never generated here. */
media.post('/projects/:id/music', async c => {
  const p = await projectAccess(c, c.req.param('id'), 'editor');
  const sql = c.get('sql'), user = c.get('user');
  const form = await c.req.formData().catch(() => null);
  if (!form) fail(400, 'Send multipart form data with a file');
  const file = form!.get('file');
  const credit = String(form!.get('credit') || '').trim();
  const durationMs = Number(form!.get('duration_ms') || 0) || null;
  if (!(file instanceof File) || file.size === 0) fail(422, 'Attach an audio file');
  const f = file as File;
  if (f.size > MAX_RECORDING_BYTES) fail(422, 'Tracks are limited to 50 MB');
  if (!AUDIO_TYPES.test(f.type)) fail(422, `Unsupported audio type ${f.type || '(none)'}`);
  if (!credit) fail(422, 'Imported music needs a credit line (artist and licence).');
  const [{ music }] = await sql<{ music: string }[]>`SELECT rules->>'music' AS music FROM project_effective_rules WHERE project_id = ${p.id}`;
  if (music === 'none') fail(409, 'Music is set to None for this project. Change the music setting first.', 'music_not_enabled');
  const assetId = crypto.randomUUID();
  const ext = (f.type.split('/')[1] || 'mp3').split(';')[0].replace('x-', '').replace('mpeg', 'mp3');
  const key = `ws/${p.workspace_id}/${p.id}/audio_music/${assetId}.${ext}`;
  await c.env.MEDIA.put(key, await f.arrayBuffer(), { httpMetadata: { contentType: f.type } });
  await sql`
    INSERT INTO assets (id, workspace_id, project_id, kind, role, r2_key, mime_type, bytes, duration_ms, status, provenance, license, license_credit, created_by)
    VALUES (${assetId}, ${p.workspace_id}, ${p.id}, 'audio_music', 'music', ${key}, ${f.type}, ${f.size}, ${durationMs}, 'selected',
            ${sql.json({ source: 'imported', file_name: f.name || null } as never)}, 'licensed_import', ${credit}, ${user.id})`;
  return c.json({ id: assetId }, 201);
});

/** Stream a stored asset after checking workspace membership. */
media.get('/assets/:id/file', async c => {
  const id = c.req.param('id');
  if (!UUID_RE.test(id)) fail(404, 'Asset not found');
  const sql = c.get('sql');
  const [a] = await sql<{ workspace_id: string; r2_key: string | null; mime_type: string | null }[]>`
    SELECT workspace_id, r2_key, mime_type FROM assets WHERE id = ${id}`;
  if (!a) fail(404, 'Asset not found');
  await workspaceAccess(c, a.workspace_id);
  if (!a.r2_key) fail(404, 'This asset has no stored file');
  // Video players ask for parts of a file (Range: bytes=start-end) to seek.
  const m = /^bytes=(\d+)-(\d*)$/.exec(c.req.header('range') || '');
  const range = m ? { offset: Number(m[1]), length: m[2] ? Number(m[2]) - Number(m[1]) + 1 : undefined } : undefined;
  const obj = await c.env.MEDIA.get(a.r2_key!, range && (range.length === undefined || range.length > 0) ? { range } : undefined);
  if (!obj) fail(404, 'The file is missing from storage (seed data has metadata only)');
  const headers: Record<string, string> = {
    'content-type': obj!.httpMetadata?.contentType || a.mime_type || 'application/octet-stream',
    'cache-control': 'private, max-age=3600',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    'accept-ranges': 'bytes',
  };
  if (obj!.range) {
    const { offset, length } = obj!.range;
    headers['content-range'] = `bytes ${offset}-${offset + length - 1}/${obj!.size}`;
    headers['content-length'] = String(length);
    return new Response(obj!.body, { status: 206, headers });
  }
  if (obj!.size) headers['content-length'] = String(obj!.size);
  return new Response(obj!.body, { headers });
});

const JobBody = z.object({
  project_id: z.string().regex(UUID_RE),
  capability: z.enum(CAPABILITIES),
  thread_id: z.string().regex(UUID_RE).optional(),
  line_id: z.string().regex(UUID_RE).optional(),
  shot_id: z.string().regex(UUID_RE).optional(),
  request: z.record(z.string(), z.unknown()),
  idempotency_key: z.string().max(200).optional(),
});

/** Direct job API (used by agents and tools). Every call goes through the job layer's policy checks. */
media.post('/jobs', async c => {
  const b = await json(c, JobBody);
  const p = await projectAccess(c, b.project_id, 'editor');
  const sql = c.get('sql'), user = c.get('user');
  if (b.thread_id) {
    const [t] = await sql`SELECT 1 FROM threads WHERE id = ${b.thread_id} AND project_id = ${p.id}`;
    if (!t) fail(422, 'That thread is not in this project');
  }
  if (b.line_id) {
    const [l] = await sql`SELECT 1 FROM lines l JOIN scenes sc ON sc.id = l.scene_id JOIN scripts s ON s.id = sc.script_id
                          WHERE l.id = ${b.line_id} AND s.project_id = ${p.id}`;
    if (!l) fail(422, 'That line is not in this project');
  }
  if (b.shot_id) {
    const [s] = await sql`SELECT 1 FROM shots WHERE id = ${b.shot_id} AND project_id = ${p.id}`;
    if (!s) fail(422, 'That shot is not in this project');
  }
  try {
    const out = await runJob(sql, c.env, {
      workspaceId: p.workspace_id, projectId: p.id, threadId: b.thread_id, lineId: b.line_id, shotId: b.shot_id,
      capability: b.capability, request: b.request as never, userId: user.id, idempotencyKey: b.idempotency_key,
    });
    const status = out.status === 'refused' ? 422 : out.status === 'failed' ? 502 : 201;
    return c.json(out, status);
  } catch (e) {
    const rule = dbRuleError(e);
    if (rule) return c.json({ status: 'refused', code: rule.code, message: rule.message }, rule.status);
    throw e;
  }
});

/** Which provider each job type would use: this computer's keys plus, with ?ws=, that workspace's choices. */
media.get('/providers', async c => {
  const ref = c.req.query('ws');
  const settings = ref ? (await workspaceSettings(c, ref)).settings : undefined;
  await c.env.MEDIA_KEYS?.whenReady();
  return c.json({ providers: providerStatus(c.env, settings), recitation_rule: RECITATION_RULE });
});
