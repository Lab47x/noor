import { createHash } from 'node:crypto';
import type { Query } from './context';
import { buildTimeline } from './timeline';

/** Key the reviewed playback by actual values, including the selected assets and gaps. */
export async function readCut(sql: Query, projectId: string, language?: string) {
  const timeline = await buildTimeline(sql, projectId, { language });
  if (!timeline?.script_id) return null;
  const [p] = await sql<{ aspect: string; version: number }[]>`
    SELECT p.aspect_ratio AS aspect, s.version FROM projects p JOIN scripts s ON s.project_id = p.id
    WHERE p.id = ${projectId} AND s.id = ${timeline.script_id}`;
  const snapshot = { aspect: p.aspect, version: p.version, timeline };
  const key = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
  return { key, snapshot };
}

/** A revision task belongs to the cut named by its creator. Never silently retarget it. */
export async function reviewBlocker(sql: Query, threadId: string, projectId: string): Promise<string | null> {
  const [note] = await sql<{ cut_key: string; resolved_at: Date | null }[]>`
    SELECT cut_key, resolved_at FROM film_notes WHERE project_id = ${projectId} AND thread_id = ${threadId}`;
  if (!note) return null;
  if (note.resolved_at) return 'This frame note is resolved. Reopen it in Play film before running the thread.';
  const cut = await readCut(sql, projectId);
  return cut?.key === note.cut_key ? null : 'This note refers to an earlier cut. Mark the relevant frame on the current film first.';
}
