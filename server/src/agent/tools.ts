import { estimateStopDuration, type StopCategory } from '../domain/stopDurations.js';
import {
  decodePolyline,
  haversineMeters,
  routePosition,
  type RoutePosition,
} from '../domain/geo.js';
import { ProviderError } from '../integrations/maps/providerErrors.js';
import type { LatLng, MapsProvider, Waypoint } from '../integrations/maps/types.js';
import type { PlanningBudget } from './budget.js';
import { escapeText } from './prompts/tripPlanner.v6.js';
import { matchStrength, withoutTwins } from './placeMatch.js';
import type { ToolArgs } from './schemas.js';
import type { z } from 'zod';

/** A place a tool returned. Held in the workflow only (operational, DEC-44). */
export interface PlaceEntry {
  ref: string;
  placeId: string;
  name: string;
  address: string;
  location: LatLng;
  types: string[];
  openNow?: boolean;
  /** How the place was found; a geocode keeps the user's words (for the manual fallback). */
  via?: 'geocode' | 'search' | 'saved';
  query?: string;
  /** For places found along a route: which search, and where they sit on that route. */
  along?: { routeRef: string; category: string; alongM: number; offM: number };
  /** The user picked this place themselves (a clarification answer): never swapped. */
  chosenByUser?: boolean;
}

export interface RouteEntry {
  ref: string;
  encodedPolyline: string;
  distanceMeters: number;
  durationSeconds: number;
  trafficAware: boolean;
  /** The first estimate: origin straight to the destination, no stops (CP8-UAT-03). */
  direct?: { origin: string; destination: string; avoidTolls: boolean; avoidHighways: boolean };
}

export interface StepRecord {
  n: number;
  tool: string;
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
  summary: string;
  ms?: number;
  error?: string;
  reused?: boolean;
}

/** Everything the agent has learned so far; saved on the workflow after each step. */
export interface AgentState {
  places: PlaceEntry[];
  routes: RouteEntry[];
  /** Successful tool results by call key: reused on retry, never repeated (FR-24). */
  cache: Record<string, unknown>;
  steps: StepRecord[];
  turns: number;
  aiMs: number;
  /** Places offered in the last question to the user, and those the user has answered about. */
  offeredRefs?: string[];
  answeredRefs?: string[];
  /** CP8-UAT-04: places Google found no driving route to (never used again)… */
  unroutable?: string[];
  /** …route requests that failed (never sent again)… */
  failedRoutes?: string[];
  /** …and places that are already part of a route that worked. */
  routedRefs?: string[];
  /** CP8-UAT-01: the request was only a place name (its destination). */
  placeOnly?: boolean;
}

export const emptyState = (): AgentState => ({
  places: [],
  routes: [],
  cache: {},
  steps: [],
  turns: 0,
  aiMs: 0,
});

export interface ToolContext {
  maps: MapsProvider;
  budget: PlanningBudget;
  /** The user's GPS position. Used for Google calls; never shown to the model. */
  currentLocation: LatLng | null;
  state: AgentState;
  /** Test/development fault fixture (AR-10). */
  shouldFail?: (tool: string) => boolean;
}

/** A tool problem the model can react to (bad ref, nothing found…). */
export class ToolUsageError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const SEARCH_TEXT: Record<string, string> = {
  coffee: 'coffee shop',
  gas_station: 'gas station',
  ev_charging: 'EV charging station',
  pharmacy: 'pharmacy',
  grocery: 'grocery store',
  fast_food: 'fast food',
  restaurant: 'restaurant',
  atm: 'ATM',
};

/** Provider text is data: trimmed, length-capped and unable to fake our tags (FR-32). */
const clean = (s: string, max = 120) => escapeText(s.replace(/\s+/g, ' ').trim()).slice(0, max);

export function registerPlace(state: AgentState, p: Omit<PlaceEntry, 'ref'>): PlaceEntry {
  const existing = state.places.find((x) => x.placeId === p.placeId);
  if (existing) return existing;
  const entry = { ref: `place:${state.places.length + 1}`, ...p };
  state.places.push(entry);
  return entry;
}

export function findPlace(state: AgentState, ref: string): PlaceEntry {
  const p = state.places.find((x) => x.ref === ref);
  if (!p) throw new ToolUsageError('unknown_ref', `${ref} was not returned by any tool.`);
  return p;
}

function originWaypoint(ctx: ToolContext, ref: string): Waypoint {
  if (ref === 'CURRENT_LOCATION') {
    if (!ctx.currentLocation) {
      throw new ToolUsageError('no_current_location', 'The current location is not available.');
    }
    return { location: ctx.currentLocation };
  }
  return { placeId: findPlace(ctx.state, ref).placeId };
}

