import { z } from 'zod';
import { estimateStopDuration, STOP_CATEGORIES } from '../../domain/stopDurations.js';
import { computeTotals } from '../../domain/tripTotals.js';
import { resolveTime } from '../../domain/deadline.js';
import { checkFeasibility, type Feasibility } from '../../domain/feasibility.js';
import { AppError } from '../../lib/errors.js';
import { routeOptions } from '../../domain/routeOptions.js';
import type { RouteResult } from '../../integrations/maps/types.js';
import { ProviderError, toAppError } from '../../integrations/maps/providerErrors.js';
import type { MapsProvider, Waypoint } from '../../integrations/maps/types.js';
import type { PlanPoint, TripPlan } from './planTypes.js';

export const MAX_STOPS = 5;
const ROUTE_TIMEOUT_MS = 8000;

// ---------------------------------------------------------------- validation
/** Google place IDs are URL-safe base64-like strings. */
export const PlaceIdSchema = z.string().regex(/^[A-Za-z0-9_-]{10,300}$/, 'Not a valid place ID');

/** Short, single-line text with no control characters. */
export const LabelSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\p{Cc}]*$/u, 'Must not contain control characters');

export const LatSchema = z.number().min(-90).max(90);
export const LngSchema = z.number().min(-180).max(180);

const PlaceRef = z.strictObject({
  placeId: PlaceIdSchema,
  /** What the user typed: kept as the history label. */
  label: LabelSchema,
  /** Google's suggestion text, shown while planning; operational only. */
  displayName: LabelSchema.optional(),
  /** Where the label came from (CP8-UAT-09); typed search text when not given. */
  labelSource: z.enum(['typed', 'alias', 'words']).optional(),
});

export const ManualPlanRequest = z.strictObject({
  origin: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('current_location'), lat: LatSchema, lng: LngSchema }),
    PlaceRef.extend({ kind: z.literal('place') }),
  ]),
  destination: PlaceRef,
  stops: z
    .array(
      PlaceRef.extend({
        category: z.enum(STOP_CATEGORIES).default('other'),
        durationMinutes: z.number().int().min(1).max(240).optional(),
      }),
    )
    .max(MAX_STOPS, `A trip can have at most ${MAX_STOPS} stops.`)
    .default([]),
  avoidTolls: z.boolean().default(false),
  avoidHighways: z.boolean().default(false),
  /** R02: the same deadline kinds as the AI planner (DEC-45), checked the same way. */
  deadline: z
    .discriminatedUnion('kind', [
      z.strictObject({
        kind: z.literal('clock'),
        time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
        day: z.enum(['today', 'tomorrow']),
      }),
      z.strictObject({ kind: z.literal('relative'), minutes: z.number().int().min(1).max(1440) }),
      z.strictObject({ kind: z.literal('duration'), minutes: z.number().int().min(1).max(1440) }),
    ])
    .nullable()
    .default(null),
  /** The user's IANA time zone, needed to read a clock deadline. */
  timeZone: z
    .string()
    .max(64)
    .refine((tz) => {
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: tz });
        return true;
      } catch {
        return false;
      }
    }, 'Unknown time zone')
    .default('UTC'),
});
export type ManualPlanRequest = z.infer<typeof ManualPlanRequest>;

// ---------------------------------------------------------------- planning
/**
 * Builds a plan from places the user picked: one Routes call (stops in the
 * user's order), then backend arithmetic for totals and ETA. Marker positions
 * come from the route legs, so no extra place lookups are needed.
 */
export async function buildManualPlan(
  req: ManualPlanRequest,
  maps: MapsProvider,
  now: Date = new Date(),
): Promise<TripPlan> {
  const origin: Waypoint =
    req.origin.kind === 'current_location'
      ? { location: { lat: req.origin.lat, lng: req.origin.lng } }
      : { placeId: req.origin.placeId };

  let route;
  try {
    route = await maps.computeRoute(
      {
        origin,
        intermediates: req.stops.map((s) => ({ placeId: s.placeId })),
        destination: { placeId: req.destination.placeId },
        avoidTolls: req.avoidTolls,
        avoidHighways: req.avoidHighways,
        alternatives: req.stops.length === 0,
      },
      { timeoutMs: ROUTE_TIMEOUT_MS },
    );
  } catch (err) {
    if (err instanceof ProviderError) throw toAppError(err);
    throw err;
  }

  if (route.legs.length !== req.stops.length + 1) {
    throw toAppError(new ProviderError('google_maps', 'unavailable', 'LEG_COUNT_MISMATCH'));
  }

  const stops = req.stops.map((s) => ({
    ...s,
    ...estimateStopDuration(s.category, s.durationMinutes),
  }));
  const firstLeg = route.legs[0]!;
  const points: PlanPoint[] = [
    req.origin.kind === 'current_location'
      ? {
          kind: 'origin',
          label: 'Current location',
          displayName: null,
          placeId: null,
          location: { lat: req.origin.lat, lng: req.origin.lng },
          category: null,
          durationMinutes: null,
          durationSource: null,
        }
      : {
          kind: 'origin',
          label: req.origin.label,
          displayName: req.origin.displayName ?? null,
          labelSource: req.origin.labelSource ?? 'typed',
          placeId: req.origin.placeId,
          location: firstLeg.startLocation,
          category: null,
          durationMinutes: null,
          durationSource: null,
        },
    ...stops.map((s, i): PlanPoint => ({
      kind: 'stop',
      label: s.label,
      displayName: s.displayName ?? null,
      labelSource: s.labelSource ?? 'typed',
      placeId: s.placeId,
      location: route.legs[i]!.endLocation,
      category: s.category,
      durationMinutes: s.minutes,
      durationSource: s.source,
    })),
    {
      kind: 'destination',
      label: req.destination.label,
      displayName: req.destination.displayName ?? null,
      labelSource: req.destination.labelSource ?? 'typed',
      placeId: req.destination.placeId,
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
    stopMinutes: stops.map((s) => s.minutes),
    departureTime: now,
  });
  // Deadline check: the same deterministic rules as the AI planner (FR-22, DEC-45).
  let feasibility: Feasibility = { status: 'no_deadline' };
  if (req.deadline) {
    const at = resolveTime(req.deadline, now, req.timeZone, now);
    if (!at.ok) {
      throw new AppError(
        422,
        'invalid_deadline',
        at.reason === 'in_the_past'
          ? 'That arrival time has already passed today. Choose a later time or tomorrow.'
          : 'The arrival time could not be understood.',
      );
    }
    feasibility = checkFeasibility({
      eta: new Date(totals.eta),
      deadline: at.at,
      stops: stops.map((s) => ({ label: s.label, minutes: s.minutes, source: s.source })),
    });
  }
  return {
    version: 1,
    source: 'manual',
    points,
    legs,
    encodedPolyline: route.encodedPolyline,
    trafficAware: route.trafficAware,
    options: { avoidTolls: req.avoidTolls, avoidHighways: req.avoidHighways },
    totals,
    computedAt: now.toISOString(),
    deadline: req.deadline,
    feasibility,
    ...withRouteOptions(route),
  };
}

/** Alternative routes for a direct trip (E02), when Google returned any. */
export function withRouteOptions(route: RouteResult) {
  const options = routeOptions(route);
  return options ? { routeOptions: options, selectedRoute: 0 } : {};
}
