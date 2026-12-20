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

// ---------------------------------------------------------------- types
export interface HealthResponse {
  status: 'ok' | 'degraded';
  database: 'ok' | 'error';
  providers: { googleMaps: 'configured' | 'missing'; openai: 'configured' | 'missing' };
}

export interface SessionResponse {
  sessionType: 'guest' | 'authenticated';
  expiresAt: string;
  user: null | { id: string; email: string };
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

export interface PlanPoint {
  kind: 'origin' | 'stop' | 'destination';
  label: string;
  displayName: string | null;
  placeId: string | null;
  location: LatLng;
  category: StopCategory | null;
  durationMinutes: number | null;
  durationSource: 'user' | 'estimated' | null;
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
    category: string | null;
    durationMinutes: number | null;
    status: string;
  }[];
  plan: TripPlan | null;
}

export type TripSummary = Omit<Trip, 'stops' | 'plan'>;
