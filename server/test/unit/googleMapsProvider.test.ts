import { describe, expect, it, vi } from 'vitest';
import { GoogleMapsProvider } from '../../src/integrations/maps/googleMapsProvider.js';
import { ProviderError } from '../../src/integrations/maps/providerErrors.js';
import { MemoryUsageGuard, type UsageLimits } from '../../src/integrations/maps/usageGuard.js';

const limits = (n: number): UsageLimits => ({
  places_autocomplete: n,
  places_details: n,
  places_text_search: n,
  routes_compute: n,
});

// These tests use a fake `fetch`: they check how we call Google and handle its
// answers. They are NOT proof that the live Google APIs work (see test/live).

const KEY = 'test-key-not-real';
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const routeBody = (legs = 1) => ({
  routes: [
    {
      distanceMeters: 1000 * legs,
      duration: `${300 * legs}s`,
      polyline: { encodedPolyline: 'abc' },
      legs: Array.from({ length: legs }, (_, i) => ({
        distanceMeters: 1000,
        duration: '300s',
        startLocation: { latLng: { latitude: 47.5 + i, longitude: -52.7 } },
        endLocation: { latLng: { latitude: 47.6 + i, longitude: -52.7 } },
      })),
    },
  ],
});

function setup(responses: (Response | Error)[], cap = 100) {
  const fetchMock = vi.fn(async () => {
    const next = responses.shift();
    if (!next) throw new Error('unexpected extra call');
    if (next instanceof Error) throw next;
    return next;
  });
  const guard = new MemoryUsageGuard('google_maps', limits(cap));
  const provider = new GoogleMapsProvider(KEY, guard, fetchMock as unknown as typeof fetch);
  return { provider, fetchMock, guard };
}

const routeInput = {
  origin: { location: { lat: 47.56, lng: -52.71 } },
  intermediates: [{ placeId: 'ChIJstop000001' }],
  destination: { placeId: 'ChIJdest000001' },
  avoidTolls: true,
};

describe('GoogleMapsProvider.computeRoute', () => {
  it("E02: asks for alternatives only on direct trips and keeps Google's recommended route first", async () => {
    const two = routeBody();
    const alt = { ...two.routes[0]!, distanceMeters: 1500, polyline: { encodedPolyline: 'alt' } };
    const body = {
      routes: [
        { ...alt, routeLabels: ['DEFAULT_ROUTE_ALTERNATE'] },
        { ...two.routes[0]!, routeLabels: ['DEFAULT_ROUTE'] },
      ],
    };
    const { provider, fetchMock } = setup([json(200, body), json(200, routeBody(2))]);
    const direct = { ...routeInput, intermediates: [], alternatives: true };
    const route = await provider.computeRoute(direct);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string).computeAlternativeRoutes).toBe(true);
    expect((init.headers as Record<string, string>)['X-Goog-FieldMask']).toContain(
      'routes.routeLabels',
    );
    expect(route.encodedPolyline).toBe('abc');
    expect(route.alternatives?.map((a) => a.encodedPolyline)).toEqual(['alt']);

    // With stops, alternatives are not requested (Google returns none for them).
    await provider.computeRoute({ ...routeInput, alternatives: true });
    const [, init2] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(JSON.parse(init2.body as string).computeAlternativeRoutes).toBeUndefined();
  });

  it('E02: a via waypoint is sent as a pass-through point', async () => {
    const { provider, fetchMock } = setup([json(200, routeBody())]);
    await provider.computeRoute({
      ...routeInput,
      intermediates: [{ location: { lat: 47.58, lng: -52.68 }, via: true }],
    });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string).intermediates).toEqual([
      { location: { latLng: { latitude: 47.58, longitude: -52.68 } }, via: true },
    ]);
  });

  it('asks for a traffic-aware driving route with a field mask and the key in a header', async () => {
    const { provider, fetchMock } = setup([json(200, routeBody(2))]);
    const route = await provider.computeRoute(routeInput);

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).not.toContain(KEY); // never in the URL (URLs end up in logs)
    const headers = init.headers as Record<string, string>;
    expect(headers['X-Goog-Api-Key']).toBe(KEY);
    expect(headers['X-Goog-FieldMask']).toContain('routes.legs.endLocation');
    const body = JSON.parse(init.body as string);
    expect(body.routingPreference).toBe('TRAFFIC_AWARE');
    expect(body.travelMode).toBe('DRIVE');
    expect(body.routeModifiers).toEqual({ avoidTolls: true, avoidHighways: false });
    expect(body.origin).toEqual({ location: { latLng: { latitude: 47.56, longitude: -52.71 } } });
    expect(body.intermediates).toEqual([{ placeId: 'ChIJstop000001' }]);

    expect(route.trafficAware).toBe(true);
    expect(route.legs).toHaveLength(2);
    expect(route.legs[1]).toMatchObject({ distanceMeters: 1000, durationSeconds: 300 });
  });

  it('falls back to a traffic-unaware route after a provider 5xx and says so (DEC-27)', async () => {
    const { provider, fetchMock } = setup([
      json(503, { error: { status: 'UNAVAILABLE' } }),
      json(200, routeBody()),
    ]);
    const route = await provider.computeRoute(routeInput);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const second = JSON.parse(
      (fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].body as string,
    );
    expect(second.routingPreference).toBe('TRAFFIC_UNAWARE');
    expect(route.trafficAware).toBe(false);
  });

  it('reports an invalid place ID as not found, without retrying', async () => {
    const { provider, fetchMock } = setup([
      json(400, { error: { status: 'INVALID_ARGUMENT', message: 'Place ID "x" is invalid.' } }),
    ]);
    await expect(provider.computeRoute(routeInput)).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('treats an empty route list as "no route possible"', async () => {
    const { provider } = setup([json(200, {})]);
    await expect(provider.computeRoute(routeInput)).rejects.toMatchObject({
      kind: 'invalid_request',
      providerStatus: 'NO_ROUTE',
    });
  });

  it('rejects a malformed provider response instead of trusting it', async () => {
    const { provider } = setup([json(200, { routes: [{ duration: 'soon', legs: [] }] })]);
    await expect(provider.computeRoute(routeInput)).rejects.toMatchObject({ kind: 'unavailable' });
  });
});

