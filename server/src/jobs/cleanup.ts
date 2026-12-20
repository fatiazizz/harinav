import { pool } from '../db/pool.js';
import { logger } from '../lib/logger.js';

/**
 * The retention clean-up (NFR-02, ARCHITECTURE §7). Runs at start-up and then
 * every hour. Each step is a single statement, safe to repeat, and the log
 * records only counts.
 *
 * - Expired sessions are deleted. The database cascade removes everything a
 *   guest session owns (trips, planning workflows), a signed-in session's
 *   history-OFF trips and its workflows. History-ON trips belong to the
 *   account and are not touched.
 * - Ended trips that are not kept in history (safety net for DEC-33).
 * - Location samples older than 24 hours (safety net; normally removed at trip end).
 * - A navigation that was created but never started (safety net for R09), after 24 hours.
 * - A saved plan's Google route preview after 30 days (DEC-40 cache limit); the plan
 *   itself (place IDs, the user's labels) stays until the user deletes it.
 * - Evaluation events older than 30 days.
 * Usage counters (provider_usage_daily) are cost records and are kept.
 */
export async function runCleanup(now = new Date()) {
  const run = async (sql: string) => (await pool.query(sql, [now])).rowCount ?? 0;
  const counts = {
    expiredSessions: await run(
      `DELETE FROM sessions
        WHERE expires_at <= $1 OR (absolute_expires_at IS NOT NULL AND absolute_expires_at <= $1)`,
    ),
    endedUnkeptTrips: await run(
      `DELETE FROM trips WHERE NOT retain_in_history AND status IN ('completed', 'cancelled')
          AND updated_at <= $1`,
    ),
    unstartedNavigations: await run(
      `DELETE FROM trips WHERE status = 'planned' AND NOT saved_plan
          AND created_at < $1::timestamptz - interval '24 hours'`,
    ),
    expiredRoutePreviews: await run(
      `UPDATE trips SET route_data = NULL WHERE saved_plan AND route_data IS NOT NULL
          AND created_at < $1::timestamptz - interval '30 days'`,
    ),
    oldLocationSamples: await run(
      `DELETE FROM location_samples WHERE recorded_at < $1::timestamptz - interval '24 hours'`,
    ),
    oldEvaluationEvents: await run(
      `DELETE FROM evaluation_events WHERE created_at < $1::timestamptz - interval '30 days'`,
    ),
  };
  return counts;
}

const HOUR_MS = 60 * 60 * 1000;

/** Starts the hourly schedule. The timer does not keep the process alive. */
export function scheduleCleanup(): () => void {
  const tick = () =>
    runCleanup()
      .then((counts) => logger.info({ cleanup: counts }, 'retention clean-up done'))
      .catch((err: unknown) =>
        logger.error({ err: (err as Error).message }, 'retention clean-up failed'),
      );
  void tick();
  const timer = setInterval(tick, HOUR_MS);
  timer.unref();
  return () => clearInterval(timer);
}
