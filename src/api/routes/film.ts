import { Hono } from 'hono';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { TimingInput, type TimingRevision, type TimingSheet } from '../../shared/film';
import { pictureEdit } from '../../shared/pictureEdit';
import { readCut } from '../reviewCut';
import { fail, json, projectAccess, type AppEnv } from '../context';
import { buildTimeline } from '../timeline';
import { holdScript } from '../workingScript';
import type { Timeline } from '../../shared/timeline';

export const film = new Hono<AppEnv>();

// A scene awaiting boards is a labelled gap. Its duration still counts towards the cut.
function cutRows(tl: Timeline): TimingSheet['shots'] {
  return tl.scenes.flatMap(sc => sc.shots.length
    ? sc.shots.map(({ id, number, description, duration_ms }) => ({ id, number, description, duration_ms }))
    : [{ id: sc.id, number: String(sc.number), description: 'No shots yet · ' + sc.title, duration_ms: sc.duration_ms }]);
}

film.get('/projects/:id/timing', async c => {
  const p = await projectAccess(c, c.req.param('id'));
  const sheet = await c.get('sql').begin('isolation level repeatable read, read only', async tx => {
    const tl = await buildTimeline(tx, p.id);
    if (!tl?.script_id) return fail(409, 'Create a script first.');
    const revisions = await tx<TimingRevision[]>`
      SELECT id, parent_id, version, fps, shots, picture_only FROM film_timing_revisions
      WHERE script_id = ${tl.script_id} ORDER BY version DESC LIMIT 30`;
    // Offer only uniquely matched shots from the immediately preceding draft. Never apply
    // an old clock automatically or guess how much of a split or merged shot to keep.
    const [old] = await tx<(TimingRevision & { script_version: number })[]>`
      SELECT prev.version AS script_version, r.version, r.fps, r.shots
      FROM scripts s JOIN scripts prev ON prev.project_id = s.project_id AND prev.version = s.version - 1
      JOIN film_timing_revisions r ON r.script_id = prev.id
      WHERE s.id = ${tl.script_id} ORDER BY r.version DESC LIMIT 1`;
    let previous: TimingSheet['previous'];
    if (old?.fps) {
      const pairs = await tx<{ shot_id: string; previous_id: string }[]>`
        SELECT shot_id, previous_id FROM script_continuity
        WHERE script_id = ${tl.script_id} AND shot_id IS NOT NULL AND state = 'matched'`;
      const ids = new Map(pairs.map(x => [x.previous_id, x.shot_id]));
      const matched = old.shots.flatMap(s => {
        const id = ids.get(s.id);
        return id ? [{ id, frames: s.frames }] : [];
      });
      if (matched.length) previous = { script_version: old.script_version, version: old.version, fps: old.fps, matched };
    }
    return {
      script_id: tl.script_id, revisions, conflicts: tl.conflicts ?? [], previous,
      shots: cutRows(tl),
    } satisfies TimingSheet;
  });
  return c.json(sheet);
});

film.post('/projects/:id/timing', async c => {
  const p = await projectAccess(c, c.req.param('id'), 'editor');
  const b = await json(c, TimingInput);
  const result = await c.get('sql').begin(async tx => {
    // Serialise with script imports and competing saves. An editor must see the current cut first.
    await holdScript(tx, p.id);
    const tl = await buildTimeline(tx, p.id);
    if (tl?.script_id !== b.script_id || (tl.timing_revision ?? null) !== b.expected_revision)
      return fail(409, 'The script or timing changed. Reopen the editor before saving.', 'stale_timing');
    if (b.fps) {
      const ordered = cutRows(tl);
      if (ordered.length !== b.shots.length || ordered.some((sh, i) => b.shots[i].id !== sh.id))
        return fail(422, 'Include every shot and gap once in storyboard order.', 'invalid_cut');
      if (b.shots.reduce((sum, shot) => sum + shot.frames, 0) > b.fps * 86400)
        return fail(422, 'This cut exceeds 24 hours.');
    }
    let anchor: string | null = null;
    if (b.restore_revision) {
      const [original] = await tx<{ sound_revision_id: string | null }[]>`
        SELECT sound_revision_id FROM film_timing_revisions
        WHERE id = ${b.restore_revision} AND script_id = ${b.script_id} AND picture_only
          AND fps = ${b.fps} AND shots = ${tx.json(b.shots)}`;
      if (!original) return fail(422, 'Reopen the saved picture edit to restore it.');
      anchor = original.sound_revision_id;
    }
    const [revision] = await tx<{ id: string; version: number }[]>`
      INSERT INTO film_timing_revisions (script_id, version, parent_id, fps, shots, created_by, picture_only, sound_revision_id)
      SELECT ${b.script_id}, coalesce(max(version), 0) + 1, ${b.expected_revision}, ${b.fps},
             ${tx.json(b.shots)}, ${c.get('user').id}, ${!!b.restore_revision}, ${anchor}
      FROM film_timing_revisions WHERE script_id = ${b.script_id} RETURNING id, version`;
    const saved = await buildTimeline(tx, p.id);
    return { ...revision, conflicts: saved?.conflicts ?? [] };
  });
  return c.json(result, 201);
});

