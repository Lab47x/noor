// Sound design per scene: the ambience bed under each scene, the spot effect for each sound cue, their levels,
// and the timeline the Play scene preview plays. Sounds can be generated or imported (your own recording, or a
// licensed file with a credit line). Recitation never comes through here: it has its own recording route.
import { Hono } from 'hono';
import { z } from 'zod';
import { UUID_RE } from '../../shared/domain';
import { CueMixSchema, LevelsPatchSchema, SceneMixSchema, levelsOf } from '../../shared/timeline';
import { fail, json, projectAccess, type AppEnv, type Ctx } from '../context';
import type { JobOutcome } from '../jobs';
import { makeCueEffect, makeSceneBed } from '../runner';
import { buildTimeline } from '../timeline';
import { AUDIO_TYPES, MAX_RECORDING_BYTES } from './media';
import { editable } from './script';

export const sound = new Hono<AppEnv>();

const outcomeStatus = (o: JobOutcome) => (o.status === 'succeeded' ? 201 : o.status === 'refused' ? 422 : o.status === 'failed' ? 502 : 202);

/** The timeline in one language (the source language by default); with ?scene=N, only that scene. */
sound.get('/projects/:id/timeline', async c => {
  const p = await projectAccess(c, c.req.param('id'));
  const sql = c.get('sql');
  const language = c.req.query('language') || undefined;
  const tl = await buildTimeline(sql, p.id, { language });
  if (!tl) fail(404, 'Project not found');
  const scene = Number(c.req.query('scene') || 0);
  if (scene) {
    const one = tl!.scenes.filter(s => s.number === scene);
    if (!one.length) fail(404, `There is no scene ${scene} in the working script`);
    return c.json({ ...tl!, scenes: one });
  }
  return c.json(tl);
});

/** Saves the project's level per layer (and how far ambience and music dip under speech). */
sound.put('/projects/:id/timeline/levels', async c => {
  const p = await projectAccess(c, c.req.param('id'), 'editor');
  const b = await json(c, z.object({ levels: LevelsPatchSchema, language: z.string().min(2).max(12).optional() }));
  const sql = c.get('sql');
  const [pr] = await sql<{ source_language: string; dub_languages: string[] }[]>`SELECT source_language, dub_languages FROM projects WHERE id = ${p.id}`;
  const language = b.language || pr.source_language;
  if (language !== pr.source_language && !pr.dub_languages.includes(language)) fail(422, `${language} is not one of this project's languages`);
  const [cur] = await sql<{ levels: unknown }[]>`SELECT levels FROM timelines WHERE project_id = ${p.id} AND language = ${language}`;
  const levels = { ...levelsOf(cur?.levels), ...Object.fromEntries(Object.entries(b.levels).filter(([, v]) => v !== undefined)) };
  await sql`
    INSERT INTO timelines (project_id, language, levels) VALUES (${p.id}, ${language}, ${sql.json(levels as never)})
    ON CONFLICT (project_id, language) DO UPDATE SET levels = EXCLUDED.levels, version = timelines.version + 1, updated_at = now()`;
  return c.json({ levels });
});

/** A scene's ambience level, on top of the project's ambience level. Sound design, so allowed on a locked script. */
sound.patch('/scenes/:id/mix', async c => {
  const r = await editable(c, 'scene', c.req.param('id'), { allowLocked: true });
  const b = await json(c, SceneMixSchema);
  await c.get('sql')`UPDATE scenes SET mix = mix || ${c.get('sql').json(b as never)} WHERE id = ${r.id}`;
  return c.json({ ok: true });
});

async function cueLine(c: Ctx, id: string) {
  const r = await editable(c, 'line', id, { allowLocked: true });
  const [l] = await c.get('sql')<{ kind: string; text: string; scene_id: string }[]>`SELECT kind, text, scene_id FROM lines WHERE id = ${r.id}`;
  if (l.kind !== 'sfx_cue') fail(422, 'Sound effects belong to sound cue lines. Add a sound cue line where the sound should play.', 'not_a_cue');
  return { ...r, line: l };
}

/** A sound cue's level (on top of the project's effects level) and how far before or after its line it plays. */
sound.patch('/lines/:id/mix', async c => {
  const r = await cueLine(c, c.req.param('id'));
  const b = await json(c, CueMixSchema);
  await c.get('sql')`UPDATE lines SET mix = mix || ${c.get('sql').json(b as never)} WHERE id = ${r.id}`;
  return c.json({ ok: true });
});

