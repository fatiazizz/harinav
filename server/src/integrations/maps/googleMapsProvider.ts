import { z } from 'zod';
import { ProviderError } from './providerErrors.js';
import type {
  AutocompleteSuggestion,
  CallOptions,
  LatLng,
  MapsProvider,
  PlaceCandidate,
  RouteResult,
  Waypoint,
} from './types.js';
import type { UsageGuard, UsageSku } from './usageGuard.js';

const PLACES_BASE = 'https://places.googleapis.com/v1';
const ROUTES_URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';
const DEFAULT_TIMEOUT_MS = 6000;
/** Do not start an attempt with less time than this left. */
const MIN_ATTEMPT_MS = 400;
const BIAS_RADIUS_M = 50_000;

// Field masks: Google bills by the fields requested, so ask only for what is used.
const AUTOCOMPLETE_MASK =
  'suggestions.placePrediction.placeId,suggestions.placePrediction.structuredFormat,' +
  'suggestions.placePrediction.distanceMeters';
/** Suggestions closer than this to the search area count as "local" for re-ranking. */
const LOCAL_RADIUS_M = 25_000;
const SEARCH_MASK =
  'places.id,places.displayName,places.formattedAddress,places.location,places.types';
const ROUTE_MASK = [
  'routes.distanceMeters',
  'routes.duration',
  'routes.polyline.encodedPolyline',
  'routes.legs.distanceMeters',
  'routes.legs.duration',
  'routes.legs.startLocation',
  'routes.legs.endLocation',
].join(',');

// ---------------------------------------------------------------- response validation
// Provider output is validated like any other untrusted input.
const LatLngSchema = z.object({ latitude: z.number(), longitude: z.number() });
const Duration = z.string().regex(/^\d+(\.\d+)?s$/);

const AutocompleteResponse = z.object({
  suggestions: z
    .array(
      z.object({
        placePrediction: z
          .object({
            placeId: z.string(),
            distanceMeters: z.number().optional(),
            structuredFormat: z
              .object({
                mainText: z.object({ text: z.string() }).optional(),
                secondaryText: z.object({ text: z.string() }).optional(),
              })
              .optional(),
          })
          .optional(),
      }),
    )
    .optional(),
});

const SearchResponse = z.object({
  places: z
    .array(
      z.object({
        id: z.string(),
        displayName: z.object({ text: z.string() }).optional(),
        formattedAddress: z.string().optional(),
        location: LatLngSchema,
        types: z.array(z.string()).optional(),
        currentOpeningHours: z.object({ openNow: z.boolean().optional() }).optional(),
      }),
    )
    .optional(),
});

const RoutesResponse = z.object({
  routes: z
    .array(
      z.object({
        distanceMeters: z.number().optional(),
        duration: Duration,
        polyline: z.object({ encodedPolyline: z.string() }),
        routeLabels: z.array(z.string()).optional(),
        legs: z.array(
          z.object({
            distanceMeters: z.number().optional(),
            duration: Duration,
            startLocation: z.object({ latLng: LatLngSchema }),
            endLocation: z.object({ latLng: LatLngSchema }),
          }),
        ),
      }),
    )
    .optional(),
});

const DetailsResponse = z.object({ location: LatLngSchema });
const NameResponse = z.object({
  displayName: z.object({ text: z.string().max(300) }).optional(),
  formattedAddress: z.string().max(500).optional(),
});

const ErrorBody = z.object({
  error: z.object({ status: z.string().optional(), message: z.string().optional() }),
});

const seconds = (d: string) => Math.round(parseFloat(d));
const toLatLng = (p: { latitude: number; longitude: number }): LatLng => ({
  lat: p.latitude,
  lng: p.longitude,
});
const circle = (p: LatLng) => ({
  circle: { center: { latitude: p.lat, longitude: p.lng }, radius: BIAS_RADIUS_M },
});
const waypoint = (w: Waypoint) =>
  'placeId' in w
    ? { placeId: w.placeId }
    : {
        location: { latLng: { latitude: w.location.lat, longitude: w.location.lng } },
        ...(w.via ? { via: true } : {}),
      };

type FetchFn = typeof fetch;

export class GoogleMapsProvider implements MapsProvider {
  constructor(
    private readonly apiKey: string,
    private readonly guard: UsageGuard,
    private readonly fetchImpl: FetchFn = fetch,
  ) {}

  async autocomplete(
    input: { text: string; sessionToken?: string; bias?: LatLng },
    opts?: CallOptions,
  ): Promise<AutocompleteSuggestion[]> {
    const body = {
      input: input.text,
      ...(input.sessionToken ? { sessionToken: input.sessionToken } : {}),
      // origin only adds each suggestion's distance to the response (same request, same price).
      ...(input.bias
        ? {
            locationBias: circle(input.bias),
            origin: { latitude: input.bias.lat, longitude: input.bias.lng },
          }
        : {}),
    };
    const json = await this.request(
      'places_autocomplete',
      `${PLACES_BASE}/places:autocomplete`,
      AUTOCOMPLETE_MASK,
      body,
      opts,
    );
    const parsed = this.parse(AutocompleteResponse, json);
    const predictions = (parsed.suggestions ?? [])
      .flatMap((s) => (s.placePrediction ? [s.placePrediction] : []))
      .slice(0, 5);
    return rerankLocal(predictions).map((p) => ({
      placeId: p.placeId,
      mainText: p.structuredFormat?.mainText?.text ?? '',
      secondaryText: p.structuredFormat?.secondaryText?.text ?? '',
    }));
  }

