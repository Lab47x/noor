// The working script: the current version of a project's script and the rules for changing it.
import type { Query } from './context';

/** Locks the project's working script (a person approved the script-lock gate). */
export async function lockScript(sql: Query, projectId: string, userId: string) {
  await sql`UPDATE scripts SET status = 'locked', locked_at = now(), locked_by_user_id = ${userId}
            WHERE id = (SELECT id FROM current_scripts WHERE project_id = ${projectId})`;
}
