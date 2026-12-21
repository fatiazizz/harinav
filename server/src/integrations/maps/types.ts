/**
 * MapsProvider: the only way the backend talks to a maps service.
 * The Google implementation lives in googleMapsProvider.ts; tests use a fake.
 * Nothing here is ever shown to the AI model directly (ARCHITECTURE §4.2).
 */

export interface LatLng {
  lat: number;
  lng: number;
}

/** A waypoint: either a verified Google place ID or the user's own GPS position. */
export type Waypoint = { placeId: string } | { location: LatLng; via?: boolean };

export interface AutocompleteSuggestion {
  placeId: string;
  mainText: string;
  secondaryText: string;
}

export interface PlaceCandidate {
  placeId: string;
  name: string;
  address: string;
  location: LatLng;
  types: string[];
  /** Informational only (DEC-29). Undefined when Google does not say. */
  openNow?: boolean;
}

export interface RouteLeg {
  distanceMeters: number;
  durationSeconds: number;
  startLocation: LatLng;
  endLocation: LatLng;
}

export interface RouteResult {
  distanceMeters: number;
  /** Driving time; includes traffic when trafficAware is true. */
  durationSeconds: number;
  encodedPolyline: string;
  legs: RouteLeg[];
  /** False when the traffic-aware request failed and a plain route was used (DEC-27). */
  trafficAware: boolean;
  /** Other genuine routes Google returned (E02; direct trips only, when asked for). */
  alternatives?: Omit<RouteResult, 'alternatives' | 'trafficAware'>[];
}

export interface CallOptions {
  /** Hard limit for this call, including one retry. Callers pass their remaining budget. */
  timeoutMs?: number;
}

export interface MapsProvider {
  autocomplete(
    input: { text: string; sessionToken?: string; bias?: LatLng },
    opts?: CallOptions,
  ): Promise<AutocompleteSuggestion[]>;

  /** Text search, optionally biased to a point or limited to places along a route. */
  searchText(
    input: {
      query: string;
      bias?: LatLng;
      alongPolyline?: string;
      maxResults?: number;
      includeOpenNow?: boolean;
    },
    opts?: CallOptions,
  ): Promise<PlaceCandidate[]>;

  /** Approximate location of a picked place, used only to rank suggestions. */
  placeArea(input: { placeId: string; sessionToken?: string }, opts?: CallOptions): Promise<LatLng>;

  /**
   * Google's current name and address for a stored place ID (CP8-UAT-09). Fetched each
   * time it is shown and never stored long-term: only the place ID may be kept.
   */
  placeName(
    input: { placeId: string },
    opts?: CallOptions,
  ): Promise<{ name: string; address: string }>;

  computeRoute(
    input: {
      origin: Waypoint;
      intermediates: Waypoint[];
      destination: Waypoint;
      avoidTolls?: boolean;
      avoidHighways?: boolean;
      /** Ask for alternative routes (E02). Google returns none when there are stops. */
      alternatives?: boolean;
    },
    opts?: CallOptions,
  ): Promise<RouteResult>;
}
