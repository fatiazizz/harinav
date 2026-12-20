import { describe, expect, it } from 'vitest';
import { env } from '../../src/config/env.js';
import { getMapsProvider, mapsUsage } from '../../src/integrations/maps/index.js';

// LIVE test: calls the real Google Maps Platform APIs with the server key.
// About 5 paid calls per run. Places in St. John's, NL (public landmarks).

const timed = async <T>(label: string, fn: () => Promise<T>) => {
  const start = performance.now();
  const result = await fn();
  console.log(`[live] ${label}: ${Math.round(performance.now() - start)} ms`);
  return result;
};

describe.skipIf(!env.GOOGLE_MAPS_SERVER_KEY)('Google Maps Platform (live)', () => {
  const maps = () => getMapsProvider();
  const downtown = { lat: 47.5615, lng: -52.7126 };

  it('Places Autocomplete (New) returns real suggestions', async () => {
    const suggestions = await timed('autocomplete', () =>
      maps().autocomplete({
        text: 'Signal Hill',
        sessionToken: crypto.randomUUID(),
        bias: downtown,
      }),
    );
    expect(suggestions.length).toBeGreaterThan(0);
    expect(suggestions[0]!.placeId).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('Routes: traffic-aware multi-stop route and Places search along it', async () => {
    const [stop] = await timed('text search (bias)', () =>
      maps().searchText({ query: 'The Rooms museum St. John’s', bias: downtown, maxResults: 1 }),
    );
    const [destination] = await timed('text search (destination)', () =>
      maps().searchText({
        query: 'Signal Hill National Historic Site',
        bias: downtown,
        maxResults: 1,
      }),
    );
    expect(stop?.placeId && destination?.placeId).toBeTruthy();

    const route = await timed('compute route (1 stop)', () =>
      maps().computeRoute({
        origin: { location: downtown },
        intermediates: [{ placeId: stop!.placeId }],
        destination: { placeId: destination!.placeId },
      }),
    );
    expect(route.legs).toHaveLength(2);
    expect(route.distanceMeters).toBeGreaterThan(500);
    expect(route.encodedPolyline.length).toBeGreaterThan(10);
    console.log(
      `[live] route: ${(route.distanceMeters / 1000).toFixed(1)} km, ` +
        `${Math.round(route.durationSeconds / 60)} min, trafficAware=${route.trafficAware}`,
    );

    const along = await timed('search along route', () =>
      maps().searchText({
        query: 'coffee',
        alongPolyline: route.encodedPolyline,
        maxResults: 3,
        includeOpenNow: true,
      }),
    );
    expect(along.length).toBeGreaterThan(0);
    console.log(`[live] along-route results: ${along.length}`);
  });

  it('reports an invalid place ID as "not found"', async () => {
    await expect(
      maps().computeRoute({
        origin: { location: downtown },
        intermediates: [],
        destination: { placeId: 'ChIJAAAAAAAAAAAAAAAAAAAAAAAAA' },
      }),
    ).rejects.toMatchObject({ kind: 'not_found' });
    console.log(`[live] paid Google calls this run: ${mapsUsage.used}`);
  });
});