describe('GoogleMapsProvider retries, errors and limits', () => {
  it('retries a read-only call once after a 5xx, then gives up', async () => {
    const { provider, fetchMock } = setup([json(500, {}), json(500, {})]);
    await expect(provider.autocomplete({ text: 'coffee' })).rejects.toMatchObject({
      kind: 'unavailable',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('succeeds when the retry works', async () => {
    const { provider } = setup([
      new TypeError('network down'),
      json(200, {
        suggestions: [
          {
            placePrediction: {
              placeId: 'ChIJabc0000001',
              structuredFormat: { mainText: { text: 'Cafe' }, secondaryText: { text: 'Street' } },
            },
          },
        ],
      }),
    ]);
    await expect(provider.autocomplete({ text: 'cafe' })).resolves.toEqual([
      { placeId: 'ChIJabc0000001', mainText: 'Cafe', secondaryText: 'Street' },
    ]);
  });

  it('does not retry 4xx answers and maps key problems to a configuration error', async () => {
    const { provider, fetchMock } = setup([json(403, { error: { status: 'PERMISSION_DENIED' } })]);
    const err = await provider.autocomplete({ text: 'cafe' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ kind: 'configuration' });
    expect(String((err as Error).message)).not.toContain(KEY);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('stops at the time limit', async () => {
    const slow = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' })),
          );
        }),
    );
    const provider = new GoogleMapsProvider(
      KEY,
      new MemoryUsageGuard('google_maps', limits(100)),
      slow as unknown as typeof fetch,
    );
    const started = Date.now();
    await expect(provider.autocomplete({ text: 'cafe' }, { timeoutMs: 500 })).rejects.toMatchObject(
      {
        kind: 'timeout',
      },
    );
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it('refuses calls once the daily cap is reached (cost control)', async () => {
    const { provider, fetchMock } = setup([json(200, { suggestions: [] })], 1);
    await provider.autocomplete({ text: 'one' });
    await expect(provider.autocomplete({ text: 'two' })).rejects.toMatchObject({ kind: 'quota' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('limits text search to Google’s maximum of 20 results and searches along a route when asked', async () => {
    const { provider, fetchMock } = setup([
      json(200, {
        places: [
          {
            id: 'ChIJgas0000001',
            displayName: { text: 'Gas' },
            formattedAddress: '1 Road',
            location: { latitude: 47.5, longitude: -52.7 },
            types: ['gas_station'],
            currentOpeningHours: { openNow: true },
          },
        ],
      }),
    ]);
    const places = await provider.searchText({
      query: 'gas station',
      alongPolyline: 'abc',
      maxResults: 50,
      includeOpenNow: true,
    });
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    const body = JSON.parse(init.body as string);
    expect(body.pageSize).toBe(20);
    expect(body.searchAlongRouteParameters).toEqual({ polyline: { encodedPolyline: 'abc' } });
    expect((init.headers as Record<string, string>)['X-Goog-FieldMask']).toContain('openNow');
    expect(places[0]).toMatchObject({ placeId: 'ChIJgas0000001', openNow: true });
  });
});

describe('MemoryUsageGuard', () => {
  it('caps each billing category separately and resets on a new UTC day', async () => {
    let now = new Date('2026-12-20T23:59:00Z');
    const guard = new MemoryUsageGuard(
      'google_maps',
      { ...limits(5), routes_compute: 1 },
      () => now,
    );
    await guard.consume('routes_compute');
    await expect(guard.consume('routes_compute')).rejects.toBeInstanceOf(ProviderError);
    await expect(guard.consume('places_autocomplete')).resolves.toBeUndefined();
    now = new Date('2026-12-21T00:01:00Z');
    await expect(guard.consume('routes_compute')).resolves.toBeUndefined();
  });
});

describe('GoogleMapsProvider.placeArea', () => {
  it('asks Place Details for the location field only, with the session token, via GET', async () => {
    const { provider, fetchMock } = setup([
      json(200, { location: { latitude: 47.5, longitude: -52.7 } }),
    ]);
    const area = await provider.placeArea({ placeId: 'ChIJabc0000001', sessionToken: 'tok-1' });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://places.googleapis.com/v1/places/ChIJabc0000001?sessionToken=tok-1');
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
    expect((init.headers as Record<string, string>)['X-Goog-FieldMask']).toBe('location');
    expect(area).toEqual({ lat: 47.5, lng: -52.7 });
  });

  it('is counted under its own cap', async () => {
    const guard = new MemoryUsageGuard('google_maps', { ...limits(5), places_details: 0 });
    const fetchMock = vi.fn();
    const provider = new GoogleMapsProvider(KEY, guard, fetchMock as unknown as typeof fetch);
    await expect(provider.placeArea({ placeId: 'ChIJabc0000001' })).rejects.toMatchObject({
      kind: 'quota',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('autocomplete ranking (UAT-001 follow-up)', () => {
  const pred = (id: string, km: number | undefined) => ({
    placePrediction: {
      placeId: id,
      ...(km !== undefined ? { distanceMeters: km * 1000 } : {}),
      structuredFormat: { mainText: { text: id }, secondaryText: { text: '' } },
    },
  });

  it('puts the nearest local result first and leaves far results where Google put them', async () => {
    const { provider, fetchMock } = setup([
      json(200, {
        suggestions: [
          pred('stjohns-far', 6),
          pred('stjohns-mid', 3),
          pred('montreal', 1600),
          pred('stjohns-near', 1),
          pred('toronto', 2100),
        ],
      }),
    ]);
    const r = await provider.autocomplete({ text: 'ymca', bias: { lat: 47.57, lng: -52.73 } });
    expect(r.map((s) => s.placeId)).toEqual([
      'stjohns-near',
      'stjohns-mid',
      'montreal',
      'stjohns-far',
      'toronto',
    ]);
    // One request; the distance comes with it (no Place Details per suggestion).
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(
      (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string,
    );
    expect(body.origin).toEqual({ latitude: 47.57, longitude: -52.73 });
    expect(body.locationBias).toBeDefined();
  });

  it('keeps Google’s order for a search naming another city, and without a search area', async () => {
    const far = [pred('montreal-1', 1600), pred('montreal-2', 1590), pred('stjohns', 2)];
    const { provider } = setup([json(200, { suggestions: far }), json(200, { suggestions: far })]);
    const a = await provider.autocomplete({
      text: 'ymca montreal',
      bias: { lat: 47.57, lng: -52.73 },
    });
    expect(a.map((s) => s.placeId)).toEqual(['montreal-1', 'montreal-2', 'stjohns']);
    const b = await provider.autocomplete({ text: 'ymca' });
    expect(b.map((s) => s.placeId)).toEqual(['montreal-1', 'montreal-2', 'stjohns']);
  });
});
