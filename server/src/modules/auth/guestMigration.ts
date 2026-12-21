import { pool } from '../../db/pool.js';
import { AppError } from '../../lib/errors.js';
import type { CurrentSession } from '../../middleware/session.js';

/** Trips a guest session holds that can still be moved (planned or active). */
export async function guestTrips(guestSessionId: string) {
  const { rows } = await pool.query<{
    id: string;
    status: string;
    origin_label: string;
    destination_label: string;
    created_at: Date;
    stops: number;
  }>(
    `SELECT t.id, t.status, t.origin_label, t.destination_label, t.created_at,
            (SELECT count(*)::int FROM trip_stops s
              WHERE s.trip_id = t.id AND s.stop_type = 'waypoint') AS stops
       FROM trips t
      WHERE t.session_id = $1 AND t.status IN ('planned', 'active')
      ORDER BY t.created_at DESC`,
    [guestSessionId],
  );
  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    originLabel: r.origin_label,
    destinationLabel: r.destination_label,
    createdAt: r.created_at.toISOString(),
    stops: r.stops,
  }));
}

export async function guestHasTrips(sessionId: string): Promise<boolean> {
  const { rows } = await pool.query(
    `SELECT 1 FROM trips WHERE session_id = $1 AND status IN ('planned', 'active') LIMIT 1`,
    [sessionId],
  );
  return rows.length > 0;
}

/**
 * Moves the trips the user selected from their guest session to their account
 * (DEC-18, FR-03), in one transaction: ownership is reassigned, nothing is
 * copied. The trips follow the account's history setting. Everything else in
 * the guest session (unselected trips, planning drafts) is then deleted with it.
 * Preferences are never moved (guests have none stored).
 */
export async function migrateGuestTrips(
  session: CurrentSession,
  guestSessionId: string,
  tripIds: string[],
  activeChoice: 'account' | 'guest' | undefined,
): Promise<{ moved: number }> {
  const userId = session.userId!;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const selected = await client.query<{ id: string; status: string }>(
      `SELECT id, status FROM trips
        WHERE session_id = $1 AND id = ANY($2::uuid[]) AND status IN ('planned', 'active')
        FOR UPDATE`,
      [guestSessionId, tripIds],
    );
    if (selected.rows.length !== new Set(tripIds).size) {
      throw new AppError(422, 'invalid_selection', 'Some of these trips can no longer be moved.');
    }
    const { rows: privacy } = await client.query<{ save_trip_history: boolean }>(
      'SELECT save_trip_history FROM privacy_settings WHERE user_id = $1',
      [userId],
    );
    const retain = privacy[0]?.save_trip_history ?? false;

    // Both sides have an active trip: the user chooses which one stays active.
    const guestActive = selected.rows.find((t) => t.status === 'active');
    if (guestActive) {
      const { rows: accountActive } = await client.query<{ id: string }>(
        `SELECT id FROM trips WHERE user_id = $1 AND status = 'active' FOR UPDATE`,
        [userId],
      );
      if (accountActive[0]) {
        if (!activeChoice) {
          throw new AppError(
            409,
            'active_trip_conflict',
            'Your account already has a trip in progress. Choose which one stays active.',
          );
        }
        const ended = activeChoice === 'guest' ? accountActive[0].id : guestActive.id;
        await client.query(
          `UPDATE trips SET status = 'cancelled', cancelled_at = now(), updated_at = now()
            WHERE id = $1`,
          [ended],
        );
      }
    }

    await client.query(
      `UPDATE trips
          SET session_id = NULL, user_id = $2, retain_in_history = $3,
              ephemeral_session_id = CASE WHEN $3 OR saved_plan THEN NULL ELSE $4::uuid END,
              updated_at = now()
        WHERE id = ANY($1::uuid[])`,
      [tripIds, userId, retain, session.id],
    );
    // With history OFF, a trip that has ended is not kept (DEC-33).
    if (!retain) {
      await client.query(
        `DELETE FROM trips WHERE user_id = $1 AND NOT retain_in_history
            AND status IN ('completed', 'cancelled')`,
        [userId],
      );
    }
    await client.query(`DELETE FROM sessions WHERE id = $1 AND session_type = 'guest'`, [
      guestSessionId,
    ]);
    await client.query('COMMIT');
    return { moved: tripIds.length };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/** The user chose not to keep the guest trips: the guest session and all it holds go. */
export async function discardGuestSession(guestSessionId: string): Promise<void> {
  await pool.query(`DELETE FROM sessions WHERE id = $1 AND session_type = 'guest'`, [
    guestSessionId,
  ]);
}