async function sceneForSound(c: Ctx, id: string) {
  const [sc] = await c.get('sql')<{ id: string; title: string; slug: string; summary: string; time_of_day: string; ambience: string }[]>`
    SELECT id, title, slug, summary, time_of_day, ambience FROM scenes WHERE id = ${id}`;
  return sc;
}

/** Makes the scene's ambience bed again from its ambience text; the new bed is the one that plays. */
sound.post('/scenes/:id/sound/generate', async c => {
  const r = await editable(c, 'scene', c.req.param('id'), { allowLocked: true });
  const sql = c.get('sql'), user = c.get('user');
  const sc = await sceneForSound(c, r.id);
  const out = await makeSceneBed(sql, c.env, sc, { workspaceId: r.project.workspace_id, projectId: r.project_id, userId: user.id });
  if (out.status === 'succeeded') await useSound(c, out.assetIds[0], { sceneId: r.id });
  return c.json(out, outcomeStatus(out));
});

/** Makes a sound cue's effect again from the cue's words; the new effect is the one that plays. */
sound.post('/lines/:id/sound/generate', async c => {
  const r = await cueLine(c, c.req.param('id'));
  if (!r.line.text.trim()) fail(422, 'Describe the sound in the cue first, for example "cups clink on saucers".', 'empty_cue');
  const sql = c.get('sql'), user = c.get('user');
  const sc = await sceneForSound(c, r.line.scene_id);
  const out = await makeCueEffect(sql, c.env, { id: r.id, text: r.line.text }, sc, { workspaceId: r.project.workspace_id, projectId: r.project_id, userId: user.id });
  if (out.status === 'succeeded') await useSound(c, out.assetIds[0], { lineId: r.id });
  return c.json(out, outcomeStatus(out));
});

/** Makes one sound the one that plays for its scene (bed) or cue (effect). */
async function useSound(c: Ctx, assetId: string, to: { sceneId?: string; lineId?: string }) {
  await c.get('sql').begin(async tx => {
    if (to.sceneId) await tx`UPDATE assets SET status = 'candidate' WHERE scene_id = ${to.sceneId} AND kind = 'audio_sfx' AND status = 'selected'`;
    if (to.lineId) await tx`UPDATE assets SET status = 'candidate' WHERE line_id = ${to.lineId} AND kind = 'audio_sfx' AND status = 'selected'`;
    await tx`UPDATE assets SET status = 'selected' WHERE id = ${assetId}`;
  });
}

/** Reads an uploaded sound: your own recording, or a file you have the right to use (with its credit). */
async function readUpload(c: Ctx) {
  const form = await c.req.formData().catch(() => null);
  if (!form) fail(400, 'Send multipart form data with a file');
  const file = form!.get('file');
  const source = String(form!.get('source') || 'imported');
  const credit = String(form!.get('credit') || '').trim().slice(0, 300);
  const durationMs = Math.round(Number(form!.get('duration_ms') || 0)) || null;
  if (!(file instanceof File) || file.size === 0) fail(422, 'Attach an audio file');
  const f = file as File;
  if (f.size > MAX_RECORDING_BYTES) fail(422, 'Sounds are limited to 50 MB');
  if (!AUDIO_TYPES.test(f.type)) fail(422, `Unsupported audio type ${f.type || '(none)'}. Use WAV, MP3, M4A, OGG or FLAC.`);
  if (source !== 'recorded' && source !== 'imported') fail(422, 'source must be recorded or imported');
  if (source === 'imported' && !credit) fail(422, 'Imported sounds need a credit line (where the sound is from and its licence).', 'needs_credit');
  return { f, source, credit, durationMs };
}

async function storeSound(c: Ctx, o: { workspaceId: string; projectId: string; role: 'ambience' | 'effect'; sceneId?: string; lineId?: string }) {
  const { f, source, credit, durationMs } = await readUpload(c);
  const sql = c.get('sql'), user = c.get('user');
  const id = crypto.randomUUID();
  const ext = (f.type.split('/')[1] || 'wav').split(';')[0].replace('x-', '').replace('mpeg', 'mp3').replace('wave', 'wav');
  const key = `ws/${o.workspaceId}/${o.projectId}/audio_sfx/${id}.${ext}`;
  await c.env.MEDIA.put(key, await f.arrayBuffer(), { httpMetadata: { contentType: f.type } });
  const license = source === 'imported' ? 'licensed_import' : 'user_recording';
  await sql.begin(async tx => {
    if (o.sceneId) await tx`UPDATE assets SET status = 'candidate' WHERE scene_id = ${o.sceneId} AND kind = 'audio_sfx' AND status = 'selected'`;
    if (o.lineId) await tx`UPDATE assets SET status = 'candidate' WHERE line_id = ${o.lineId} AND kind = 'audio_sfx' AND status = 'selected'`;
    await tx`
      INSERT INTO assets (id, workspace_id, project_id, kind, role, r2_key, mime_type, bytes, duration_ms, status, scene_id, line_id,
                          provenance, license, license_credit, created_by)
      VALUES (${id}, ${o.workspaceId}, ${o.projectId}, 'audio_sfx', ${o.role}, ${key}, ${f.type}, ${f.size}, ${durationMs}, 'selected',
              ${o.sceneId ?? null}, ${o.lineId ?? null}, ${tx.json({ source, file_name: f.name || null, loop: o.role === 'ambience' } as never)},
              ${license}, ${credit || `Recorded by ${user.display_name}`}, ${user.id})`;
  });
  return { id, license };
}

