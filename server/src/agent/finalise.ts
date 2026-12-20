import { resolveTime, type TimeSpec } from '../domain/deadline.js';
import { checkFeasibility, type Feasibility } from '../domain/feasibility.js';
import { estimateStopDuration, type StopCategory } from '../domain/stopDurations.js';
import { computeTotals } from '../domain/tripTotals.js';
import type { LatLng, MapsProvider, RouteResult } from '../integrations/maps/types.js';
import type { PlanPoint, TripPlan } from '../modules/planning/planTypes.js';
import type { SaveTripArgs } from './schemas.js';
import { repairStopOrder } from './stopOrder.js';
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

/** Resolves the route preferences: this request first, then saved preferences (FR-27). */
function resolveRoutePrefs(proposal: SaveTripArgs, saved: AppliedPreference[]) {
  const applied: AppliedPreference[] = [];
  const pick = (key: 'avoid_tolls' | 'avoid_highways', requested: boolean | null): boolean => {
    const stored = saved.find((p) => p.key === key);
    if (requested !== null) {
      applied.push({
        key,
        value: requested,
        source: 'request',
        ...(stored && stored.value !== requested ? { overrides: stored.value } : {}),
      });
      return requested;
    }
    if (stored) {
      applied.push(stored);
      return stored.value as boolean;
    }
    return false;
  };
  return {
    avoidTolls: pick('avoid_tolls', proposal.avoid_tolls),
    avoidHighways: pick('avoid_highways', proposal.avoid_highways),
    applied,
  };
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

  const prefs = resolveRoutePrefs(proposal, input.savedPreferences ?? []);

  const route: RouteResult = await input.maps.computeRoute(
    {
      origin: originPlace ? { placeId: originPlace.placeId } : { location: input.currentLocation! },
      intermediates: stops.map((s) => ({ placeId: s.place.placeId })),
      destination: { placeId: destination.placeId },
      avoidTolls: prefs.avoidTolls,
      avoidHighways: prefs.avoidHighways,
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

  const durations = stops.map((s) => estimateStopDuration(s.category, s.user_minutes ?? undefined));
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
      agent: {
        assumptions: proposal.assumptions,
        feasibility,
        deadline: proposal.deadline ? toSpec(proposal.deadline) : null,
        departure: proposal.departure ? toSpec(proposal.departure) : null,
        appliedPreferences: prefs.applied,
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
