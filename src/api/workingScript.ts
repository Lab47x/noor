// The working script: the current version of a project's script and the rules for changing it.
import type { Query } from './context';

/** Share the import lock with edits, review requests and decisions. */
export async function holdScript(sql: Query, projectId: string) {
  await sql`SELECT pg_advisory_xact_lock(hashtext(${'script:' + projectId}))`;
}

/** Must be called under holdScript. A stale review must never lock a different draft. */
export async function lockScript(sql: Query, projectId: string, decisionId: string, userId: string) {
  const [locked] = await sql`
    UPDATE scripts s SET status = 'locked', locked_at = now(), locked_by_user_id = ${userId}
    FROM script_reviews r WHERE r.decision_id = ${decisionId} AND s.id = r.script_id
      AND s.id = (SELECT id FROM current_scripts WHERE project_id = ${projectId})
      AND s.status <> 'locked' AND r.snapshot = noor_script_snapshot(s.id)
    RETURNING s.id`;
  return !!locked;
}
