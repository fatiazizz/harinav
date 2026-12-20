import type { PoolClient } from 'pg';
import { pool } from '../../db/pool.js';
import { AppError } from '../../lib/errors.js';
import type { CurrentSession } from '../../middleware/session.js';
import type { TripPlan } from '../planning/planTypes.js';

interface TripRow {
  id: string;
  status: string;
  retain_in_history: boolean;
  origin_label: string;
  destination_label: string;
  constraints: Record<string, unknown>;
  planned_stop_minutes: number | null;
  route_data: TripPlan | null;
  measured_distance_m: number | null;
  distance_quality: string | null;
  created_at: Date;
  started_at: Date | null;
  completed_at: Date | null;
  cancelled_at: Date | null;
}

interface StopRow {
  id: string;
  sequence_order: number;
  stop_type: string;
  place_id: string | null;
  label: string;
  display_name: string | null;
  category: string | null;
  duration_minutes: number | null;
  duration_source: string;
  status: string;
}

/** Rows the caller may see: their guest session, their history-OFF session, or their account. */
const OWNED_BY = `(t.session_id = $1 OR t.ephemeral_session_id = $1 OR t.user_id = $2)`;

function toDto(t: TripRow, stops: StopRow[]) {
  return {
    id: t.id,
    status: t.status,
    retainInHistory: t.retain_in_history,
    originLabel: t.origin_label,
    destinationLabel: t.destination_label,
    options: t.constraints,
    plannedStopMinutes: t.planned_stop_minutes,
    measuredDistanceMeters: t.measured_distance_m,
    distanceQuality: t.distance_quality,
    createdAt: t.created_at.toISOString(),
    startedAt: t.started_at?.toISOString() ?? null,
    completedAt: t.completed_at?.toISOString() ?? null,
    cancelledAt: t.cancelled_at?.toISOString() ?? null,
    stops: stops.map((s) => ({
      id: s.id,
      sequence: s.sequence_order,
      type: s.stop_type,
      placeId: s.place_id,
      label: s.label,
      displayName: s.display_name,
      category: s.category,
      durationMinutes: s.duration_minutes,
      durationSource: s.duration_source,
      status: s.status,
    })),
    /** Google route estimate: present only while the trip is planned or active. */
    plan: t.route_data,
  };
}
export type TripDto = ReturnType<typeof toDto>;

/** Where a new trip lives, following the owner type and privacy settings (DEC-07, DEC-33). */
async function ownerColumns(client: PoolClient, session: CurrentSession) {
  if (!session.userId) {
    return { user_id: null, session_id: session.id, ephemeral_session_id: null, retain: false };
  }
  const { rows } = await client.query<{ save_trip_history: boolean }>(
    'SELECT save_trip_history FROM privacy_settings WHERE user_id = $1',
    [session.userId],
  );
  const retain = rows[0]?.save_trip_history ?? false;
  return {
    user_id: session.userId,
    session_id: null,
    ephemeral_session_id: retain ? null : session.id,
    retain,
  };
}

async function loadStops(client: PoolClient | typeof pool, tripId: string) {
  const { rows } = await client.query<StopRow>(
    `SELECT id, sequence_order, stop_type, place_id, label, display_name, category,
            duration_minutes, duration_source, status
       FROM trip_stops WHERE trip_id = $1 ORDER BY sequence_order`,
    [tripId],
  );
  return rows;
}

/**
 * Creates a trip from a plan the user explicitly confirmed (FR-17, DEC-22).
 * Idempotent: confirming the same plan twice returns the same trip.
 */
export async function confirmTrip(
  session: CurrentSession,
  workflowId: string,
): Promise<{ trip: TripDto; created: boolean }> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const wf = await client.query<{ id: string; status: string; plan_data: TripPlan | null }>(
      `SELECT id, status, plan_data FROM workflow_states
        WHERE id = $1 AND (session_id = $2 OR user_id = $3) FOR UPDATE`,
      [workflowId, session.id, session.userId],
    );
    const workflow = wf.rows[0];
    if (!workflow) throw new AppError(404, 'not_found', 'Plan not found.');

    const existing = await client.query<{ id: string }>(
      'SELECT id FROM trips WHERE source_workflow_id = $1',
      [workflowId],
    );
    if (existing.rows[0]) {
      await client.query('COMMIT');
      const trip = await getTrip(session, existing.rows[0].id);
      if (!trip) throw new AppError(404, 'not_found', 'Trip not found.');
      return { trip, created: false };
    }
    if (workflow.status !== 'awaiting_confirmation' || !workflow.plan_data) {
      throw new AppError(409, 'plan_not_confirmable', 'This plan can no longer be confirmed.');
    }

    const plan = workflow.plan_data;
    // A hard deadline that cannot be met stays until the user changes it (FR-22).
    const agent = (plan as { agent?: { feasibility?: { status?: string } } }).agent;
    if (agent?.feasibility?.status === 'infeasible') {
      throw new AppError(
        409,
        'deadline_conflict',
        'This plan misses your arrival time. Choose one of the options first.',
      );
    }
    const owner = await ownerColumns(client, session);
    const origin = plan.points[0]!;
    const destination = plan.points[plan.points.length - 1]!;
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO trips (user_id, session_id, ephemeral_session_id, source_workflow_id,
                          retain_in_history, origin_label, destination_label, constraints,
                          planned_stop_minutes, route_data)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [
        owner.user_id,
        owner.session_id,
        owner.ephemeral_session_id,
        workflowId,
        owner.retain,
        origin.label,
        destination.label,
        JSON.stringify(plan.options),
        plan.totals.stopMinutes,
        JSON.stringify(plan),
      ],
    );
    const tripId = inserted.rows[0]!.id;

    for (const [i, p] of plan.points.entries()) {
      const gpsOrigin = p.kind === 'origin' && p.placeId === null;
      await client.query(
        `INSERT INTO trip_stops (trip_id, sequence_order, stop_type, place_id, label, display_name,
                                 category, latitude, longitude, duration_minutes, duration_source)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          tripId,
          i,
          p.kind === 'stop' ? 'waypoint' : p.kind,
          p.placeId,
          p.label,
          p.displayName,
          p.category,
          gpsOrigin ? p.location.lat : null,
          gpsOrigin ? p.location.lng : null,
          p.durationMinutes,
          p.durationSource ?? 'none',
        ],
      );
    }
    await client.query(
      `UPDATE workflow_states SET status = 'completed', completed_at = now(), updated_at = now()
        WHERE id = $1`,
      [workflowId],
    );
    await client.query('COMMIT');
    const trip = await getTrip(session, tripId);
    return { trip: trip!, created: true };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function getTrip(session: CurrentSession, tripId: string): Promise<TripDto | null> {
  const { rows } = await pool.query<TripRow>(
    `SELECT t.* FROM trips t WHERE t.id = $3 AND ${OWNED_BY}`,
    [session.id, session.userId, tripId],
  );
  const trip = rows[0];
  if (!trip) return null;
  return toDto(trip, await loadStops(pool, trip.id));
}

/** The caller's trips, newest first (summary only: no route data). */
export async function listTrips(session: CurrentSession) {
  const { rows } = await pool.query<TripRow>(
    `SELECT t.* FROM trips t WHERE ${OWNED_BY} ORDER BY t.created_at DESC LIMIT 50`,
    [session.id, session.userId],
  );
  return rows.map((t) => {
    const { plan: _plan, stops: _stops, ...summary } = toDto(t, []);
    return summary;
  });
}
