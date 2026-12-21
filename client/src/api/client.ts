// Small typed wrapper around fetch. Every request goes to our own backend (/api),
// sends the session cookie, and turns error responses into exceptions.
// The browser never calls Google's web services directly (the server key stays on the server).

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, { credentials: 'same-origin', ...init });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError(0, 'network_error', 'Could not reach the HariNav server.');
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = (body as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(
      response.status,
      error?.code ?? 'unknown',
      error?.message ?? 'Request failed',
    );
  }
  return body as T;
}

export const apiGet = <T>(path: string, signal?: AbortSignal) =>
  request<T>(path, signal ? { signal } : undefined);

export const apiPost = <T>(path: string, data: unknown) =>
  request<T>(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });

export const apiPatch = <T>(path: string, data: unknown) =>
  request<T>(path, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });

export const apiPut = <T>(path: string, data: unknown) =>
  request<T>(path, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });

export const apiDelete = <T>(path: string) => request<T>(path, { method: 'DELETE' });

// ---------------------------------------------------------------- types
export interface HealthResponse {
  status: 'ok' | 'degraded';
  database: 'ok' | 'error';
  providers: { googleMaps: 'configured' | 'missing'; openai: 'configured' | 'missing' };
}

export interface PrivacySettings {
  saveTripHistory: boolean;
  savePreferences: boolean;
}

export interface SessionResponse {
  sessionType: 'guest' | 'authenticated';
  expiresAt: string;
  user: null | { email: string };
  privacy: PrivacySettings | null;
  /** Guest trips from before sign-in are waiting for the user's decision (DEC-18). */
  guestTripsPending: boolean;
}

export interface GuestTrip {
  id: string;
  status: 'planned' | 'active';
  originLabel: string;
  destinationLabel: string;
  createdAt: string;
  stops: number;
}

export interface LatLng {
  lat: number;
  lng: number;
}

export interface Suggestion {
  placeId: string;
  mainText: string;
  secondaryText: string;
}

export const STOP_CATEGORIES = [
  'coffee',
  'gas_station',
  'ev_charging',
  'pharmacy',
  'grocery',
  'fast_food',
  'restaurant',
  'atm',
  'other',
] as const;
export type StopCategory = (typeof STOP_CATEGORIES)[number];

/**
 * Where a label came from (CP8-UAT-09): the user's words in an AI request, text typed
 * into a search box (never shown as the place's name), or a saved-place alias.
 */
export type LabelSource = 'words' | 'typed' | 'alias';

/** The name to show for a place: Google's current name, else the user's label. */
export function placeName(p: { label: string; displayName: string | null }): string {
  return p.displayName || p.label;
}

/** The user's own words worth showing beside the name ("Esso (gas)", "… (Home)"). */
export function aliasNote(p: {
  label: string;
  displayName: string | null;
  labelSource?: LabelSource | string;
}): string | null {
  if (!p.displayName || p.labelSource === 'typed') return null;
  return p.label.trim().toLowerCase() === p.displayName.trim().toLowerCase() ? null : p.label;
}

export interface PlanPoint {
  kind: 'origin' | 'stop' | 'destination';
  label: string;
  displayName: string | null;
  labelSource?: LabelSource;
  placeId: string | null;
  location: LatLng;
  category: StopCategory | null;
  durationMinutes: number | null;
  durationSource: 'user' | 'estimated' | 'preference' | null;
}

export interface TripPlan {
  version: 1;
  source: 'manual' | 'agent';
  points: PlanPoint[];
  legs: { distanceMeters: number; durationSeconds: number }[];
  encodedPolyline: string;
  trafficAware: boolean;
  options: { avoidTolls: boolean; avoidHighways: boolean };
  totals: {
    distanceMeters: number;
    drivingSeconds: number;
    stopMinutes: number;
    totalSeconds: number;
    departureTime: string;
    eta: string;
  };
  computedAt: string;
  /** Manual planner (R02): the deadline the user set and its check. */
  deadline?: DeadlineSpec | null;
  feasibility?: Feasibility;
  /** Direct trips only (E02): the routes Google returned; `selectedRoute` is in use. */
  routeOptions?: RouteOption[];
  selectedRoute?: number;
}

/** What the user said about arrival (DEC-45), in either planner. */
export type DeadlineSpec =
  | { kind: 'clock'; time: string; day: 'today' | 'tomorrow' }
  | { kind: 'relative'; minutes: number }
  | { kind: 'duration'; minutes: number };

export interface RouteOption {
  encodedPolyline: string;
  distanceMeters: number;
  durationSeconds: number;
  isDefault: boolean;
}

export interface PlanResponse {
  workflowId: string;
  status: 'awaiting_confirmation';
  plan: TripPlan;
}

