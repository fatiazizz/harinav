import type { PoolClient } from 'pg';
import { pool } from '../../db/pool.js';
import { AppError } from '../../lib/errors.js';
import type { CurrentSession } from '../../middleware/session.js';
import type { TripPlan } from '../planning/planTypes.js';
import { freshNames } from '../places/freshNames.js';

interface TripRow {
  id: string;
  status: string;
  retain_in_history: boolean;
  saved_plan: boolean;
  custom_name: string | null;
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
  label_source: string;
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
    /** A reusable plan the user chose to keep (R09); not a history record. */
    savedPlan: t.saved_plan,
    /** The user's own name for the trip (E04), or null for the default title. */
    customName: t.custom_name,
    title: t.custom_name ?? `${t.origin_label} → ${t.destination_label}`,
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
      labelSource: s.label_source,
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
export async function ownerColumns(client: PoolClient, session: CurrentSession) {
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
    `SELECT id, sequence_order, stop_type, place_id, label, display_name, label_source, category,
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
  opts: { save: boolean; name?: string | null } = { save: true },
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
    // A hard deadline that cannot be met stays until the user changes it (FR-22), in
    // both planners (R02).
    const agent = (plan as { agent?: { feasibility?: { status?: string } } }).agent;
    if ((plan.feasibility ?? agent?.feasibility)?.status === 'infeasible') {
      throw new AppError(
        409,
        'deadline_conflict',
        'This plan misses your arrival time. Choose one of the options first.',
      );
    }
    const owner = await ownerColumns(client, session);
    // DEC-46 (revised at CP8, UAT-08): a registered user's saved plan belongs to the
    // account whatever the history setting, so signing out never removes it. Saving is
    // consent to keep this one plan, not to keep trip history.
    if (opts.save && owner.user_id) owner.ephemeral_session_id = null;
    const origin = plan.points[0]!;
    const destination = plan.points[plan.points.length - 1]!;
    // A saved plan never keeps the user's GPS position: a plan from "my current location"
    // is saved without its route (it is recalculated from wherever the user starts).
    // A saved plan keeps no Google content at all (DEC-46 revised, migration 008): its
    // route, names and times are fetched fresh whenever it is shown or started.
    const keepRoute = !opts.save;
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO trips (user_id, session_id, ephemeral_session_id, source_workflow_id,
                          retain_in_history, origin_label, destination_label, constraints,
                          applied_preferences, planned_stop_minutes, route_data,
                          saved_plan, custom_name)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
      [
        owner.user_id,
        owner.session_id,
        owner.ephemeral_session_id,
        workflowId,
        owner.retain,
        origin.label,
        destination.label,
        JSON.stringify(plan.options),
        // Which preferences shaped this trip (FR-28); only the allowlisted keys and values.
        JSON.stringify(
          (plan as { agent?: { appliedPreferences?: unknown[] } }).agent?.appliedPreferences ?? [],
        ),
        plan.totals.stopMinutes,
        keepRoute ? JSON.stringify(plan) : null,
        opts.save,
        opts.name ?? null,
      ],
    );
    const tripId = inserted.rows[0]!.id;

    for (const [i, p] of plan.points.entries()) {
      const gpsPoint = p.kind === 'origin' && p.placeId === null && !opts.save;
      await client.query(
        `INSERT INTO trip_stops (trip_id, sequence_order, stop_type, place_id, label, display_name,
                                 category, latitude, longitude, duration_minutes, duration_source,
                                 label_source)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          tripId,
          i,
          p.kind === 'stop' ? 'waypoint' : p.kind,
          p.placeId,
          p.label,
          opts.save ? null : p.displayName,
          p.category,
          gpsPoint ? p.location.lat : null,
          gpsPoint ? p.location.lng : null,
          p.durationMinutes,
          p.durationSource ?? 'none',
          p.labelSource ?? (plan.source === 'agent' ? 'words' : 'typed'),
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

/**
 * A trip for display, with the current Google names of places whose name is not held
 * (saved plans and history keep only place IDs and labels). Fetched now, not stored.
 */
export async function getTripForDisplay(
  session: CurrentSession,
  tripId: string,
): Promise<TripDto | null> {
  const trip = await getTrip(session, tripId);
  if (!trip) return null;
  const missing = trip.stops.filter((s) => !s.displayName && s.placeId);
  const names = missing.length ? await freshNames(missing.map((s) => s.placeId)) : new Map();
  const stops = trip.stops.map((s) =>
    !s.displayName && s.placeId && names.has(s.placeId)
      ? { ...s, displayName: names.get(s.placeId)!.name as string }
      : s,
  );
  // A default title never shows typed search text when the place's name is known.
  const shown = (kind: string, fallback: string) => {
    const stop = stops.find((s) => s.type === kind);
    return stop?.labelSource === 'typed' && stop.displayName ? stop.displayName : fallback;
  };
  return {
    ...trip,
    stops,
    title:
      trip.customName ??
      `${shown('origin', trip.originLabel)} → ${shown('destination', trip.destinationLabel)}`,
  };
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
    `SELECT t.* FROM trips t WHERE ${OWNED_BY} AND (t.status <> 'planned' OR t.saved_plan)
      ORDER BY t.created_at DESC LIMIT 50`,
    [session.id, session.userId],
  );
  // A title made of typed search text ("tim hor → dolla") shows the places' current
  // names instead, fetched now and not stored (CP8-UAT-09).
  const untitled = rows.filter((t) => !t.custom_name).map((t) => t.id);
  const { rows: typed } = untitled.length
    ? await pool.query<{ trip_id: string; stop_type: string; place_id: string }>(
        `SELECT trip_id, stop_type, place_id FROM trip_stops
          WHERE trip_id = ANY($1::uuid[]) AND label_source = 'typed' AND place_id IS NOT NULL
            AND stop_type IN ('origin', 'destination')`,
        [untitled],
      )
    : { rows: [] };
  const names = await freshNames(typed.map((s) => s.place_id));
  const nameOf = (tripId: string, kind: string, fallback: string) => {
    const stop = typed.find((s) => s.trip_id === tripId && s.stop_type === kind);
    return (stop && names.get(stop.place_id)?.name) || fallback;
  };
  return rows.map((t) => {
    const { plan: _plan, stops: _stops, ...summary } = toDto(t, []);
    return t.custom_name
      ? summary
      : {
          ...summary,
          title: `${nameOf(t.id, 'origin', t.origin_label)} → ${nameOf(t.id, 'destination', t.destination_label)}`,
        };
  });
}

// ---------------------------------------------------------------- deletion (FR-15, DEC-39)

/** Hard deletes one of the caller's trips (stops and live data go with it). */
export async function deleteTrip(session: CurrentSession, tripId: string): Promise<boolean> {
  const { rowCount } = await pool.query(`DELETE FROM trips t WHERE t.id = $3 AND ${OWNED_BY}`, [
    session.id,
    session.userId,
    tripId,
  ]);
  return (rowCount ?? 0) > 0;
}

/**
 * Hard deletes all of the caller's trips (history, active and unstarted), and nobody
 * else's. Saved plans are not history and stay (DEC-46 revised): each is deleted on
 * its own.
 */
export async function deleteAllTrips(session: CurrentSession): Promise<number> {
  const { rowCount } = await pool.query(
    `DELETE FROM trips t WHERE ${OWNED_BY} AND NOT t.saved_plan`,
    [session.id, session.userId],
  );
  return rowCount ?? 0;
}

// ---------------------------------------------------------------- lifecycle (FR-13)

/** Starting is done by live navigation (navigationService.startNavigation), which needs a position. */
export type TripAction = 'complete' | 'cancel';

const TRANSITIONS: Record<TripAction, { from: string[]; to: string; stamp: string }> = {
  complete: { from: ['active'], to: 'completed', stamp: 'completed_at' },
  cancel: { from: ['planned', 'active'], to: 'cancelled', stamp: 'cancelled_at' },
};

/**
 * Moves a trip along planned → active → completed, or planned/active → cancelled.
 * Anything else is refused and the trip is unchanged. At most one active trip
 * per owner (database index). When a trip ends, the database clears its route
 * data, coordinates and live state (migration 002); a trip that is not kept in
 * history (guest, or history OFF) is then deleted (DEC-33). The answer still
 * carries the final summary.
 */
export async function transitionTrip(
  session: CurrentSession,
  tripId: string,
  action: TripAction,
): Promise<{ trip: TripDto; kept: boolean }> {
  const rule = TRANSITIONS[action];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<{ id: string; status: string; retain_in_history: boolean }>(
      `SELECT t.id, t.status, t.retain_in_history FROM trips t
        WHERE t.id = $3 AND ${OWNED_BY} FOR UPDATE`,
      [session.id, session.userId, tripId],
    );
    const row = rows[0];
    if (!row) throw new AppError(404, 'not_found', 'Trip not found.');
    if (!rule.from.includes(row.status)) {
      throw new AppError(
        409,
        'invalid_transition',
        `A ${row.status} trip cannot be ${action === 'complete' ? 'completed' : 'cancelled'}.`,
      );
    }
    try {
      // The trip's own measured distance (DEC-44) is copied from the navigation state in
      // the same statement, before the trip-end trigger deletes that state.
      await client.query(
        // Ending a saved plan (cancel) also ends it as a saved plan (R09).
        `UPDATE trips SET status = $2, ${rule.stamp} = now(), updated_at = now(), saved_plan = false,
                measured_distance_m = (SELECT round(a.measured_distance_m)::int
                                         FROM active_trip_state a WHERE a.trip_id = $1),
                distance_quality = (SELECT CASE WHEN a.measurement_gaps > 0 THEN 'incomplete'
                                                ELSE 'approximate' END
                                      FROM active_trip_state a WHERE a.trip_id = $1)
          WHERE id = $1`,
        [tripId, rule.to],
      );
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        throw new AppError(
          409,
          'active_trip_exists',
          'Another trip is already in progress. End it before starting this one.',
        );
      }
      throw err;
    }
    const ended = rule.to === 'completed' || rule.to === 'cancelled';
    const { rows: after } = await client.query<TripRow>('SELECT * FROM trips WHERE id = $1', [
      tripId,
    ]);
    const trip = toDto(after[0]!, await loadStops(client, tripId));
    const kept = !ended || row.retain_in_history;
    if (!kept) await client.query('DELETE FROM trips WHERE id = $1', [tripId]);
    await client.query('COMMIT');
    return { trip, kept };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------- R09, E04, E01

/**
 * Removes a trip that "Start navigation" created but could not start (no position,
 * route failure), and lets the same plan be started or saved again. Only an
 * unsaved, never-started trip is affected.
 */
export async function discardUnstarted(session: CurrentSession, tripId: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<{ source_workflow_id: string | null }>(
      `DELETE FROM trips t WHERE t.id = $3 AND ${OWNED_BY} AND t.status = 'planned'
          AND NOT t.saved_plan RETURNING source_workflow_id`,
      [session.id, session.userId, tripId],
    );
    const wf = rows[0]?.source_workflow_id;
    if (wf) {
      await client.query(
        `UPDATE workflow_states SET status = 'awaiting_confirmation', completed_at = NULL,
                updated_at = now() WHERE id = $1 AND status = 'completed'`,
        [wf],
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/** A trip name is the user's own label: plain single-line text, 1–60 characters. */
export const TRIP_NAME_MAX = 60;

/**
 * Renames one of the caller's trips (E04), or clears the name (null). Nothing else
 * changes: not the places, the route, the status, the retention or the timestamps
 * that drive clean-up. No external service is called.
 */
export async function renameTrip(
  session: CurrentSession,
  tripId: string,
  name: string | null,
): Promise<TripDto | null> {
  const { rowCount } = await pool.query(
    `UPDATE trips t SET custom_name = $4 WHERE t.id = $3 AND ${OWNED_BY}`,
    [session.id, session.userId, tripId, name],
  );
  return rowCount ? getTrip(session, tripId) : null;
}

/**
 * A new editable draft from one of the caller's trips (E01): the stored place IDs,
 * the user's own labels, the stop order, categories and planned stop minutes, the
 * route options and the custom name as a suggestion. Nothing from Google is reused:
 * names, routes and times are fetched fresh when the user plans the draft. No GPS
 * position, route line or deadline is carried over, and the original trip is not
 * changed.
 */
export async function replanDraft(session: CurrentSession, tripId: string) {
  const trip = await getTrip(session, tripId);
  if (!trip) return null;
  const destination = trip.stops.find((s) => s.type === 'destination');
  if (!destination?.placeId) return null;
  // The places' current names are fetched now (never copied from storage, CP8-UAT-09);
  // a typed search fragment is never shown as the place's name.
  const names = await freshNames(trip.stops.map((s) => s.placeId));
  const place = (s: { placeId: string | null; label: string; labelSource: string }) => {
    const fresh = names.get(s.placeId!);
    return {
      placeId: s.placeId!,
      label: s.label,
      labelSource: s.labelSource,
      displayName: fresh?.name ?? s.label,
      secondaryText: fresh?.address ?? '',
    };
  };
  const options = trip.options as { avoidTolls?: boolean; avoidHighways?: boolean };
  return {
    // The user starts from wherever they are now; they can choose another start.
    origin: { kind: 'current' as const },
    destination: place(destination),
    stops: trip.stops
      .filter((s) => s.type === 'waypoint' && s.placeId)
      .map((s) => ({
        ...place(s),
        category: s.category ?? 'other',
        minutes: s.durationSource === 'user' ? s.durationMinutes : null,
      })),
    avoidTolls: options.avoidTolls ?? false,
    avoidHighways: options.avoidHighways ?? false,
    name: trip.customName,
  };
}
