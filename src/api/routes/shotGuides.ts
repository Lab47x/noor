import { createHash, randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { UUID_RE } from '../../shared/domain';
import { cameraGuide, ShotGuideSettings, type ShotGuideSheet, type ShotGuideVersion } from '../../shared/shotGuide';
import { fail, json, projectAccess, type AppEnv, type Ctx, type MediaBucket, type ProjectAccess, type Query, type Tx } from '../context';
import { buildTimeline } from '../timeline';
import { holdScript } from '../workingScript';

export const shotGuides = new Hono<AppEnv>();
const path = '/projects/:id/guide/shots/:shot';
const limit = bodyLimit({ maxSize: 4096 });
const maxBytes = 64 * 1024 * 1024;
const digest = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
const mediaKey = (p: ProjectAccess, revision: string) => `ws/${p.workspace_id}/${p.id}/guides/${revision}.mp4`;
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const save = z.strictObject({ source_hash: hash, expected_revision: z.uuid().nullable(), settings: ShotGuideSettings });
const approve = z.strictObject({ source_hash: hash, revision: z.uuid(), media_hash: hash });
const stale = () => fail(409, 'The shot, timing or guide changed. Reopen the rehearsal and review the current version.', 'stale_guide');

// A confirmed reimport may consult older rehearsals of this exact logical shot. The new
// physical shot has its own source hash and must still be explicitly reviewed.
function lineage(sql: Query, p: ProjectAccess, shot: string) {
  return sql`SELECT sibling.id FROM shots current_shot
    LEFT JOIN script_continuity cur ON cur.shot_id = current_shot.id
    JOIN shots sibling ON sibling.project_id = current_shot.project_id
    LEFT JOIN script_continuity old ON old.shot_id = sibling.id
    WHERE current_shot.id = ${shot} AND current_shot.project_id = ${p.id}
      AND coalesce(cur.logical_id, current_shot.id) = coalesce(old.logical_id, sibling.id)`;
}

async function access(c: Ctx, write = false) {
  const p = await projectAccess(c, c.req.param('id')!, write ? 'editor' : 'viewer');
  const shot = c.req.param('shot')!;
  if (!UUID_RE.test(shot)) return fail(404, 'Shot not found.');
  return { p, shot, sql: c.get('sql') };
}

/** Exclude shot numbers and unrelated cuts. Retiming, changing the framing or replacing the
 * storyboard input requires review of this shot. Earlier versions retain their complete source. */
async function inspect(tx: Tx, p: ProjectAccess, shot: string, lock = false) {
  if (lock) await holdScript(tx, p.id);
  const [row] = await tx<{ aspect: string; details: Record<string, unknown> }[]>`
    SELECT p.aspect_ratio AS aspect, jsonb_build_object(
      'shot', sh.id, 'description', sh.description, 'prompt', sh.prompt, 'camera', sh.camera,
      'motion', sh.motion, 'cast', sh.character_ids, 'props', sh.props, 'location', sh.location_id,
      'continuity', sh.continuity, 'lines', (SELECT jsonb_agg(to_jsonb(l) - 'mix' ORDER BY l.ord)
        FROM lines l WHERE l.id = ANY(sh.line_ids))
    ) AS details
    FROM shots sh JOIN projects p ON p.id = sh.project_id
    WHERE p.id = ${p.id} AND sh.id = ${shot} ${lock ? tx`FOR UPDATE OF sh, p` : tx``}`;
  if (!row) return fail(404, 'Shot not found.');
  const tl = await buildTimeline(tx, p.id);
  const scene = tl?.scenes.find(sc => sc.shots.some(s => s.id === shot));
  const item = scene?.shots.find(s => s.id === shot);
  if (!item || !scene || !tl?.script_id) return fail(409, 'This shot belongs to a previous script.', 'old_version');
  const fps = tl.fps ?? 30;
  const start = scene.start_ms + item.start_ms;
  const frames = Math.round((start + item.duration_ms) * fps / 1000) - Math.round(start * fps / 1000);
  const timing = { fps, frames, aspect: row.aspect };
  const source = { script: tl.script_id, ...row.details, ...timing, keyframe: item.asset_id };
  const versions = await tx<ShotGuideVersion[]>`
    SELECT r.id, r.version, r.settings, r.media_hash, r.source_hash, a.approved_at,
      r.source->>'aspect' AS aspect, (r.scene->>'frames')::int AS frames, (r.scene->>'fps')::int AS fps
    FROM shot_guide_revisions r LEFT JOIN shot_guide_approvals a ON a.revision_id = r.id
    WHERE r.shot_id IN (${lineage(tx, p, shot)}) ORDER BY r.version DESC`;
  const sheet: ShotGuideSheet = {
    ...timing, number: item.number, description: item.description, keyframe: item.asset_id, move: item.move,
    source_hash: digest(JSON.stringify(source)), versions,
  };
  return { sheet, source };
}

shotGuides.get(path, async c => {
  const { p, shot, sql } = await access(c);
  const { sheet } = await sql.begin('isolation level repeatable read, read only', tx => inspect(tx, p, shot));
  return c.json(sheet);
});

// Render from trusted, versioned controls. Do not hold the database while the encoder is running.
// A late save must compare both the active shot and the head revision again before it can publish.
shotGuides.post(path, limit, async c => {
  const { p, shot, sql } = await access(c, true);
  const b = await json(c, save);
  if (!c.env.GUIDE) return fail(501, 'Native guide unavailable.');
  const { sheet } = await sql.begin('isolation level repeatable read, read only', tx => inspect(tx, p, shot));
  if (sheet.source_hash !== b.source_hash || (sheet.versions[0]?.id ?? null) !== b.expected_revision) return stale();
  if (sheet.frames < 1 || sheet.frames > 1800 || b.settings.startFrame >= sheet.frames)
    return fail(422, 'Choose a shot between 1 and 1,800 frames and start the camera within it.');
  const scene = cameraGuide(sheet, b.settings);
  const signal = c.req.raw.signal;
  const [same] = await sql<{ id: string; media_hash: string }[]>`
    SELECT id, media_hash FROM shot_guide_revisions
    WHERE shot_id IN (${lineage(sql, p, shot)}) AND scene = ${sql.json(scene as never)} ORDER BY version DESC LIMIT 1`;
  const cached = same && await verifiedClip(c.env.MEDIA, p, same.id, same.media_hash).catch(() => null);
  const bytes = cached || await encode(c, scene);
  const mediaHash = digest(bytes);
  const version = await sql.begin(async tx => {
    const { sheet: current, source } = await inspect(tx, p, shot, true);
    const head = current.versions[0];
    if (current.source_hash !== b.source_hash || (head?.id ?? null) !== b.expected_revision) return stale();
    signal.throwIfAborted();
    const id = randomUUID();
    const v = (head?.version ?? 0) + 1;
    await tx`INSERT INTO shot_guide_revisions
      (id, shot_id, version, parent_id, source, source_hash, settings, scene, media_hash, created_by)
      VALUES (${id}, ${shot}, ${v}, ${b.expected_revision}, ${tx.json(source as never)}, ${b.source_hash},
        ${tx.json(b.settings)}, ${tx.json(scene as never)}, ${mediaHash}, ${c.get('user').id})`;
    await c.env.MEDIA.put(mediaKey(p, id), bytes, { httpMetadata: { contentType: 'video/mp4' } })
      .catch(() => fail(422, 'Noor could not save the rehearsal. Check the local media folder and free disk space.'));
    return { id, version: v };
  });
  return c.json(version, 201);
});

async function encode(c: Ctx, scene: ReturnType<typeof cameraGuide>) {
  const signal = c.req.raw.signal;
  const result = await c.env.GUIDE!.render(scene, signal).catch(() =>
    fail(422, 'Noor could not encode the rehearsal. Check the local renderer and FFmpeg.'));
  try {
    const { size } = await stat(result.mp4);
    if (!size || size > maxBytes) return fail(422, 'The rehearsal file is empty or larger than 64 MiB.');
    return await readFile(result.mp4, { signal });
  } finally {
    await result.cleanup();
  }
}

async function verifiedClip(media: MediaBucket, p: ProjectAccess, revision: string, expected: string) {
  const file = await media.get(mediaKey(p, revision));
  if (!file) return fail(409, 'This rehearsal is missing. Save a new version to replace it.', 'guide_missing');
  if (file.size > maxBytes) {
    await file.body.cancel();
    return fail(409, 'This rehearsal exceeds the playback limit.');
  }
  const bytes = new Uint8Array(await new Response(file.body).arrayBuffer());
  if (digest(bytes) !== expected) return fail(409, 'The saved rehearsal file has changed.', 'guide_changed');
  return bytes;
}

// Serve the exact reviewed file. Never rebuild an old version from the current preset or the current cut.
shotGuides.post(`${path}/clip`, limit, async c => {
  const { p, shot, sql } = await access(c);
  const { revision } = await json(c, z.strictObject({ revision: z.uuid() }));
  const [v] = await sql<{ media_hash: string }[]>`
    SELECT media_hash FROM shot_guide_revisions
    WHERE id = ${revision} AND shot_id IN (${lineage(sql, p, shot)})`;
  if (!v) return fail(404, 'Guide not found.');
  const bytes = await verifiedClip(c.env.MEDIA, p, revision, v.media_hash);
  return c.body(bytes, 200, { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store' });
});

shotGuides.post(`${path}/approve`, limit, async c => {
  const { p, shot, sql } = await access(c, true);
  const b = await json(c, approve);
  await sql.begin(async tx => {
    const { sheet } = await inspect(tx, p, shot, true);
    const head = sheet.versions[0];
    if (!head || head.id !== b.revision || head.source_hash !== sheet.source_hash ||
        head.source_hash !== b.source_hash || head.media_hash !== b.media_hash) return stale();
    if (head.approved_at) return fail(409, 'This guide is already approved.', 'already_approved');
    await verifiedClip(c.env.MEDIA, p, head.id, head.media_hash);
    await tx`INSERT INTO shot_guide_approvals (revision_id, approved_by)
      VALUES (${head.id}, ${c.get('user').id})`;
  });
  return c.json({ ok: true });
});