export interface Trip {
  id: string;
  status: 'planned' | 'active' | 'completed' | 'cancelled';
  retainInHistory: boolean;
  /** A plan the user chose to keep for later (R09); not a history record. */
  savedPlan: boolean;
  /** The user's own name (E04), or null. */
  customName: string | null;
  /** The name to show: the custom name, or "origin → destination". */
  title: string;
  startedAt: string | null;
  completedAt: string | null;
  originLabel: string;
  destinationLabel: string;
  plannedStopMinutes: number | null;
  createdAt: string;
  stops: {
    id: string;
    sequence: number;
    type: 'origin' | 'waypoint' | 'destination';
    label: string;
    displayName: string | null;
    labelSource?: LabelSource;
    category: string | null;
    durationMinutes: number | null;
    status: string;
  }[];
  plan: TripPlan | null;
}

export type TripSummary = Omit<Trip, 'stops' | 'plan'>;

// ---------------------------------------------------------------- AI planning
export type Alternative =
  | { kind: 'skip_stop'; stopIndex: number; label: string; savesStopMinutes: number }
  | { kind: 'shorten_stops'; savesStopMinutes: number }
  | { kind: 'later_deadline'; suggested: string };

export type Feasibility =
  | { status: 'no_deadline' }
  | { status: 'feasible'; deadline: string; spareMinutes: number }
  | { status: 'infeasible'; deadline: string; shortByMinutes: number; alternatives: Alternative[] };

export interface AgentTripPlan extends TripPlan {
  agent: {
    assumptions: string[];
    feasibility: Feasibility;
    /** What the user said about arrival (DEC-45). */
    deadline: DeadlineSpec | null;
    appliedPreferences: {
      key: string;
      value: boolean | number | string;
      source: 'request' | 'saved';
      overrides?: boolean | number | string;
    }[];
    /** Saved preferences that did not shape this trip, and why (R05). */
    unusedPreferences?: {
      key: string;
      value: boolean | number | string;
      reason: 'no_fuel_stop' | 'no_stops' | 'your_times';
    }[];
    notes: string[];
  };
}

export interface PrefillPlace {
  placeId: string;
  label: string;
  labelSource?: LabelSource;
  displayName: string;
  secondaryText: string;
}

/** What the AI planner hands to the manual planner (DEC-21): place IDs and labels, no coordinates. */
export interface ManualPrefill {
  origin: { kind: 'current' } | ({ kind: 'place' } & PrefillPlace) | null;
  destination: PrefillPlace | null;
  stops: (PrefillPlace & { category: StopCategory; minutes: number | null })[];
  avoidTolls: boolean | null;
  avoidHighways: boolean | null;
  /** R02: the deadline from the AI request, or null. */
  deadline?: DeadlineSpec | null;
  /** E01: the trip's own name, when planning a saved trip again. */
  name?: string | null;
}

/** E03: a place the signed-in user saved (Home, Work or a named favourite). */
export interface SavedPlace {
  id: string;
  kind: 'home' | 'work' | 'favorite';
  label: string;
  placeId: string;
  updatedAt: string;
}

export interface WorkflowView {
  id: string;
  status:
    | 'processing'
    | 'awaiting_clarification'
    | 'awaiting_confirmation'
    | 'completed'
    | 'failed'
    | 'cancelled';
  request: string | null;
  steps: {
    n: number;
    tool: string;
    status: 'pending' | 'in_progress' | 'completed' | 'failed';
    summary: string;
    ms?: number;
    reused?: boolean;
    error?: string;
    /** The planner corrected this itself (e.g. a search sent before its route); not an error. */
    recovered?: boolean;
  }[];
  plan: AgentTripPlan | null;
  clarification: {
    question: string;
    candidates: { ref: string; placeId: string; name: string; address: string }[];
  } | null;
  error: {
    code: string;
    message: string;
    retryable: boolean;
    limit?: { service: 'google_maps' | 'openai'; sku: string };
  } | null;
  /** False when the map services the manual planner needs have reached today's limit. */
  manualAvailable: boolean;
  fallback: ManualPrefill | null;
  canRetry: boolean;
  canClarify: boolean;
  timing: { turns: number; aiMs: number };
  model: string | null;
}

/** Long-term preferences (Capability D): only these four keys exist. */
export type PreferenceKey =
  'avoid_tolls' | 'avoid_highways' | 'preferred_stop_duration_minutes' | 'preferred_fuel_type';
export interface StoredPreference {
  key: PreferenceKey;
  value: boolean | number | string;
  isActive: boolean;
  updatedAt: string;
}
export interface PreferencesResponse {
  enabled: boolean;
  preferences: StoredPreference[];
}

// ---------------------------------------------------------------- live navigation (CP7)
export type StopStatus = 'pending' | 'arrived' | 'completed' | 'skipped';
export type NavigationNotice =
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

export interface NavigationView {
  tripId: string;
  startedAt: string;
  route: {
    encodedPolyline: string;
    distanceMeters: number;
    durationSeconds: number;
    trafficAware: boolean;
    computedAt: string;
  };
  stops: {
    seq: number;
    kind: 'stop' | 'destination';
    label: string;
    displayName: string | null;
    labelSource?: LabelSource;
    location: LatLng;
    minutes: number;
    status: StopStatus;
  }[];
  next: {
    seq: number;
    label: string;
    displayName: string | null;
    labelSource?: LabelSource;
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
  notice: NavigationNotice | null;
  lastUpdateAt: string | null;
  arrivedAtDestination: boolean;
}
