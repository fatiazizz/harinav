import { pool } from '../../db/pool.js';
import type { CurrentSession } from '../../middleware/session.js';
import type { TripPlan } from '../planning/planTypes.js';

/**
 * Stores a manual plan as a workflow awaiting the user's confirmation, so the
 * confirm step uses the server's own plan rather than data sent back by the
 * browser. Older unconfirmed manual plans of the same session are replaced.
 */
export async function saveManualPlanWorkflow(
  session: CurrentSession,
  plan: TripPlan,
): Promise<string> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `DELETE FROM workflow_states
        WHERE session_id = $1 AND workflow_type = 'manual_planning'
          AND status = 'awaiting_confirmation'`,
      [session.id],
    );
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO workflow_states (session_id, user_id, workflow_type, status, plan_data)
       VALUES ($1, $2, 'manual_planning', 'awaiting_confirmation', $3) RETURNING id`,
      [session.id, session.userId, JSON.stringify(plan)],
    );
    await client.query('COMMIT');
    return rows[0]!.id;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