function anchorPoint(ctx: ToolContext, ref: string | null): LatLng | undefined {
  if (!ref) return undefined;
  if (ref === 'CURRENT_LOCATION') return ctx.currentLocation ?? undefined;
  return findPlace(ctx.state, ref).location;
}

const km = (m: number) => Math.round(m / 100) / 10;

/** Results requested from Google for a search along a route (billed per request). */
const ALONG_ROUTE_POOL = 20;
const FAR_FROM_ROUTE_M = 1500;

function safeDecode(encoded: string): LatLng[] {
  try {
    return decodePolyline(encoded);
  } catch {
    return [];
  }
}

/**
 * Distance from the reference point, as the model sees it. Measured from the
 * user's own position it is only a coarse band: exact distances to several
 * known addresses would let anyone reading the AI request work out where the
 * user is (DEC-32 location minimisation).
 */
function distanceForModel(from: LatLng, to: LatLng, fromUser: boolean): number | string {
  const m = haversineMeters(from, to);
  if (!fromUser) return km(m);
  if (m < 1000) return 'under 1 km';
  if (m < 3000) return '1-3 km';
  if (m < 10_000) return '3-10 km';
  if (m < 30_000) return '10-30 km';
  return 'over 30 km';
}

function candidatesForModel(places: PlaceEntry[], from: LatLng | undefined, fromUser: boolean) {
  return places.map((p) => ({
    ref: p.ref,
    name: clean(p.name),
    address: clean(p.address),
    types: p.types.slice(0, 3),
    ...(from ? { km_from_reference: distanceForModel(from, p.location, fromUser) } : {}),
    ...(p.openNow !== undefined ? { open_now: p.openNow } : {}),
  }));
}

type Args<N extends keyof typeof ToolArgs> = z.infer<(typeof ToolArgs)[N]>;

