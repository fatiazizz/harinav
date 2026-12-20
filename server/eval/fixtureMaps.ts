import type {
  MapsProvider,
  PlaceCandidate,
  RouteResult,
  Waypoint,
} from '../src/integrations/maps/types.js';

/**
 * Deterministic stand-in for Google, used by evaluations and tests so that
 * model behaviour can be compared without map costs. Labelled test data:
 * plausible St. John's, NL places with made-up IDs.
 */
const P = (
  id: string,
  name: string,
  address: string,
  lat: number,
  lng: number,
  types: string[],
): PlaceCandidate => ({
  placeId: `ChIJfixture_${id}`,
  name,
  address,
  location: { lat, lng },
  types,
});

const CATALOGUE: { match: RegExp; places: PlaceCandidate[] }[] = [
  {
    match: /avalon/i,
    places: [
      P('avalon', 'Avalon Mall', '48 Kenmount Rd, St. John’s, NL', 47.5607, -52.7525, [
        'shopping_mall',
      ]),
    ],
  },
  {
    match: /\bmall\b|shopping cent/i,
    places: [
      P('avalon', 'Avalon Mall', '48 Kenmount Rd, St. John’s, NL', 47.5607, -52.7525, [
        'shopping_mall',
      ]),
      P('village', 'Village Shopping Centre', '430 Topsail Rd, St. John’s, NL', 47.5321, -52.7537, [
        'shopping_mall',
      ]),
      P('churchill', 'Churchill Square', 'Elizabeth Ave, St. John’s, NL', 47.5733, -52.7286, [
        'shopping_mall',
      ]),
    ],
  },
  {
    match: /signal hill/i,
    places: [
      P(
        'signal',
        'Signal Hill National Historic Site',
        'Signal Hill Rd, St. John’s, NL',
        47.5702,
        -52.6819,
        ['tourist_attraction'],
      ),
    ],
  },
  {
    match: /gas station/i,
    places: [
      P('gas1', 'Irving', 'Kenmount Rd, St. John’s, NL', 47.5589, -52.7461, ['gas_station']),
      P('gas2', 'Esso', 'Freshwater Rd, St. John’s, NL', 47.5631, -52.7209, ['gas_station']),
    ],
  },
  {
    match: /coffee/i,
    places: [
      P('coffee1', 'Tim Hortons', 'Kenmount Rd, St. John’s, NL', 47.5598, -52.7488, ['cafe']),
      P('coffee2', 'Jumping Bean', 'Water St, St. John’s, NL', 47.5651, -52.7071, ['cafe']),
    ],
  },
  {
    match: /pharmacy/i,
    places: [
      P('pharm1', 'Shoppers Drug Mart', 'Water St, St. John’s, NL', 47.5649, -52.7091, [
        'pharmacy',
      ]),
      P('pharm2', 'Lawtons Drugs', 'Freshwater Rd, St. John’s, NL', 47.5627, -52.7187, [
        'pharmacy',
      ]),
    ],
  },
];

export class FixtureMaps implements MapsProvider {
  calls: { method: string; input: unknown }[] = [];

  async autocomplete() {
    return [];
  }
  async placeArea() {
    return { lat: 47.56, lng: -52.71 };
  }
  async searchText(input: { query: string; maxResults?: number }) {
    this.calls.push({ method: 'searchText', input });
    const hit = CATALOGUE.find((c) => c.match.test(input.query));
    return (hit?.places ?? []).slice(0, input.maxResults ?? 5);
  }
  async computeRoute(input: {
    origin: Waypoint;
    intermediates: Waypoint[];
    destination: Waypoint;
  }): Promise<RouteResult> {
    this.calls.push({ method: 'computeRoute', input });
    const n = input.intermediates.length + 1;
    return {
      distanceMeters: 3000 * n,
      durationSeconds: 360 * n,
      encodedPolyline: '_p~iF~ps|U_ulLnnqC_mqNvxq`@',
      trafficAware: true,
      legs: Array.from({ length: n }, (_, i) => ({
        distanceMeters: 3000,
        durationSeconds: 360,
        startLocation: { lat: 47.56 + i * 0.001, lng: -52.71 },
        endLocation: { lat: 47.56 + (i + 1) * 0.001, lng: -52.71 },
      })),
    };
  }
}
