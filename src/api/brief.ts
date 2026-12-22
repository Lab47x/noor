import type { Query } from './context';

/** Only creator instructions advance a brief. A frame handoff is already part
 * of the original brief. Agent text and system updates are never instructions. */
export async function effectiveBrief(sql: Query, threadId: string, original: string) {
  const notes = await sql<{ id: string; body: string }[]>`
    SELECT id::text AS id, body FROM thread_events
    WHERE thread_id = ${threadId} AND author_kind = 'user'
      AND (kind = 'message' OR (kind = 'handoff' AND data->>'from' = 'project_chat'))
    ORDER BY thread_events.id`;
  const changes = notes.map((n, i) => `Revision ${i + 2}: ${n.body}`).join('\n\n');
  return {
    revision: notes.length + 1,
    event_ids: notes.map(n => n.id),
    effective_brief: changes
      ? [original, 'Creator changes, oldest first. Newer changes replace conflicting earlier requests.', changes].filter(Boolean).join('\n\n')
      : original,
  };
}