/** Import an ambience bed for a scene. It loops under the scene and becomes the one that plays. */
sound.post('/scenes/:id/sound', async c => {
  const r = await editable(c, 'scene', c.req.param('id'), { allowLocked: true });
  return c.json(await storeSound(c, { workspaceId: r.project.workspace_id, projectId: r.project_id, role: 'ambience', sceneId: r.id }), 201);
});

/** Import the effect for a sound cue. It becomes the one that plays. */
sound.post('/lines/:id/sound', async c => {
  const r = await cueLine(c, c.req.param('id'));
  return c.json(await storeSound(c, { workspaceId: r.project.workspace_id, projectId: r.project_id, role: 'effect', lineId: r.id }), 201);
});

/** Every ambience bed and cue effect made or imported for a scene, newest first, to choose between. */
sound.get('/scenes/:id/sounds', async c => {
  const id = c.req.param('id');
  if (!UUID_RE.test(id)) fail(404, 'Scene not found');
  const sql = c.get('sql');
  const [sc] = await sql<{ project_id: string }[]>`SELECT s.project_id FROM scenes sc JOIN scripts s ON s.id = sc.script_id WHERE sc.id = ${id}`;
  if (!sc) fail(404, 'Scene not found');
  await projectAccess(c, sc.project_id);
  const rows = await sql<{ id: string; line_id: string | null; status: string; duration_ms: number | null; license: string; license_credit: string | null; prompt: string | null; created_at: string; stub: boolean }[]>`
    SELECT a.id, a.line_id, a.status, a.duration_ms, a.license, a.license_credit, a.provenance->>'prompt' AS prompt, a.created_at,
           coalesce((a.provenance->>'stub')::boolean, false) AS stub
    FROM assets a
    WHERE a.kind = 'audio_sfx' AND a.status <> 'rejected'
      AND (a.scene_id = ${id} OR a.line_id IN (SELECT l.id FROM lines l WHERE l.scene_id = ${id} AND l.kind = 'sfx_cue'))
    ORDER BY a.created_at DESC LIMIT 60`;
  return c.json({ beds: rows.filter(r => !r.line_id), effects: rows.filter(r => r.line_id) });
});

/** Use this bed or effect (instead of the others made for the same scene or cue). */
sound.post('/assets/:id/use', async c => {
  const id = c.req.param('id');
  if (!UUID_RE.test(id)) fail(404, 'Sound not found');
  const sql = c.get('sql');
  const [a] = await sql<{ project_id: string | null; kind: string; scene_id: string | null; line_id: string | null }[]>`
    SELECT project_id, kind, scene_id, line_id FROM assets WHERE id = ${id}`;
  if (!a || a.kind !== 'audio_sfx' || !a.project_id || (!a.scene_id && !a.line_id)) fail(404, 'Sound not found');
  await projectAccess(c, a.project_id!, 'editor');
  await useSound(c, id, a.scene_id ? { sceneId: a.scene_id } : { lineId: a.line_id! });
  return c.json({ ok: true });
});

/** Set a bed or effect aside: it stops playing and leaves the list (the file stays in the library). */
sound.post('/assets/:id/set-aside', async c => {
  const id = c.req.param('id');
  if (!UUID_RE.test(id)) fail(404, 'Sound not found');
  const sql = c.get('sql');
  const [a] = await sql<{ project_id: string | null; kind: string }[]>`SELECT project_id, kind FROM assets WHERE id = ${id}`;
  if (!a || a.kind !== 'audio_sfx' || !a.project_id) fail(404, 'Sound not found');
  await projectAccess(c, a.project_id!, 'editor');
  await sql`UPDATE assets SET status = 'rejected' WHERE id = ${id}`;
  return c.json({ ok: true });
});
