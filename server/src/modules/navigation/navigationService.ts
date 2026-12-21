import { freshNames } from '../places/freshNames.js';
import type { PoolClient } from 'pg';
import type { AgentPlanDetails } from '../../agent/finalise.js';
import { pool } from '../../db/pool.js';
import { decodePolyline, routePosition, type Point } from '../../domain/geo.js';
import {
  NAV,
  assessUpdate,
  currentTarget,
  deadlineStatus,
  lineLengthMeters,
  measureStep,
  navigationDeadline,
  navigationEta,
  type NavStop,
  type StopStatus,
} from '../../domain/navigation.js';
import { getMapsProvider } from '../../integrations/maps/index.js';
import { ProviderError, toAppError } from '../../integrations/maps/providerErrors.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import type { CurrentSession } from '../../middleware/session.js';
import type { TripPlan } from '../planning/planTypes.js';
import { computeTotals } from '../../domain/tripTotals.js';
import { ownerColumns } from '../trips/tripRepository.js';

/**
 * Live navigation (CP7, FR-12, FR-16, DEC-30, DEC-45). The planned trip stays as
 * confirmed; the navigation session lives in `active_trip_state` and the last three
 * `location_samples`, both deleted by the database when the trip ends. No AI calls.
 */

const ROUTE_TIMEOUT_MS = 8000;
const OWNED_BY = `(t.session_id = $1 OR t.ephemeral_session_id = $1 OR t.user_id = $2)`;

type RouteData = TripPlan & { agent?: AgentPlanDetails };

interface StoredRoute {
  encodedPolyline: string;
  distanceMeters: number;
  durationSeconds: number;
  trafficAware: boolean;
  computedAt: string;
  lengthM: number;
}

export type Notice =
  | 'started'
  | 'on_route'
  | 'off_route'
  | 'rerouted'
  | 'reroute_waiting'
  | 'reroute_failed'
  | 'inaccurate'
  | 'too_soon'
  | 'arrived_stop'
  | 'left_stop'
  | 'arrived_destination'
  | 'stop_done'
  | 'stop_skipped';

interface Progress {
  remainingDistanceM?: number;
  remainingDrivingS?: number;
  remainingStopS?: number;
  offRouteM?: number;
  accuracyM?: number;
  notice?: Notice;
  lastUpdateAt?: string;
}

interface StateRow {
  current_route: StoredRoute;
  remaining_from_seq: number;
  eta_at: Date | null;
  off_route_count: number;
  last_reroute_at: Date | null;
  reroute_count: number;
  measured_distance_m: number;
  measurement_gaps: number;
  deadline_kind: 'clock' | 'relative' | 'duration' | null;
  deadline_at: Date | null;
  progress: Progress;
}

interface StopRow {
  sequence_order: number;
  stop_type: 'origin' | 'waypoint' | 'destination';
  place_id: string | null;
  label: string;
  display_name: string | null;
  label_source: string;
  duration_minutes: number | null;
  status: StopStatus;
  arrived_at: Date | null;
}

interface Loaded {
  trip: {
    id: string;
    status: string;
    started_at: Date | null;
    route_data: RouteData | null;
    saved_plan: boolean;
    constraints: { avoidTolls?: boolean; avoidHighways?: boolean };
  };
  stops: StopRow[];
}

async function load(
  client: PoolClient,
  session: CurrentSession,
  tripId: string,
  lock: boolean,
): Promise<Loaded> {
  const { rows } = await client.query<Loaded['trip']>(
    `SELECT t.id, t.status, t.started_at, t.route_data, t.saved_plan, t.constraints FROM trips t
      WHERE t.id = $3 AND ${OWNED_BY} ${lock ? 'FOR UPDATE' : ''}`,
    [session.id, session.userId, tripId],
  );
  if (!rows[0]) throw new AppError(404, 'not_found', 'Trip not found.');
  const stops = await client.query<StopRow>(
    `SELECT sequence_order, stop_type, place_id, label, display_name, label_source,
            duration_minutes, status, arrived_at
       FROM trip_stops WHERE trip_id = $1 ORDER BY sequence_order`,
    [tripId],
  );
  return { trip: rows[0], stops: stops.rows };
}