const Edit = z.strictObject({
  cut_key: z.string().regex(/^[a-f0-9]{64}$/),
  frame: z.int().nonnegative(),
  body: z.string().trim().min(1).max(2000),
});

// Recheck media and audio at the end of the transaction as well. A change to a
// level or a keyframe doesn't acquire the script lock. Compare picture positions
// in whole frames so a return to a sub-frame automatic cut still matches.
function reviewed(tl: Timeline) {
  const frame = (ms: number) => Math.round(ms * (tl.fps ?? 30) / 1000);
  return { ...tl, timing_revision: undefined, scenes: tl.scenes.map(sc => ({
    ...sc, shots: sc.shots.map(({ start_ms, duration_ms, ...sh }) => ({
      ...sh, start: frame(sc.start_ms + start_ms), end: frame(sc.start_ms + start_ms + duration_ms),
    })),
  })) };
}

// Preview is local. Recompute the exact edit against the pinned cut on acceptance.
film.post('/projects/:id/timing/picture', async c => {
  const p = await projectAccess(c, c.req.param('id'), 'editor');
  const b = await json(c, Edit);
  const userId = c.get('user').id;
  const result = await c.get('sql').begin(async tx => {
    await holdScript(tx, p.id);
    const cut = await readCut(tx, p.id);
    if (!cut || cut.key !== b.cut_key) return fail(409, 'The film changed. Reopen Play film to review the current cut.', 'stale_cut');
    const tl = cut.snapshot.timeline;
    const proposed = pictureEdit(tl, b.frame, b.body);
    if (!proposed?.edit) return fail(422, proposed?.error ?? 'Choose a picture timing change.');
    const { fps, shots, summary } = proposed.edit;
    const [revision] = await tx<{ id: string; version: number }[]>`
      INSERT INTO film_timing_revisions (script_id, version, parent_id, fps, shots, created_by, picture_only, sound_revision_id)
      SELECT ${tl.script_id!}, coalesce(r.version, 0) + 1, r.id, ${fps}, ${tx.json(shots)}, ${userId}, true,
             CASE WHEN r.picture_only THEN r.sound_revision_id WHEN r.fps IS NOT NULL THEN r.id END
      FROM scripts s LEFT JOIN film_timing_revisions r ON r.id = ${tl.timing_revision ?? null} AND r.script_id = s.id
      WHERE s.id = ${tl.script_id!} RETURNING id, version`;
    const saved = await readCut(tx, p.id);
    if (!saved || saved.snapshot.aspect !== cut.snapshot.aspect || saved.snapshot.timeline.timing_revision !== revision.id ||
        !isDeepStrictEqual(reviewed(saved.snapshot.timeline), reviewed(proposed.edit.preview)))
      return fail(409, 'Reopen the film to review its new timing.', 'stale_cut');
    const receipt = 'Timing v' + revision.version + ' saved. ' + summary + ' Cut at frame ' + proposed.edit.cut +
      ' → ' + proposed.edit.next + ' at ' + fps + ' fps. Local edit · 0 credits.';
    await tx`INSERT INTO coordinator_messages (project_id, author_kind, author_user_id, body) VALUES
      (${p.id}, 'user', ${userId}, ${b.body}), (${p.id}, 'coordinator', NULL, ${receipt})`;
    return { version: revision.version, timeline: { ...saved.snapshot.timeline, review_key: saved.key } };
  });
  return c.json(result, 201);
});
