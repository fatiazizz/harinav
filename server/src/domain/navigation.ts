import type { TimeSpec } from './deadline.js';
import { haversineMeters, routePosition, type Point } from './geo.js';

/**
 * Live navigation rules (DEC-30, FR-12, FR-16). Pure functions: the service
 * feeds them stored state and one location update; they decide what changes.
 * No AI is involved in navigation.
 */
export const NAV = {
  /** The browser sends one update about every 15 s. */
  UPDATE_INTERVAL_MS: 15_000,
  /** Updates closer together than this are ignored (protects the server and the caps). */
  MIN_UPDATE_GAP_MS: 5_000,
  /** An update less precise than this is not used (not stored, not counted). */
  MAX_ACCURACY_M: 100,
  OFF_ROUTE_M: 75,
  OFF_ROUTE_UPDATES: 3,
  REROUTE_MIN_INTERVAL_MS: 60_000,
  /** Within this distance of the next stop, the user has arrived there. */
  ARRIVE_M: 75,
  /** Further than this from a stop they had reached, the user has left it. */
  LEAVE_M: 150,
  /** Distance measurement (DEC-44): gaps longer or faster than this are not measured across. */
  MEASURE_MAX_GAP_MS: 120_000,
  MEASURE_MAX_SPEED_MPS: 70,
  SAMPLES_KEPT: 3,
  /** Less spare time than this before a deadline is shown as "at risk". */
  AT_RISK_MINUTES: 5,
} as const;

export type StopStatus = 'pending' | 'arrived' | 'completed' | 'skipped';

export interface NavStop {
  seq: number;
  kind: 'stop' | 'destination';
  location: Point;
  minutes: number;
  status: StopStatus;
  arrivedAt: Date | null;
}

export interface Sample {
  point: Point;
  accuracyM: number;
  at: Date;
}

export interface NavCounters {
  offRouteCount: number;
  lastRerouteAt: Date | null;
}

export type UpdateAssessment =
  | { valid: false; reason: 'inaccurate' }
  | {
      valid: true;
      offRouteMeters: number;
      alongMeters: number;
      offRouteCount: number;
      /** due: reroute now; waiting: off route, but the last reroute was under a minute ago. */
      reroute: 'due' | 'waiting' | 'no';
      stopChange: { seq: number; status: 'arrived' | 'completed' } | null;
    };

/** The stop the user is heading to, or is at: the first one not completed or skipped. */
export function currentTarget(stops: NavStop[]): NavStop | null {
  return stops.find((s) => s.status === 'pending' || s.status === 'arrived') ?? null;
}

export function assessUpdate(input: {
  route: Point[];
  stops: NavStop[];
  counters: NavCounters;
  sample: Sample;
}): UpdateAssessment {
  const { route, stops, counters, sample } = input;
  if (!(sample.accuracyM <= NAV.MAX_ACCURACY_M)) return { valid: false, reason: 'inaccurate' };

  const position = routePosition(sample.point, route);
  const target = currentTarget(stops);
  const toTarget = target ? haversineMeters(sample.point, target.location) : Infinity;

  let stopChange: { seq: number; status: 'arrived' | 'completed' } | null = null;
  if (target?.status === 'pending' && toTarget <= NAV.ARRIVE_M) {
    stopChange = { seq: target.seq, status: 'arrived' };
  } else if (target?.status === 'arrived' && target.kind === 'stop' && toTarget > NAV.LEAVE_M) {
    stopChange = { seq: target.seq, status: 'completed' };
  }

  // At (or arriving at) a planned place, the user is where they meant to be, even if a
  // car park is more than 75 m from the road: that never counts as off route.
  const atPlace =
    stopChange?.status === 'arrived' || (target?.status === 'arrived' && stopChange === null);
  const off = !atPlace && position.offRouteMeters > NAV.OFF_ROUTE_M;
  const offRouteCount = off ? counters.offRouteCount + 1 : 0;

  let reroute: 'due' | 'waiting' | 'no' = 'no';
  if (offRouteCount >= NAV.OFF_ROUTE_UPDATES) {
    const since = counters.lastRerouteAt
      ? sample.at.getTime() - counters.lastRerouteAt.getTime()
      : Infinity;
    reroute = since >= NAV.REROUTE_MIN_INTERVAL_MS ? 'due' : 'waiting';
  }

  return {
    valid: true,
    offRouteMeters: position.offRouteMeters,
    alongMeters: position.alongRouteMeters,
    offRouteCount,
    reroute,
    stopChange,
  };
}