function navStops(plan: RouteData, stops: StopRow[]): NavStop[] {
  return stops
    .filter((s) => s.stop_type !== 'origin')
    .map((s) => ({
      seq: s.sequence_order,
      kind: s.stop_type === 'destination' ? ('destination' as const) : ('stop' as const),
      location: plan.points[s.sequence_order]!.location,
      minutes: s.duration_minutes ?? 0,
      status: s.status,
      arrivedAt: s.arrived_at,
    }));
}

function decode(route: StoredRoute): Point[] {
  try {
    return decodePolyline(route.encodedPolyline);
  } catch {
    return [];
  }
}

/**
 * A route from the user's position through the stops still ahead, in their planned
 * order, to the destination (DEC-30: rerouting never drops or reorders stops).
 */
async function routeFrom(
  from: Point,
  plan: RouteData,
  stops: StopRow[],
  nav: NavStop[],
  /** At departure only: a point of the route the user chose (E02), passed as `via`. */
  keepTo: Point | null = null,
): Promise<StoredRoute> {
  const ahead = nav.filter((s) => s.status === 'pending' && s.kind === 'stop');
  const placeOf = (seq: number) => stops.find((s) => s.sequence_order === seq)!.place_id!;
  const destination = nav.find((s) => s.kind === 'destination')!;
  const r = await getMapsProvider().computeRoute(
    {
      origin: { location: from },
      intermediates: [
        ...(keepTo && ahead.length === 0 ? [{ location: keepTo, via: true }] : []),
        ...ahead.map((s) => ({ placeId: placeOf(s.seq) })),
      ],
      destination: { placeId: placeOf(destination.seq) },
      avoidTolls: plan.options.avoidTolls,
      avoidHighways: plan.options.avoidHighways,
    },
    { timeoutMs: ROUTE_TIMEOUT_MS },
  );
  const stored = {
    encodedPolyline: r.encodedPolyline,
    distanceMeters: r.distanceMeters,
    durationSeconds: r.durationSeconds,
    trafficAware: r.trafficAware,
    computedAt: new Date().toISOString(),
    lengthM: 0,
  };
  const line = decode(stored);
  // Our own length of the line, so "share of the route ahead" uses one unit throughout.
  stored.lengthM = line.length > 1 ? Math.round(lineLengthMeters(line)) : r.distanceMeters;
  return stored;
}

function remainingFrom(nav: NavStop[]): number {
  return currentTarget(nav)?.seq ?? nav[nav.length - 1]!.seq;
}

// ---------------------------------------------------------------- the view

export interface NavigationView {
  tripId: string;
  startedAt: string;
  route: Omit<StoredRoute, 'lengthM'>;
  stops: {
    seq: number;
    kind: 'stop' | 'destination';
    label: string;
    displayName: string | null;
    /** CP8-UAT-09: 'typed' labels are search text, never shown beside the name. */
    labelSource: string;
    location: Point;
    minutes: number;
    status: StopStatus;
  }[];
  next: {
    seq: number;
    label: string;
    displayName: string | null;
    labelSource: string;
    kind: string;
    status: StopStatus;
  } | null;
  eta: string | null;
  remainingDistanceM: number | null;
  remainingDrivingS: number | null;
  remainingStopS: number | null;
  deadline: {
    kind: 'clock' | 'relative' | 'duration';
    at: string;
    status: 'on_time' | 'at_risk' | 'late';
    minutes: number;
  } | null;
  offRoute: { count: number; needed: number; thresholdM: number; distanceM: number | null };
  reroutes: { count: number; lastAt: string | null };
  accuracyM: number | null;
  maxAccuracyM: number;
  updateIntervalMs: number;
  notice: Notice | null;
  lastUpdateAt: string | null;
  arrivedAtDestination: boolean;
}

