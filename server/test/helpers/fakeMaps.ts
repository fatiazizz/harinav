import type { MapsProvider, RouteResult, Waypoint } from '../../src/integrations/maps/types.js';

/**
 * A fake MapsProvider for integration tests: deterministic answers, records
 * every call, and never contacts Google.
 */
export class FakeMaps implements MapsProvider {
  calls: { method: string; input: unknown }[] = [];
  /** Set to make the next computeRoute call fail with this error. */
  routeError: Error | null = null;
  trafficAware = true;

  async autocomplete(input: { text: string }) {
    this.calls.push({ method: 'autocomplete', input });
    return [
      {
        placeId: 'ChIJfakeplace01',
        mainText: `${input.text} Place`,
        secondaryText: 'St. John’s, NL',
      },
    ];
  }

  async searchText(input: { query: string }) {
    this.calls.push({ method: 'searchText', input });
    return [];
  }

  async placeArea(input: { placeId: string; sessionToken?: string }) {
    this.calls.push({ method: 'placeArea', input });
    return { lat: 47.567891, lng: -52.712345 };
  }

  async computeRoute(input: {
    origin: Waypoint;
    intermediates: Waypoint[];
    destination: Waypoint;
  }): Promise<RouteResult> {
    this.calls.push({ method: 'computeRoute', input });
    if (this.routeError) {
      const err = this.routeError;
      this.routeError = null;
      throw err;
    }
    const legCount = input.intermediates.length + 1;
    const legs = Array.from({ length: legCount }, (_, i) => ({
      distanceMeters: 2000,
      durationSeconds: 240,
      startLocation: { lat: 47.5 + i * 0.01, lng: -52.7 },
      endLocation: { lat: 47.5 + (i + 1) * 0.01, lng: -52.7 },
    }));
    return {
      distanceMeters: 2000 * legCount,
      durationSeconds: 240 * legCount,
      encodedPolyline: 'fake_polyline',
      legs,
      trafficAware: this.trafficAware,
    };
  }
}
