import { resolveTime, type TimeSpec } from '../domain/deadline.js';
import { checkFeasibility, type Feasibility } from '../domain/feasibility.js';
import type { StopCategory } from '../domain/stopDurations.js';
import { computeTotals } from '../domain/tripTotals.js';
import type { LatLng, MapsProvider, RouteResult } from '../integrations/maps/types.js';
import type { PlanPoint, TripPlan } from '../modules/planning/planTypes.js';
import type { SaveTripArgs } from './schemas.js';
import { resolvePreferences, type UnusedPreference } from './preferenceResolver.js';
import { repairStopOrder } from './stopOrder.js';
import { withRouteOptions } from '../modules/planning/manualPlanning.js';
import { findPlace, ToolUsageError, type AgentState } from './tools.js';

export const CATEGORY_NAMES: Record<StopCategory, string> = {
  coffee: 'Coffee stop',
  gas_station: 'Gas stop',
  ev_charging: 'EV charging stop',
  pharmacy: 'Pharmacy stop',
  grocery: 'Grocery stop',
  fast_food: 'Fast food stop',
  restaurant: 'Restaurant stop',
  atm: 'ATM stop',
  other: 'Stop',
};

/** A preference that shaped the plan, and where it came from (FR-28). */
export interface AppliedPreference {
  key: 'avoid_tolls' | 'avoid_highways' | 'preferred_stop_duration_minutes' | 'preferred_fuel_type';
  value: boolean | number | string;
  source: 'request' | 'saved';
  /** A saved value that this request replaced, for this trip only (FR-27). */
  overrides?: boolean | number | string;
}

/** Agent-specific details carried with a plan from the AI planner. */
export interface AgentPlanDetails {
  assumptions: string[];
  feasibility: Feasibility;
  deadline: TimeSpec | null;
  departure: TimeSpec | null;
  appliedPreferences: AppliedPreference[];
  /** Saved preferences that did not shape this trip, and why (R05). */
  unusedPreferences?: UnusedPreference[];
  /** Notes such as a label replaced because it was not the user's own words. */
  notes: string[];
  /** The validated proposal, kept so the user's adjustments (skip, reorder, later deadline)
   * can be recomputed deterministically, without another model call. */
  proposal: SaveTripArgs;
}

export type AgentTripPlan = TripPlan & { agent: AgentPlanDetails };

export type FinaliseResult =
  { kind: 'plan'; plan: AgentTripPlan } | { kind: 'clarification'; message: string };

/** Lower-case words only, for comparing labels with what the user typed. */
const normalise = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/**
 * History keeps only the user's own words (DEC-44). If the model's label is
 * not found in what the user wrote, a neutral label is used instead.
 */
export function userLabel(label: string, userText: string, fallback: string): string {
  const l = normalise(label);
  return l.length > 0 && normalise(userText).includes(l) ? label.trim().slice(0, 80) : fallback;
}

export interface FinaliseInput {
  proposal: SaveTripArgs;
  state: AgentState;
  userText: string;
  currentLocation: LatLng | null;
  timeZone: string;
  now: Date;
  maps: MapsProvider;
  routeTimeoutMs: number;
  /** Saved preferences already resolved for this user (CP6); empty for guests. */
  savedPreferences?: AppliedPreference[];
}

/**
 * Turns the model's proposal into a plan the backend can stand behind:
 * every place must be a ref returned by a tool; the route is recomputed in the
 * user's order; stop times, totals, ETA and deadline feasibility are computed
 * here (FR-20, FR-21, FR-22). Throws ToolUsageError for proposals the model can
 * fix (unknown refs) so it gets one more chance within the budget.
 */