function view(l: Loaded, s: StateRow): NavigationView {
  const plan = l.trip.route_data!;
  const nav = navStops(plan, l.stops);
  const target = currentTarget(nav);
  const label = (seq: number) => l.stops.find((x) => x.sequence_order === seq)!;
  const eta = s.eta_at;
  const destination = nav[nav.length - 1]!;
  return {
    tripId: l.trip.id,
    startedAt: l.trip.started_at!.toISOString(),
    route: {
      encodedPolyline: s.current_route.encodedPolyline,
      distanceMeters: s.current_route.distanceMeters,
      durationSeconds: s.current_route.durationSeconds,
      trafficAware: s.current_route.trafficAware,
      computedAt: s.current_route.computedAt,
    },
    stops: nav.map((n) => ({
      seq: n.seq,
      kind: n.kind,
      label: label(n.seq).label,
      displayName: label(n.seq).display_name,
      labelSource: label(n.seq).label_source,
      location: n.location,
      minutes: n.minutes,
      status: n.status,
    })),
    next: target
      ? {
          seq: target.seq,
          label: label(target.seq).label,
          displayName: label(target.seq).display_name,
          labelSource: label(target.seq).label_source,
          kind: target.kind,
          status: target.status,
        }
      : null,
    eta: eta ? eta.toISOString() : null,
    remainingDistanceM: s.progress.remainingDistanceM ?? null,
    remainingDrivingS: s.progress.remainingDrivingS ?? null,
    remainingStopS: s.progress.remainingStopS ?? null,
    deadline:
      s.deadline_kind && s.deadline_at && eta
        ? {
            kind: s.deadline_kind,
            at: s.deadline_at.toISOString(),
            ...deadlineStatus(eta, s.deadline_at),
          }
        : null,
    offRoute: {
      count: s.off_route_count,
      needed: NAV.OFF_ROUTE_UPDATES,
      thresholdM: NAV.OFF_ROUTE_M,
      distanceM: s.progress.offRouteM ?? null,
    },
    reroutes: {
      count: s.reroute_count,
      lastAt: s.last_reroute_at ? s.last_reroute_at.toISOString() : null,
    },
    accuracyM: s.progress.accuracyM ?? null,
    maxAccuracyM: NAV.MAX_ACCURACY_M,
    updateIntervalMs: NAV.UPDATE_INTERVAL_MS,
    notice: s.progress.notice ?? null,
    lastUpdateAt: s.progress.lastUpdateAt ?? null,
    arrivedAtDestination: destination.status === 'arrived',
  };
}

async function state(client: PoolClient, tripId: string): Promise<StateRow> {
  const { rows } = await client.query<StateRow>(
    'SELECT * FROM active_trip_state WHERE trip_id = $1',
    [tripId],
  );
  if (!rows[0]) throw new AppError(409, 'not_navigating', 'This trip is not being navigated.');
  return rows[0];
}

