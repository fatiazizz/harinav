import type { TimeSpec } from '../../domain/deadline.js';
import type { Feasibility } from '../../domain/feasibility.js';
import type { DurationSource, StopCategory } from '../../domain/stopDurations.js';
import type { TripTotals } from '../../domain/tripTotals.js';
import type { LatLng } from '../../integrations/maps/types.js';

/**
 * A proposed trip, produced by the manual planner now and by the AI agent later
 * (same deterministic pipeline). Held only in operational data: the planning
 * workflow, then `trips.route_data` while the trip is planned or active (DEC-44).
 */
export type LabelSource = 'words' | 'typed' | 'alias';

export interface PlanPoint {
  kind: 'origin' | 'stop' | 'destination';
  /** The user's own words (what they typed, or "Current location"). Kept in history. */
  label: string;
  /** Google's name for the place. Operational only; never kept in history. */
  displayName: string | null;
  /**
   * Where `label` came from (CP8-UAT-09): the user's words in an AI request, text typed
   * into a search box before picking a suggestion, or a saved-place label. Missing on
   * plans made before CP8: AI plans count as words, manual plans as typed.
   */
  labelSource?: LabelSource;
  /** Null only for a GPS origin. */
  placeId: string | null;
  location: LatLng;
  category: StopCategory | null;
  durationMinutes: number | null;
  durationSource: DurationSource | null;
}

export interface TripPlan {
  version: 1;
  source: 'manual' | 'agent';
  points: PlanPoint[];
  legs: { distanceMeters: number; durationSeconds: number }[];
  encodedPolyline: string;
  /** False when Google's traffic-aware routing was unavailable (disclosed in the UI). */
  trafficAware: boolean;
  options: { avoidTolls: boolean; avoidHighways: boolean };
  totals: TripTotals;
  computedAt: string;
  /** Manual planner (R02): the arrival deadline or trip-length limit and its check.
   * AI plans keep theirs in `agent` (same meaning). */
  deadline?: TimeSpec | null;
  feasibility?: Feasibility;
  /** Direct trips only (E02): every route Google returned; `selectedRoute` is in use. */
  routeOptions?: RouteOption[];
  selectedRoute?: number;
}

/** One genuine route returned by Google for the same trip (E02). Operational only. */
export interface RouteOption {
  encodedPolyline: string;
  distanceMeters: number;
  durationSeconds: number;
  /** Google's own recommendation (routeLabels DEFAULT_ROUTE). */
  isDefault: boolean;
  /** A point on this route away from the recommended one, used to keep to it at departure. */
  via: { lat: number; lng: number } | null;
}
