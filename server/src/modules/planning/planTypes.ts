import type { DurationSource, StopCategory } from '../../domain/stopDurations.js';
import type { TripTotals } from '../../domain/tripTotals.js';
import type { LatLng } from '../../integrations/maps/types.js';

/**
 * A proposed trip, produced by the manual planner now and by the AI agent later
 * (same deterministic pipeline). Held only in operational data: the planning
 * workflow, then `trips.route_data` while the trip is planned or active (DEC-44).
 */
export interface PlanPoint {
  kind: 'origin' | 'stop' | 'destination';
  /** The user's own words (what they typed, or "Current location"). Kept in history. */
  label: string;
  /** Google's name for the place. Operational only; never kept in history. */
  displayName: string | null;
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
}