async function inTransaction<T>(run: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await run(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

async function storeSample(
  client: PoolClient,
  tripId: string,
  p: Point,
  accuracyM: number,
  at: Date,
) {
  await client.query(
    `INSERT INTO location_samples (trip_id, latitude, longitude, accuracy_m, recorded_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [tripId, p.lat, p.lng, accuracyM, at],
  );
  // Keep only the last three (DEC-30, data minimisation).
  await client.query(
    `DELETE FROM location_samples WHERE trip_id = $1 AND id NOT IN (
       SELECT id FROM location_samples WHERE trip_id = $1
        ORDER BY recorded_at DESC LIMIT ${NAV.SAMPLES_KEPT})`,
    [tripId],
  );
}

// ---------------------------------------------------------------- start

export interface Fix {
  lat: number;
  lng: number;
  accuracyM: number;
}

/**
 * Starts navigation from a saved, planned trip: the route and ETA are recalculated
 * from where the user is now, and the deadline is fixed (DEC-45).
 */
export async function startNavigation(
  session: CurrentSession,
  tripId: string,
  fix: Fix,
  now: () => Date = () => new Date(),
): Promise<NavigationView> {
  if (!(fix.accuracyM <= NAV.MAX_ACCURACY_M)) {
    throw new AppError(
      422,
      'location_inaccurate',
      `Your location is not precise enough to navigate (±${Math.round(fix.accuracyM)} m; at most ±${NAV.MAX_ACCURACY_M} m).`,
    );
  }
  // Read first, call Google outside the transaction, then start in one transaction.
  const client = await pool.connect();
  let loaded: Loaded;
  try {
    loaded = await load(client, session, tripId, false);
  } finally {
    client.release();
  }
  if (loaded.trip.status !== 'planned') {
    throw new AppError(
      409,
      'invalid_transition',
      `A ${loaded.trip.status} trip cannot be started.`,
    );
  }
  // A saved plan stays reusable (R09): navigation runs on a fresh, unsaved copy.
  if (loaded.trip.saved_plan) {
    const copyId = await copyForNavigation(session, tripId);
    try {
      return await startNavigation(session, copyId, fix, now);
    } catch (err) {
      await pool
        .query(`DELETE FROM trips WHERE id = $1 AND status = 'planned'`, [copyId])
        .catch(() => undefined);
      throw err;
    }
  }
  const from = { lat: fix.lat, lng: fix.lng };
  let plan = loaded.trip.route_data;
  let route: StoredRoute;
  let freshPlan: RouteData | null = null;
  try {
    if (plan) {
      // The route the user picked (E02) is kept at departure through its via point.
      const chosen = plan.routeOptions?.[plan.selectedRoute ?? 0];
      route = await routeFrom(
        from,
        plan,
        loaded.stops,
        navStops(plan, loaded.stops),
        chosen && !chosen.isDefault ? chosen.via : null,
      );
    } else {
      // No stored route (a saved plan's copy): plan it now from where the user is.
      ({ plan: freshPlan, route } = await planFrom(from, loaded, now()));
      plan = freshPlan;
    }
  } catch (err) {
    if (err instanceof ProviderError) throw toAppError(err);
    throw err;
  }

  return inTransaction(async (c) => {
    const l = await load(c, session, tripId, true);
    if (l.trip.status !== 'planned') {
      throw new AppError(409, 'invalid_transition', `A ${l.trip.status} trip cannot be started.`);
    }
    const startedAt = now();
    try {
      await c.query(
        `UPDATE trips SET status = 'active', started_at = $2, updated_at = now(),
                route_data = COALESCE($3::jsonb, route_data) WHERE id = $1`,
        [tripId, startedAt, freshPlan ? JSON.stringify(freshPlan) : null],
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
    const nav = navStops(plan!, l.stops);
    // The new route starts where the user is, so nothing of it is behind them yet.
    const eta = navigationEta({
      routeDurationS: route.durationSeconds,
      routeLengthM: route.lengthM,
      alongMeters: 0,
      stops: nav,
      now: startedAt,
    });
    // AI plans keep the deadline in `agent`, manual plans at the top level (R02).
    const spec = plan!.agent?.deadline ?? plan!.deadline ?? null;
    const checked = plan!.agent?.feasibility ?? plan!.feasibility;
    const deadline = navigationDeadline(
      spec,
      checked && 'deadline' in checked ? checked.deadline : null,
      startedAt,
    );
    const progress: Progress = {
      remainingDistanceM: eta.remainingDistanceM,
      remainingDrivingS: eta.remainingDrivingS,
      remainingStopS: eta.remainingStopS,
      offRouteM: 0,
      accuracyM: Math.round(fix.accuracyM),
      notice: 'started',
      lastUpdateAt: startedAt.toISOString(),
    };
    await c.query(
      `INSERT INTO active_trip_state (trip_id, current_route, remaining_from_seq, eta_at,
                                      deadline_kind, deadline_at, progress)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        tripId,
        JSON.stringify(route),
        remainingFrom(nav),
        eta.eta,
        deadline?.kind ?? null,
        deadline?.at ?? null,
        JSON.stringify(progress),
      ],
    );
    await storeSample(c, tripId, from, fix.accuracyM, startedAt);
    return view(
      { ...l, trip: { ...l.trip, status: 'active', started_at: startedAt, route_data: plan! } },
      await state(c, tripId),
    );
  });
}

// ---------------------------------------------------------------- read (restore)

