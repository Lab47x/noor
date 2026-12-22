import { Hono } from 'hono';
import { TimingInput, type TimingRevision, type TimingSheet } from '../../shared/film';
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
      SELECT id, parent_id, version, fps, shots FROM film_timing_revisions
      WHERE script_id = ${tl.script_id} ORDER BY version DESC LIMIT 30`;
    return {
      script_id: tl.script_id, revisions, conflicts: tl.conflicts ?? [],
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
    const [revision] = await tx<{ id: string; version: number }[]>`
      INSERT INTO film_timing_revisions (script_id, version, parent_id, fps, shots, created_by)
      SELECT ${b.script_id}, coalesce(max(version), 0) + 1, ${b.expected_revision}, ${b.fps},
             ${tx.json(b.shots)}, ${c.get('user').id}
      FROM film_timing_revisions WHERE script_id = ${b.script_id} RETURNING id, version`;
    const saved = await buildTimeline(tx, p.id);
    return { ...revision, conflicts: saved?.conflicts ?? [] };
  });
  return c.json(result, 201);
});
