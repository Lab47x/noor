import { Hono } from 'hono';
import { z } from 'zod';
import { filmPosition, filmSequence, timecode } from '../../shared/filmPlayback';
import { fail, json, projectAccess, type AppEnv, type Tx, type ProjectAccess } from '../context';
import type { CurrentUser } from '../context';
import { readCut } from '../reviewCut';
import { createThread, postEvent } from '../threadLifecycle';
import { holdScript } from '../workingScript';

export const filmNotes = new Hono<AppEnv>();
const path = '/projects/:id/film-notes';
const noteId = z.uuid();
const add = z.strictObject({
  cut_key: z.string().regex(/^[a-f0-9]{64}$/),
  frame: z.int().nonnegative(),
  body: z.string().trim().min(1).max(2000),
  assign: z.enum(['revision', 'continuity']).optional(),
});

filmNotes.get(path, async c => {
  const p = await projectAccess(c, c.req.param('id'));
  const notes = await c.get('sql')`
    SELECT n.id, n.cut_key, n.frame, n.fps, n.scene_number, n.shot_number, n.body, n.created_at,
           u.display_name AS author, n.resolved_at, ${p.key}::text || '-' || t.number AS thread_ref
    FROM film_notes n LEFT JOIN users u ON u.id = n.author_id LEFT JOIN threads t ON t.id = n.thread_id
    WHERE n.project_id = ${p.id} ORDER BY n.created_at DESC`;
  return c.json({ notes, can_edit: p.role !== 'viewer' });
});

filmNotes.post(path, async c => {
  const p = await projectAccess(c, c.req.param('id'), 'editor');
  const b = await json(c, add);
  const row = await c.get('sql').begin(async tx => {
    await holdScript(tx, p.id);
    const cut = await readCut(tx, p.id);
    if (!cut || b.cut_key !== cut.key) return fail(409, 'The film changed. Check the frame on the current cut.', 'stale_cut');
    const film = filmSequence(cut.snapshot.timeline, cut.snapshot.aspect);
    if (b.frame >= film.frames) return fail(422, 'Frame outside the film.');
    const { scene, shot } = filmPosition(film, b.frame);
    await tx`INSERT INTO film_review_cuts (project_id, cut_key, snapshot)
             VALUES (${p.id}, ${cut.key}, ${tx.json(cut.snapshot as never)}) ON CONFLICT DO NOTHING`;
    const [note] = await tx`
      INSERT INTO film_notes (project_id, cut_key, frame, fps, scene_number, shot_id, shot_number, body, author_id)
      VALUES (${p.id}, ${cut.key}, ${b.frame}, ${film.fps}, ${scene.number}, ${shot?.id ?? null},
              ${shot?.number ?? null}, ${b.body}, ${c.get('user').id})
      RETURNING id, frame, scene_number, shot_number`;
    if (b.assign) return { ...note, thread: await assignNote(tx, p, c.get('user'), note.id, b.assign) };
    return note;
  });
  return c.json(row, 201);
});

filmNotes.patch(`${path}/:note`, async c => {
  const p = await projectAccess(c, c.req.param('id'), 'editor');
  const id = noteId.safeParse(c.req.param('note'));
  if (!id.success) return fail(404, 'Note not found');
  const { resolved } = await json(c, z.strictObject({ resolved: z.boolean() }));
  const [row] = await c.get('sql')`
    UPDATE film_notes SET resolved_at = CASE WHEN ${resolved} THEN now() ELSE NULL END,
      resolved_by = ${resolved ? c.get('user').id : null}
    WHERE id = ${id.data} AND project_id = ${p.id} RETURNING id`;
  if (!row) return fail(404, 'Note not found');
  return c.json(row);
});

// Explicitly create one specialist brief. Only a subsequent Run can invoke a model.
filmNotes.post(`${path}/:note/thread`, async c => {
  const p = await projectAccess(c, c.req.param('id'), 'editor');
  const id = noteId.safeParse(c.req.param('note'));
  if (!id.success) return fail(404, 'Note not found');
  const { type } = await json(c, z.strictObject({ type: z.enum(['revision', 'continuity']) }));
  const result = await c.get('sql').begin(async tx => {
    await holdScript(tx, p.id);
    return assignNote(tx, p, c.get('user'), id.data, type);
  });
  return c.json(result);
});

async function assignNote(tx: Tx, p: ProjectAccess, user: CurrentUser, id: string, type: 'revision' | 'continuity') {
  const [n] = await tx<{
    id: string; thread_id: string | null; cut_key: string; frame: number; fps: number; body: string; resolved_at: Date | null;
  }[]>`SELECT id, thread_id, cut_key, frame, fps, body, resolved_at FROM film_notes
       WHERE project_id = ${p.id} AND id = ${id} FOR UPDATE`;
  if (!n) return fail(404, 'Note not found');
  if (n.thread_id) {
    const [existing] = await tx`SELECT type, number FROM threads WHERE id = ${n.thread_id} AND project_id = ${p.id}`;
    if (existing?.type !== type) return fail(409, 'This note already has a specialist thread.');
    return { id: n.thread_id, ref: p.key + '-' + existing.number };
  }
  if (n.resolved_at) return fail(409, 'Reopen the note before assigning it.');
  const cut = await readCut(tx, p.id);
  if (!cut || cut.key !== n.cut_key) return fail(409, 'This note refers to an earlier cut.', 'stale_cut');
  const { timeline, aspect, version } = cut.snapshot;
  const { shot, scene, line } = filmPosition(filmSequence(timeline, aspect), n.frame);
  const target = shot ? 'Shot ' + shot.number : 'Scene ' + scene.number + ' · gap';
  const stamp = timecode(n.frame, n.fps);
  const brief = [
    'Script v' + version + ' · ' + scene.title + ' · ' + target + ' · ' + aspect,
    'Frame ' + n.frame + ' at ' + n.fps + ' fps (' + stamp + ')',
    shot?.description && 'Picture — ' + shot.description,
    line && 'Line — ' + line.text.slice(0, 800),
    'Creator note — ' + n.body,
    'Propose a change for this frame. Preserve the rest of the cut and leave all approvals and spending decisions to the creator.',
  ].filter(Boolean).join('\n');
  const thread = await createThread(tx, { projectId: p.id, type, title: target + ' · ' + stamp,
    brief, startedBy: { kind: 'user', user } });
  if (!thread.ok) return fail(thread.status, thread.message, thread.code);
  await tx`UPDATE film_notes SET thread_id = ${thread.id} WHERE id = ${n.id}`;
  await postEvent(tx, thread.id, 'handoff', n.body,
    { from: 'film', note_id: n.id, frame: n.frame, fps: n.fps, cut_key: n.cut_key, shot_id: shot?.id ?? null },
    { kind: 'user', userId: user.id });
  await tx`INSERT INTO coordinator_messages (project_id, author_kind, author_user_id, body)
    VALUES (${p.id}, 'user', ${user.id}, ${target + ' · ' + stamp + '\n' + n.body})`;
  await tx`INSERT INTO coordinator_messages (project_id, author_kind, body, refs)
    VALUES (${p.id}, 'coordinator', ${'Saved a note on ' + target.toLowerCase() + '. Review the brief or run it here.'}, ${tx.json([thread.ref])})`;
  return { id: thread.id, ref: thread.ref };
}