export async function getNavigation(
  session: CurrentSession,
  tripId: string,
): Promise<NavigationView> {
  const client = await pool.connect();
  try {
    const l = await load(client, session, tripId, false);
    if (l.trip.status !== 'active') {
      throw new AppError(409, 'not_navigating', 'This trip is not being navigated.');
    }
    return view(l, await state(client, tripId));
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------- location updates

/**
 * One location update (about every 15 s). Refreshes the ETA, follows arrival at
 * stops, counts off-route updates and reroutes when DEC-30 says so.
 */
export async function locationUpdate(
  session: CurrentSession,
  tripId: string,
  fix: Fix,
  now: () => Date = () => new Date(),
): Promise<NavigationView> {
  return inTransaction(async (c) => {
    const l = await load(c, session, tripId, true);
    if (l.trip.status !== 'active') {
      throw new AppError(409, 'not_navigating', 'This trip is not being navigated.');
    }
    const s = await state(c, tripId);
    const plan = l.trip.route_data!;
    const at = now();
    const point = { lat: fix.lat, lng: fix.lng };

    const last = await c.query<{ latitude: string; longitude: string; recorded_at: Date }>(
      `SELECT latitude, longitude, recorded_at FROM location_samples
        WHERE trip_id = $1 ORDER BY recorded_at DESC LIMIT 1`,
      [tripId],
    );
    const previous = last.rows[0]
      ? {
          point: { lat: Number(last.rows[0].latitude), lng: Number(last.rows[0].longitude) },
          at: last.rows[0].recorded_at,
        }
      : null;
    const setProgress = async (p: Progress) => {
      await c.query(
        `UPDATE active_trip_state SET progress = progress || $2::jsonb, updated_at = now()
          WHERE trip_id = $1`,
        [tripId, JSON.stringify(p)],
      );
    };

    if (previous && at.getTime() - previous.at.getTime() < NAV.MIN_UPDATE_GAP_MS) {
      await setProgress({ notice: 'too_soon' });
      return view(l, await state(c, tripId));
    }

    let nav = navStops(plan, l.stops);
    const assessment = assessUpdate({
      route: decode(s.current_route),
      stops: nav,
      counters: { offRouteCount: s.off_route_count, lastRerouteAt: s.last_reroute_at },
      sample: { point, accuracyM: fix.accuracyM, at },
    });
    if (!assessment.valid) {
      // Not stored and not counted either way (DEC-30 "valid updates").
      await setProgress({ notice: 'inaccurate', accuracyM: Math.round(fix.accuracyM) });
      return view(l, await state(c, tripId));
    }

    let notice: Notice = assessment.offRouteCount > 0 ? 'off_route' : 'on_route';
    if (assessment.stopChange) {
      const { seq, status } = assessment.stopChange;
      await c.query(
        `UPDATE trip_stops SET status = $3,
                ${status === 'arrived' ? 'arrived_at' : 'departed_at'} = $4
          WHERE trip_id = $1 AND sequence_order = $2`,
        [tripId, seq, status, at],
      );
      nav = nav.map((n) =>
        n.seq === seq ? { ...n, status, arrivedAt: status === 'arrived' ? at : n.arrivedAt } : n,
      );
      const isDestination = nav.find((n) => n.seq === seq)!.kind === 'destination';
      notice =
        status === 'completed'
          ? 'left_stop'
          : isDestination
            ? 'arrived_destination'
            : 'arrived_stop';
    }

    let route = s.current_route;
    let alongMeters = assessment.alongMeters;
    let offRouteCount = assessment.offRouteCount;
    let lastRerouteAt = s.last_reroute_at;
    let rerouteCount = s.reroute_count;
    if (assessment.reroute === 'waiting') notice = 'reroute_waiting';
    if (assessment.reroute === 'due') {
      lastRerouteAt = at; // an attempt counts, so a failing provider is not called every update
      try {
        route = await routeFrom(point, plan, l.stops, nav);
        alongMeters = 0;
        offRouteCount = 0;
        rerouteCount += 1;
        notice = 'rerouted';
      } catch (err) {
        if (!(err instanceof ProviderError)) throw err;
        logger.warn({ kind: err.kind }, 'reroute failed; keeping the current route');
        notice = 'reroute_failed';
      }
    }

    const eta = navigationEta({
      routeDurationS: route.durationSeconds,
      routeLengthM: route.lengthM,
      alongMeters,
      stops: nav,
      now: at,
    });
    const step = measureStep(previous, { point, at });
    await c.query(
      `UPDATE active_trip_state
          SET current_route = $2, remaining_from_seq = $3, eta_at = $4, off_route_count = $5,
              last_reroute_at = $6, reroute_count = $7,
              measured_distance_m = measured_distance_m + $8,
              measurement_gaps = measurement_gaps + $9,
              progress = $10, updated_at = now()
        WHERE trip_id = $1`,
      [
        tripId,
        JSON.stringify(route),
        remainingFrom(nav),
        eta.eta,
        offRouteCount,
        lastRerouteAt,
        rerouteCount,
        step.addM,
        step.gap ? 1 : 0,
        JSON.stringify({
          remainingDistanceM: eta.remainingDistanceM,
          remainingDrivingS: eta.remainingDrivingS,
          remainingStopS: eta.remainingStopS,
          offRouteM: Math.round(assessment.offRouteMeters),
          accuracyM: Math.round(fix.accuracyM),
          notice,
          lastUpdateAt: at.toISOString(),
        } satisfies Progress),
      ],
    );
    await storeSample(c, tripId, point, fix.accuracyM, at);
    const fresh = await load(c, session, tripId, false);
    return view(fresh, await state(c, tripId));
  });
}

// ---------------------------------------------------------------- the user's stop actions

/**
 * "Done here" or "Skip this stop" for the stop the user is heading to or is at:
 * an explicit user choice (DEC-30). A skip recalculates the route through the stops
 * still ahead, in the same order.
 */
export async function stopAction(
  session: CurrentSession,
  tripId: string,
  seq: number,
  action: 'done' | 'skip',
  now: () => Date = () => new Date(),
): Promise<NavigationView> {
  return inTransaction(async (c) => {
    const l = await load(c, session, tripId, true);
    if (l.trip.status !== 'active') {
      throw new AppError(409, 'not_navigating', 'This trip is not being navigated.');
    }
    const s = await state(c, tripId);
    const plan = l.trip.route_data!;
    let nav = navStops(plan, l.stops);
    const target = currentTarget(nav);
    if (!target || target.seq !== seq || target.kind !== 'stop') {
      throw new AppError(409, 'not_current_stop', 'This is not the stop you are heading to.');
    }
    const at = now();
    const status: StopStatus = action === 'skip' ? 'skipped' : 'completed';
    await c.query(
      `UPDATE trip_stops SET status = $3, departed_at = COALESCE(departed_at, $4)
        WHERE trip_id = $1 AND sequence_order = $2`,
      [tripId, seq, status, at],
    );
    nav = nav.map((n) => (n.seq === seq ? { ...n, status } : n));

    let route = s.current_route;
    let alongM = 0;
    let notice: Notice = action === 'skip' ? 'stop_skipped' : 'stop_done';
    let rerouteCount = s.reroute_count;
    let lastRerouteAt = s.last_reroute_at;
    const last = await c.query<{ latitude: string; longitude: string }>(
      `SELECT latitude, longitude FROM location_samples WHERE trip_id = $1
        ORDER BY recorded_at DESC LIMIT 1`,
      [tripId],
    );
    const here = last.rows[0]
      ? { lat: Number(last.rows[0].latitude), lng: Number(last.rows[0].longitude) }
      : null;
    if (here) {
      const line = decode(route);
      if (line.length > 1) alongM = routePosition(here, line).alongRouteMeters;
      if (action === 'skip') {
        try {
          route = await routeFrom(here, plan, l.stops, nav);
          alongM = 0;
          rerouteCount += 1;
          lastRerouteAt = at;
        } catch (err) {
          if (!(err instanceof ProviderError)) throw err;
          notice = 'reroute_failed';
        }
      }
    }
    const eta = navigationEta({
      routeDurationS: route.durationSeconds,
      routeLengthM: route.lengthM,
      alongMeters: alongM,
      stops: nav,
      now: at,
    });
    await c.query(
      `UPDATE active_trip_state
          SET current_route = $2, remaining_from_seq = $3, eta_at = $4, off_route_count = 0,
              reroute_count = $5, last_reroute_at = $6,
              progress = progress || $7::jsonb, updated_at = now()
        WHERE trip_id = $1`,
      [
        tripId,
        JSON.stringify(route),
        remainingFrom(nav),
        eta.eta,
        rerouteCount,
        lastRerouteAt,
        JSON.stringify({
          remainingDistanceM: eta.remainingDistanceM,
          remainingDrivingS: eta.remainingDrivingS,
          remainingStopS: eta.remainingStopS,
          notice,
        } satisfies Progress),
      ],
    );
    const fresh = await load(c, session, tripId, false);
    return view(fresh, await state(c, tripId));
  });
}

/**
 * Copies a saved plan into a new, unsaved trip owned like any new trip (history
 * setting, guest session). Only place IDs, the user's labels, stop order, categories,
 * stop minutes, route options and the name are copied; never a route or a position.
 */
async function copyForNavigation(session: CurrentSession, savedId: string): Promise<string> {
  const id = await inTransaction(async (c) => {
    const owner = await ownerColumns(c, session);
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO trips (user_id, session_id, ephemeral_session_id, retain_in_history,
                          origin_label, destination_label, constraints, planned_stop_minutes,
                          custom_name, saved_plan)
       SELECT $3, $4, $5, $6, t.origin_label, t.destination_label, t.constraints,
              t.planned_stop_minutes, t.custom_name, false
         FROM trips t WHERE t.id = $7 AND ${OWNED_BY} AND t.saved_plan
       RETURNING id`,
      [
        session.id,
        session.userId,
        owner.user_id,
        owner.session_id,
        owner.ephemeral_session_id,
        owner.retain,
        savedId,
      ],
    );
    const id = rows[0]?.id;
    if (!id) throw new AppError(404, 'not_found', 'Trip not found.');
    await c.query(
      `INSERT INTO trip_stops (trip_id, sequence_order, stop_type, place_id, label, display_name,
                               category, duration_minutes, duration_source, label_source)
       SELECT $1, sequence_order, stop_type, place_id, label, display_name, category,
              duration_minutes, duration_source, label_source
         FROM trip_stops WHERE trip_id = $2`,
      [id, savedId],
    );
    return id;
  });
  // The navigated copy shows the places' current names (operational: cleared at trip
  // end, migration 003); the saved plan itself keeps none (CP8-UAT-09).
  const { rows: ids } = await pool.query<{ place_id: string }>(
    `SELECT DISTINCT place_id FROM trip_stops WHERE trip_id = $1 AND place_id IS NOT NULL`,
    [id],
  );
  const names = await freshNames(ids.map((r) => r.place_id));
  for (const [placeId, n] of names) {
    await pool.query(
      `UPDATE trip_stops SET display_name = $3 WHERE trip_id = $1 AND place_id = $2`,
      [id, placeId, n.name.slice(0, 200)],
    );
  }
  return id;
}

/**
 * A fresh plan for a trip that has no stored route: one Routes call from the user's
 * position through the stops in their order. Positions of the stops come from the
 * route itself, so no extra place lookups are made.
 */
async function planFrom(
  from: Point,
  loaded: Loaded,
  at: Date,
): Promise<{ plan: RouteData; route: StoredRoute }> {
  const stops = loaded.stops;
  const ahead = stops.filter((s) => s.stop_type === 'waypoint');
  const destination = stops.find((s) => s.stop_type === 'destination')!;
  const options = {
    avoidTolls: loaded.trip.constraints.avoidTolls ?? false,
    avoidHighways: loaded.trip.constraints.avoidHighways ?? false,
  };
  const r = await getMapsProvider().computeRoute(
    {
      origin: { location: from },
      intermediates: ahead.map((s) => ({ placeId: s.place_id! })),
      destination: { placeId: destination.place_id! },
      ...options,
    },
    { timeoutMs: ROUTE_TIMEOUT_MS },
  );
  const legs = r.legs.map((l) => ({
    distanceMeters: l.distanceMeters,
    durationSeconds: l.durationSeconds,
  }));
  const minutes = ahead.map((s) => s.duration_minutes ?? 0);
  const plan: RouteData = {
    version: 1,
    source: 'manual',
    points: stops.map((s, i) => ({
      kind: s.stop_type === 'waypoint' ? 'stop' : s.stop_type,
      label: s.label,
      displayName: s.display_name,
      placeId: s.place_id,
      location: i === 0 ? from : r.legs[i - 1]!.endLocation,
      category: null,
      durationMinutes: s.stop_type === 'waypoint' ? (s.duration_minutes ?? 0) : null,
      durationSource: null,
    })),
    legs,
    encodedPolyline: r.encodedPolyline,
    trafficAware: r.trafficAware,
    options,
    totals: computeTotals({ legs, stopMinutes: minutes, departureTime: at }),
    computedAt: at.toISOString(),
  };
  const route: StoredRoute = {
    encodedPolyline: r.encodedPolyline,
    distanceMeters: r.distanceMeters,
    durationSeconds: r.durationSeconds,
    trafficAware: r.trafficAware,
    computedAt: at.toISOString(),
    lengthM: 0,
  };
  const line = decode(route);
  route.lengthM = line.length > 1 ? Math.round(lineLengthMeters(line)) : r.distanceMeters;
  return { plan, route };
}