/** Runs one validated, non-final tool. Returns what the model will see plus a UI summary. */
export async function runTool(
  name: Exclude<keyof typeof ToolArgs, 'save_trip'>,
  args: unknown,
  ctx: ToolContext,
): Promise<{ result: unknown; summary: string }> {
  if (ctx.shouldFail?.(name))
    throw new ProviderError('google_maps', 'unavailable', 'FAULT_INJECTED');
  switch (name) {
    case 'geocode_place': {
      const a = args as Args<'geocode_place'>;
      const near = anchorPoint(ctx, a.near);
      const found = await ctx.maps.searchText(
        { query: a.query, ...(near ? { bias: near } : {}), maxResults: 5 },
        { timeoutMs: ctx.budget.providerTimeoutMs() },
      );
      // The same place twice (a mall and its own bus stop) is shown once.
      const places = withoutTwins(found).map((p) =>
        registerPlace(ctx.state, { ...p, via: 'geocode', query: a.query }),
      );
      // Whether each name matches the words searched for is decided here, not by the model.
      const matches = places.map((p) => matchStrength(a.query, p) === 'strong');
      return {
        result: places.length
          ? {
              candidates: candidatesForModel(places, near, a.near === 'CURRENT_LOCATION').map(
                (c, i) => ({ ...c, name_matches_query: matches[i] }),
              ),
              ...(matches.some(Boolean)
                ? {}
                : {
                    note: 'No candidate name matches these words. Never use one of them instead: ask the user (no exact match).',
                  }),
            }
          : { candidates: [], note: 'No place found. Do not invent one.' },
        summary: `Searched for “${clean(a.query, 60)}”: ${places.length} result(s)`,
      };
    }
    case 'search_nearby_places': {
      const a = args as Args<'search_nearby_places'>;
      const route = a.along_route
        ? ctx.state.routes.find((r) => r.ref === a.along_route)
        : undefined;
      if (a.along_route && !route) {
        throw new ToolUsageError(
          'unknown_ref',
          `${a.along_route} was not returned by compute_route.`,
        );
      }
      const near = anchorPoint(ctx, a.near);
      const found = await ctx.maps.searchText(
        {
          query: a.category === 'other' ? a.keyword! : SEARCH_TEXT[a.category]!,
          ...(route ? { alongPolyline: route.encodedPolyline } : near ? { bias: near } : {}),
          // Along a route, ask for more (same price per request) and keep the closest.
          maxResults: route ? ALONG_ROUTE_POOL : a.max_results,
          includeOpenNow: true,
        },
        { timeoutMs: ctx.budget.providerTimeoutMs() },
      );
      // Google ranks along-route results by relevance, not detour: keep the places
      // closest to the route line, so "the first candidate" is a short detour.
      const path = route ? safeDecode(route.encodedPolyline) : [];
      const ranked = found
        .map((p) => ({ p, pos: path.length > 1 ? routePosition(p.location, path) : null }))
        .sort((x, y) => (x.pos?.offRouteMeters ?? 0) - (y.pos?.offRouteMeters ?? 0))
        .slice(0, a.max_results);
      // Only the places shown to the model get a reference.
      const places = ranked.map(({ p, pos }) =>
        registerPlace(ctx.state, {
          ...p,
          via: 'search',
          ...(pos && route
            ? {
                along: {
                  routeRef: route.ref,
                  // Two free-text searches are different searches (stop-order repair).
                  category: a.category === 'other' ? `other:${a.keyword}` : a.category,
                  alongM: pos.alongRouteMeters,
                  offM: pos.offRouteMeters,
                },
              }
            : {}),
        }),
      );
      const positions = new Map<string, RoutePosition | null>(
        ranked.map(({ pos }, i) => [places[i]!.ref, pos]),
      );
      const allFar =
        path.length > 1 &&
        ranked.length > 0 &&
        ranked.every(({ pos }) => pos!.offRouteMeters > FAR_FROM_ROUTE_M);
      return {
        result: {
          candidates: candidatesForModel(
            places,
            near ?? ctx.currentLocation ?? undefined,
            near === undefined || a.near === 'CURRENT_LOCATION',
          ).map((c) => {
            const pos = positions.get(c.ref);
            return pos
              ? {
                  ...c,
                  km_off_route: km(pos.offRouteMeters),
                }
              : c;
          }),
          ...(places.length === 0 ? { note: 'Nothing found. Do not invent a place.' } : {}),
          ...(allFar
            ? {
                note: 'All of these are more than 1.5 km from the route. Still take the first one, and add an assumption that it is a detour.',
              }
            : {}),
        },
        summary: `Looked for ${a.category === 'other' ? `“${clean(a.keyword!, 40)}”` : a.category.replace('_', ' ')} ${route ? 'along the route' : 'nearby'}: ${places.length} found`,
      };
    }
    case 'compute_route': {
      const a = args as Args<'compute_route'>;
      const route = await ctx.maps.computeRoute(
        {
          origin: originWaypoint(ctx, a.origin),
          intermediates: a.stops.map((r) => ({ placeId: findPlace(ctx.state, r).placeId })),
          destination: { placeId: findPlace(ctx.state, a.destination).placeId },
          avoidTolls: a.avoid_tolls ?? false,
          avoidHighways: a.avoid_highways ?? false,
        },
        { timeoutMs: ctx.budget.providerTimeoutMs() },
      );
      const entry: RouteEntry = {
        ref: `route:${ctx.state.routes.length + 1}`,
        encodedPolyline: route.encodedPolyline,
        distanceMeters: route.distanceMeters,
        durationSeconds: route.durationSeconds,
        trafficAware: route.trafficAware,
        ...(a.stops.length === 0
          ? {
              direct: {
                origin: a.origin,
                destination: a.destination,
                avoidTolls: a.avoid_tolls ?? false,
                avoidHighways: a.avoid_highways ?? false,
              },
            }
          : {}),
      };
      ctx.state.routes.push(entry);
      const routed = [a.origin, ...a.stops, a.destination].filter((r) => r !== 'CURRENT_LOCATION');
      ctx.state.routedRefs = [...new Set([...(ctx.state.routedRefs ?? []), ...routed])];
      return {
        result: {
          ref: entry.ref,
          distance_km: km(route.distanceMeters),
          driving_minutes: Math.round(route.durationSeconds / 60),
          traffic_aware: route.trafficAware,
        },
        summary:
          a.stops.length === 0
            ? `Direct route (first estimate, before stops): ${km(route.distanceMeters)} km, ${Math.round(route.durationSeconds / 60)} min driving`
            : `Route with ${a.stops.length} stop(s): ${km(route.distanceMeters)} km, ${Math.round(route.durationSeconds / 60)} min driving`,
      };
    }
    case 'estimate_stop_duration': {
      const a = args as Args<'estimate_stop_duration'>;
      const d = estimateStopDuration(a.category as StopCategory, a.user_minutes ?? undefined);
      return {
        result: d,
        summary: `Stop time for ${a.category.replace('_', ' ')}: ${d.minutes} min`,
      };
    }
  }
}