export async function finalisePlan(input: FinaliseInput): Promise<FinaliseResult> {
  const { state, userText } = input;
  const notes: string[] = [];
  // Unknown refs are reported to the model first; only then is the stop choice checked.
  for (const s of input.proposal.stops) findPlace(state, s.ref);
  const repaired = repairStopOrder(input.proposal, state.places);
  const proposal = { ...input.proposal, stops: repaired.stops };
  for (const c of repaired.changed) {
    notes.push(
      `Stop ${c.index + 1}: chose ${c.to} instead of ${c.from}, so the trip does not double back.`,
    );
  }

  if (proposal.origin.ref === 'CURRENT_LOCATION' && !input.currentLocation) {
    return {
      kind: 'clarification',
      message: 'Where are you starting from? Your current location is not available.',
    };
  }
  const originPlace =
    proposal.origin.ref === 'CURRENT_LOCATION' ? null : findPlace(state, proposal.origin.ref);
  const destination = findPlace(state, proposal.destination.ref);
  const stops = proposal.stops.map((s) => ({ ...s, place: findPlace(state, s.ref) }));

  // Times are resolved by the backend in the user's time zone (DEC-25).
  let departureAt = input.now;
  if (proposal.departure) {
    // A departure is a moment, never a trip length.
    const spec = toSpec(proposal.departure);
    const r =
      spec.kind === 'duration'
        ? ({ ok: false, reason: 'invalid_time' } as const)
        : resolveTime(spec, input.now, input.timeZone);
    if (!r.ok) {
      return {
        kind: 'clarification',
        message:
          r.reason === 'in_the_past'
            ? 'The departure time you gave has already passed today. When do you want to leave?'
            : 'I could not understand the departure time. When do you want to leave?',
      };
    }
    departureAt = r.at;
  }
  let deadlineAt: Date | null = null;
  if (proposal.deadline) {
    const r = resolveTime(toSpec(proposal.deadline), input.now, input.timeZone, departureAt);
    if (!r.ok) {
      return {
        kind: 'clarification',
        message:
          r.reason === 'in_the_past'
            ? 'That arrival time has already passed today. Did you mean tomorrow, or a different time?'
            : 'I could not understand the arrival time. When do you need to arrive?',
      };
    }
    deadlineAt = r.at;
  }

  const prefs = resolvePreferences(proposal, input.savedPreferences ?? []);
  notes.push(...prefs.notes);

  const route: RouteResult = await input.maps.computeRoute(
    {
      origin: originPlace ? { placeId: originPlace.placeId } : { location: input.currentLocation! },
      intermediates: stops.map((s) => ({ placeId: s.place.placeId })),
      destination: { placeId: destination.placeId },
      avoidTolls: prefs.avoidTolls,
      avoidHighways: prefs.avoidHighways,
      alternatives: stops.length === 0,
    },
    { timeoutMs: input.routeTimeoutMs },
  );
  if (route.legs.length !== stops.length + 1) {
    throw new Error('Route legs do not match the stops');
  }

  const originLabel = originPlace
    ? userLabel(proposal.origin.label, userText, 'Start')
    : 'Current location';
  const destinationLabel = userLabel(proposal.destination.label, userText, 'Destination');
  if (destinationLabel === 'Destination')
    notes.push('The destination label was replaced with a neutral one.');

  const durations = prefs.durations;
  const points: PlanPoint[] = [
    {
      kind: 'origin',
      label: originLabel,
      displayName: originPlace?.name ?? null,
      placeId: originPlace?.placeId ?? null,
      location: originPlace ? route.legs[0]!.startLocation : input.currentLocation!,
      category: null,
      durationMinutes: null,
      durationSource: null,
    },
    ...stops.map((s, i): PlanPoint => ({
      kind: 'stop',
      label: userLabel(s.label, userText, CATEGORY_NAMES[s.category]),
      displayName: s.place.name,
      placeId: s.place.placeId,
      location: route.legs[i]!.endLocation,
      category: s.category,
      durationMinutes: durations[i]!.minutes,
      durationSource: durations[i]!.source,
    })),
    {
      kind: 'destination',
      label: destinationLabel,
      displayName: destination.name,
      placeId: destination.placeId,
      location: route.legs[route.legs.length - 1]!.endLocation,
      category: null,
      durationMinutes: null,
      durationSource: null,
    },
  ];

  const legs = route.legs.map((l) => ({
    distanceMeters: l.distanceMeters,
    durationSeconds: l.durationSeconds,
  }));
  const totals = computeTotals({
    legs,
    stopMinutes: durations.map((d) => d.minutes),
    departureTime: departureAt,
  });
  // CP8-UAT-03: Google's times are used as they are; when the stops add much more
  // driving than the direct route, the plan says so plainly (and why, when known).
  const direct = state.routes.find(
    (r) =>
      r.direct?.origin === proposal.origin.ref && r.direct.destination === proposal.destination.ref,
  );
  if (direct && stops.length > 0) {
    const added = totals.drivingSeconds - direct.durationSeconds;
    if (added >= 10 * 60 && added >= direct.durationSeconds * 0.5) {
      const options =
        direct.direct!.avoidHighways !== prefs.avoidHighways ||
        direct.direct!.avoidTolls !== prefs.avoidTolls
          ? ' Part of the difference comes from your route options (tolls or highways), which apply to the final route.'
          : '';
      notes.push(
        `The stops add about ${Math.round(added / 60)} min of driving compared with going straight there ` +
          `(${Math.round(direct.durationSeconds / 60)} min). Google's estimate for this order of stops is used as it is: ` +
          `a stop that is close to the route line can still need a longer drive, for example when it is ` +
          `behind an earlier stop or on the other side of a main road.${options}`,
      );
    }
  }
  const feasibility = checkFeasibility({
    eta: new Date(totals.eta),
    deadline: deadlineAt,
    stops: points
      .filter((p) => p.kind === 'stop')
      .map((p) => ({ label: p.label, minutes: p.durationMinutes!, source: p.durationSource! })),
  });

  return {
    kind: 'plan',
    plan: {
      version: 1,
      source: 'agent',
      points,
      legs,
      encodedPolyline: route.encodedPolyline,
      trafficAware: route.trafficAware,
      options: { avoidTolls: prefs.avoidTolls, avoidHighways: prefs.avoidHighways },
      totals,
      computedAt: input.now.toISOString(),
      ...withRouteOptions(route),
      agent: {
        assumptions: proposal.assumptions,
        feasibility,
        deadline: proposal.deadline ? toSpec(proposal.deadline) : null,
        departure: proposal.departure ? toSpec(proposal.departure) : null,
        appliedPreferences: prefs.applied,
        unusedPreferences: prefs.unused,
        notes,
        proposal,
      },
    },
  };
}

export function toSpec(t: NonNullable<SaveTripArgs['deadline']>): TimeSpec {
  return t.kind === 'clock'
    ? { kind: 'clock', time: t.time!, day: t.day! }
    : { kind: t.kind, minutes: t.minutes! };
}

export { ToolUsageError };
