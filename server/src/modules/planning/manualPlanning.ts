import { z } from 'zod';
import { estimateStopDuration, STOP_CATEGORIES } from '../../domain/stopDurations.js';
import { computeTotals } from '../../domain/tripTotals.js';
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
  return {
    version: 1,
    source: 'manual',
    points,
    legs,
    encodedPolyline: route.encodedPolyline,
    trafficAware: route.trafficAware,
    options: { avoidTolls: req.avoidTolls, avoidHighways: req.avoidHighways },
    totals: computeTotals({ legs, stopMinutes: stops.map((s) => s.minutes), departureTime: now }),
    computedAt: now.toISOString(),
  };
}
