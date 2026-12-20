import { estimateStopDuration, type StopCategory } from '../domain/stopDurations.js';
import { haversineMeters } from '../domain/geo.js';
import { ProviderError } from '../integrations/maps/providerErrors.js';
import type { LatLng, MapsProvider, Waypoint } from '../integrations/maps/types.js';
import type { PlanningBudget } from './budget.js';
import { escapeText } from './prompts/tripPlanner.v1.js';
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
}

export interface RouteEntry {
  ref: string;
  encodedPolyline: string;
  distanceMeters: number;
  durationSeconds: number;
  trafficAware: boolean;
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

function registerPlace(state: AgentState, p: Omit<PlaceEntry, 'ref'>): PlaceEntry {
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

function candidatesForModel(places: PlaceEntry[], from: LatLng | undefined) {
  return places.map((p) => ({
    ref: p.ref,
    name: clean(p.name),
    address: clean(p.address),
    types: p.types.slice(0, 3),
    ...(from ? { km_from_reference: km(haversineMeters(from, p.location)) } : {}),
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
      const places = found.map((p) => registerPlace(ctx.state, p));
      return {
        result: places.length
          ? { candidates: candidatesForModel(places, near) }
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
          query: SEARCH_TEXT[a.category]!,
          ...(route ? { alongPolyline: route.encodedPolyline } : near ? { bias: near } : {}),
          maxResults: a.max_results,
          includeOpenNow: true,
        },
        { timeoutMs: ctx.budget.providerTimeoutMs() },
      );
      const places = found.map((p) => registerPlace(ctx.state, p));
      return {
        result: {
          candidates: candidatesForModel(places, near ?? ctx.currentLocation ?? undefined),
          ...(places.length === 0 ? { note: 'Nothing found. Do not invent a place.' } : {}),
        },
        summary: `Looked for ${a.category.replace('_', ' ')} ${route ? 'along the route' : 'nearby'}: ${places.length} found`,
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
      };
      ctx.state.routes.push(entry);
      return {
        result: {
          ref: entry.ref,
          distance_km: km(route.distanceMeters),
          driving_minutes: Math.round(route.durationSeconds / 60),
          traffic_aware: route.trafficAware,
        },
        summary: `Route: ${km(route.distanceMeters)} km, ${Math.round(route.durationSeconds / 60)} min driving`,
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