  async searchText(
    input: {
      query: string;
      bias?: LatLng;
      alongPolyline?: string;
      maxResults?: number;
      includeOpenNow?: boolean;
    },
    opts?: CallOptions,
  ): Promise<PlaceCandidate[]> {
    const mask = input.includeOpenNow
      ? `${SEARCH_MASK},places.currentOpeningHours.openNow`
      : SEARCH_MASK;
    const body = {
      textQuery: input.query,
      pageSize: Math.min(Math.max(input.maxResults ?? 5, 1), 20),
      ...(input.alongPolyline
        ? { searchAlongRouteParameters: { polyline: { encodedPolyline: input.alongPolyline } } }
        : {}),
      ...(input.bias && !input.alongPolyline ? { locationBias: circle(input.bias) } : {}),
    };
    const json = await this.request(
      'places_text_search',
      `${PLACES_BASE}/places:searchText`,
      mask,
      body,
      opts,
    );
    const parsed = this.parse(SearchResponse, json);
    return (parsed.places ?? []).map((p) => ({
      placeId: p.id,
      name: p.displayName?.text ?? '',
      address: p.formattedAddress ?? '',
      location: toLatLng(p.location),
      types: p.types ?? [],
      ...(p.currentOpeningHours?.openNow !== undefined
        ? { openNow: p.currentOpeningHours.openNow }
        : {}),
    }));
  }