/** Length of a route line in metres. */
export function lineLengthMeters(route: Point[]): number {
  let total = 0;
  for (let i = 1; i < route.length; i++) total += haversineMeters(route[i - 1]!, route[i]!);
  return total;
}

/**
 * Deterministic ETA (FR-12, FR-20): the route's driving time scaled by the share of
 * the route still ahead, plus the stop time still to come (for a stop the user is
 * at, what is left of its planned time). Labelled as an estimate in the app.
 */
export function navigationEta(input: {
  routeDurationS: number;
  routeLengthM: number;
  alongMeters: number;
  stops: NavStop[];
  now: Date;
}) {
  const { routeDurationS, routeLengthM, alongMeters, stops, now } = input;
  const share = routeLengthM > 0 ? Math.min(1, Math.max(0, 1 - alongMeters / routeLengthM)) : 0;
  const remainingDrivingS = Math.round(routeDurationS * share);
  let remainingStopS = 0;
  for (const s of stops) {
    if (s.kind !== 'stop') continue;
    if (s.status === 'pending') remainingStopS += s.minutes * 60;
    if (s.status === 'arrived' && s.arrivedAt) {
      const spent = (now.getTime() - s.arrivedAt.getTime()) / 1000;
      remainingStopS += Math.max(0, s.minutes * 60 - spent);
    }
  }
  remainingStopS = Math.round(remainingStopS);
  return {
    eta: new Date(now.getTime() + (remainingDrivingS + remainingStopS) * 1000),
    remainingDistanceM: Math.round(routeLengthM * share),
    remainingDrivingS,
    remainingStopS,
  };
}

/**
 * The deadline while navigating (DEC-45): a clock deadline keeps the instant the plan
 * resolved; a relative window and a trip-length limit are counted from the actual
 * departure (the moment navigation started) and then stay fixed.
 */
export function navigationDeadline(
  spec: TimeSpec | null,
  plannedDeadline: string | null,
  startedAt: Date,
): { kind: TimeSpec['kind']; at: Date } | null {
  if (!spec) return null;
  if (spec.kind === 'clock') {
    return plannedDeadline ? { kind: 'clock', at: new Date(plannedDeadline) } : null;
  }
  return { kind: spec.kind, at: new Date(startedAt.getTime() + spec.minutes * 60_000) };
}

export function deadlineStatus(eta: Date, deadline: Date) {
  const spare = (deadline.getTime() - eta.getTime()) / 60_000;
  if (spare < 0) return { status: 'late' as const, minutes: Math.ceil(-spare) };
  return {
    status: spare < NAV.AT_RISK_MINUTES ? ('at_risk' as const) : ('on_time' as const),
    minutes: Math.floor(spare),
  };
}

/** Distance between two updates for the trip's own measurement, or a gap (DEC-44). */
export function measureStep(
  previous: { point: Point; at: Date } | null,
  next: { point: Point; at: Date },
): { addM: number; gap: boolean } {
  if (!previous) return { addM: 0, gap: false };
  const dt = next.at.getTime() - previous.at.getTime();
  const d = haversineMeters(previous.point, next.point);
  if (dt <= 0 || dt > NAV.MEASURE_MAX_GAP_MS || d / (dt / 1000) > NAV.MEASURE_MAX_SPEED_MPS) {
    return { addM: 0, gap: true };
  }
  return { addM: d, gap: false };
}