  /**
   * Traffic-aware first; if that attempt fails temporarily, one plain
   * (traffic-unaware) attempt within the same time limit. The result says which
   * was used so the app can disclose it (DEC-27).
   */
  async computeRoute(
    input: {
      origin: Waypoint;
      intermediates: Waypoint[];
      destination: Waypoint;
      avoidTolls?: boolean;
      avoidHighways?: boolean;
      alternatives?: boolean;
    },
    opts?: CallOptions,
  ): Promise<RouteResult> {
    // Google returns no alternatives for requests with stops, so they are asked for only
    // on direct trips (same request, same billing category).
    const withAlternatives = !!input.alternatives && input.intermediates.length === 0;
    const mask = withAlternatives ? `${ROUTE_MASK},routes.routeLabels` : ROUTE_MASK;
    const deadline = Date.now() + (opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const body = (trafficAware: boolean) => ({
      origin: waypoint(input.origin),
      destination: waypoint(input.destination),
      intermediates: input.intermediates.map(waypoint),
      travelMode: 'DRIVE',
      routingPreference: trafficAware ? 'TRAFFIC_AWARE' : 'TRAFFIC_UNAWARE',
      units: 'METRIC',
      routeModifiers: {
        avoidTolls: input.avoidTolls ?? false,
        avoidHighways: input.avoidHighways ?? false,
      },
      ...(withAlternatives ? { computeAlternativeRoutes: true } : {}),
    });

    let json: unknown;
    let trafficAware = true;
    try {
      json = await this.request('routes_compute', ROUTES_URL, mask, body(true), {
        deadline,
        retry: false,
      });
    } catch (err) {
      if (!(err instanceof ProviderError) || !err.retryable) throw err;
      trafficAware = false;
      json = await this.request('routes_compute', ROUTES_URL, mask, body(false), {
        deadline,
        retry: false,
      });
    }

    const routes = this.parse(RoutesResponse, json).routes ?? [];
    // Google's recommended route first (routeLabels DEFAULT_ROUTE), then the alternatives.
    const main =
      routes.find((r) => !r.routeLabels?.includes('DEFAULT_ROUTE_ALTERNATE')) ?? routes[0];
    if (!main) throw new ProviderError('google_maps', 'invalid_request', 'NO_ROUTE');
    const shape = (route: (typeof routes)[number]) => ({
      distanceMeters: route.distanceMeters ?? 0,
      durationSeconds: seconds(route.duration),
      encodedPolyline: route.polyline.encodedPolyline,
      legs: route.legs.map((l) => ({
        distanceMeters: l.distanceMeters ?? 0,
        durationSeconds: seconds(l.duration),
        startLocation: toLatLng(l.startLocation.latLng),
        endLocation: toLatLng(l.endLocation.latLng),
      })),
    });
    const others = withAlternatives ? routes.filter((r) => r !== main).map(shape) : [];
    return {
      ...shape(main),
      trafficAware,
      ...(others.length ? { alternatives: others } : {}),
    };
  }

  /**
   * The approximate area of a place the user picked (Place Details Essentials,
   * `location` field only). Passing the autocomplete session token ends that
   * session. Used only to rank later suggestions near it (UAT-001).
   */
  async placeArea(
    input: { placeId: string; sessionToken?: string },
    opts?: CallOptions,
  ): Promise<LatLng> {
    const query = input.sessionToken
      ? `?sessionToken=${encodeURIComponent(input.sessionToken)}`
      : '';
    const json = await this.request(
      'places_details',
      `${PLACES_BASE}/places/${encodeURIComponent(input.placeId)}${query}`,
      'location',
      undefined,
      opts,
    );
    return toLatLng(this.parse(DetailsResponse, json).location);
  }

  async placeName(
    input: { placeId: string },
    opts?: CallOptions,
  ): Promise<{ name: string; address: string }> {
    const json = await this.request(
      'places_details',
      `${PLACES_BASE}/places/${encodeURIComponent(input.placeId)}`,
      'displayName,formattedAddress',
      undefined,
      opts,
    );
    const p = this.parse(NameResponse, json);
    return { name: p.displayName?.text ?? '', address: p.formattedAddress ?? '' };
  }

  // ---------------------------------------------------------------- HTTP
  /**
   * One API call (POST with a JSON body, or GET without one) with a hard
   * deadline and at most one retry for temporary failures (network, timeout,
   * 5xx). 4xx responses are never retried. Every attempt is counted against the
   * daily cap for its billing category first. The API key is sent in a header,
   * never in the URL, so it cannot leak into logs.
   */
  private async request(
    sku: UsageSku,
    url: string,
    fieldMask: string,
    body: unknown,
    opts?: CallOptions | { deadline: number; retry: boolean },
  ): Promise<unknown> {
    const deadline =
      opts && 'deadline' in opts
        ? opts.deadline
        : Date.now() + (opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const attempts = opts && 'retry' in opts && !opts.retry ? 1 : 2;
    let lastError = new ProviderError('google_maps', 'timeout');

    for (let attempt = 0; attempt < attempts; attempt++) {
      const remaining = deadline - Date.now();
      if (remaining < MIN_ATTEMPT_MS) break;
      await this.guard.consume(sku);
      let res: Response;
      try {
        res = await this.fetchImpl(url, {
          method: body === undefined ? 'GET' : 'POST',
          headers: {
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
            'X-Goog-Api-Key': this.apiKey,
            'X-Goog-FieldMask': fieldMask,
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(remaining),
        });
      } catch (err) {
        const timedOut =
          err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
        lastError = new ProviderError('google_maps', timedOut ? 'timeout' : 'unavailable');
        continue;
      }
      if (res.ok) {
        return res.json().catch(() => {
          throw new ProviderError('google_maps', 'unavailable', 'UNEXPECTED_RESPONSE');
        });
      }

      const error = ErrorBody.safeParse(await res.json().catch(() => null)).data?.error;
      const status = error?.status;
      // Google's message is used only to classify the error; it is never passed on.
      const badPlaceId = /place id/i.test(error?.message ?? '');
      if (res.status >= 500) {
        lastError = new ProviderError('google_maps', 'unavailable', status ?? `HTTP_${res.status}`);
        continue;
      }
      if (res.status === 429) throw new ProviderError('google_maps', 'quota', status);
      if (res.status === 401 || res.status === 403)
        throw new ProviderError('google_maps', 'configuration', status);
      if (res.status === 404 || status === 'NOT_FOUND' || badPlaceId)
        throw new ProviderError('google_maps', 'not_found', status);
      throw new ProviderError('google_maps', 'invalid_request', status ?? `HTTP_${res.status}`);
    }
    throw lastError;
  }

  private parse<T>(schema: z.ZodType<T>, json: unknown): T {
    const parsed = schema.safeParse(json);
    if (!parsed.success)
      throw new ProviderError('google_maps', 'unavailable', 'UNEXPECTED_RESPONSE');
    return parsed.data;
  }
}

/**
 * Nearest local result first, without overriding the user's intent (UAT-001 follow-up).
 *
 * Google orders suggestions by relevance, and a location bias is only a hint, so for a
 * generic search ("ymca") the closest branch can come third. Suggestions within
 * LOCAL_RADIUS_M of the search area are re-ordered by distance among the positions they
 * already hold; every other suggestion keeps its place. A search naming another city
 * ("ymca montreal") therefore keeps Google's order, and nothing is removed.
 */
export function rerankLocal<T extends { distanceMeters?: number | undefined }>(items: T[]): T[] {
  const slots = items
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => p.distanceMeters !== undefined && p.distanceMeters <= LOCAL_RADIUS_M);
  if (slots.length < 2) return items;
  const nearestFirst = [...slots].sort((a, b) => a.p.distanceMeters! - b.p.distanceMeters!);
  const out = [...items];
  slots.forEach(({ i }, k) => (out[i] = nearestFirst[k]!.p));
  return out;
}
