import type {
  MapsProvider,
  PlaceCandidate,
  RouteResult,
  Waypoint,
} from '../src/integrations/maps/types.js';
import { ProviderError } from '../src/integrations/maps/providerErrors.js';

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
  // CP8-UAT-04: one result with a merely similar name, far away, that Google cannot
  // route to ("noroute" IDs make computeRoute fail as Google does with no route).
  {
    match: /^(the )?zorvex$/i,
    places: [
      P(
        'noroute_zorvexa',
        'Zorvexa Systems',
        'Friedrichstrasse 12, Berlin, Germany',
        52.52,
        13.39,
        ['corporate_office'],
      ),
    ],
  },
  // CP8-UAT-04: an exact, nearby name with no road to it (an island).
  {
    match: /gull island/i,
    places: [
      P('noroute_gull', 'Gull Island Lighthouse', 'Gull Island, NL', 47.62, -52.64, [
        'tourist_attraction',
      ]),
    ],
  },
  // CP8-UAT-04: several results, none related to the words searched for.
  {
    match: /qwerty/i,
    places: [
      P(
        'signal',
        'Signal Hill National Historic Site',
        'Signal Hill Rd, St. John’s, NL',
        47.5702,
        -52.6819,
        ['tourist_attraction'],
      ),
      P('churchill', 'Churchill Square', 'Elizabeth Ave, St. John’s, NL', 47.5733, -52.7286, [
        'shopping_mall',
      ]),
    ],
  },
  // CP8-UAT-04: a typo of a real name.
  {
    match: /avlon mall/i,
    places: [
      P('avalon', 'Avalon Mall', '48 Kenmount Rd, St. John’s, NL', 47.5607, -52.7525, [
        'shopping_mall',
      ]),
    ],
  },
  // CP7 review R11: a made-up name for which the provider returns one unrelated place.
  {
    match: /zorvex/i,
    places: [
      P('torbayroad', 'Torbay Road Mall', '141 Torbay Rd, St. John’s, NL', 47.5866, -52.7101, [
        'shopping_mall',
      ]),
    ],
  },
  {
    match: /torbay beach/i,
    places: [P('torbaybeach', 'Torbay Beach', 'Torbay, NL', 47.6596, -52.7322, ['scenic_spot'])],
  },
  // R03: a kind of stop with no category of its own (made-up business name).
  {
    match: /ice cream/i,
    places: [
      P('icecream1', 'Harbour Scoops Ice Cream', 'Kenmount Rd, St. John’s, NL', 47.5595, -52.748, [
        'ice_cream_shop',
      ]),
    ],
  },
  {
    match: /avalon/i,
    places: [
      P('avalon', 'Avalon Mall', '48 Kenmount Rd, St. John’s, NL', 47.5607, -52.7525, [
        'shopping_mall',
      ]),
      // CP7 review (live finding): Google also returns the mall's bus stop, 81 m away.
      P('avalonbus', 'Avalon Mall', 'St. John’s, NL', 47.5613, -52.7531, [
        'bus_stop',
        'transit_station',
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
    match: /ev charging/i,
    places: [
      P('ev1', 'FLO Charging Station', 'Kenmount Rd, St. John’s, NL', 47.5592, -52.7455, [
        'electric_vehicle_charging_station',
      ]),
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
  async placeName(input: { placeId: string }) {
    this.calls.push({ method: 'placeName', input });
    const p = CATALOGUE.flatMap((c) => c.places).find((x) => x.placeId === input.placeId);
    return { name: p?.name ?? '', address: p?.address ?? '' };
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
    const all = [input.origin, ...input.intermediates, input.destination];
    if (all.some((w) => 'placeId' in w && w.placeId.includes('noroute'))) {
      throw new ProviderError('google_maps', 'invalid_request', 'NO_ROUTE');
    }
    const n = input.intermediates.length + 1;
    // A straight-line route through the actual points, so "along the route" works.
    const points = [input.origin, ...input.intermediates, input.destination].map((w) =>
      this.locate(w),
    );
    return {
      distanceMeters: 3000 * n,
      durationSeconds: 360 * n,
      encodedPolyline: encodePolyline(points),
      trafficAware: true,
      legs: Array.from({ length: n }, (_, i) => ({
        distanceMeters: 3000,
        durationSeconds: 360,
        startLocation: points[i]!,
        endLocation: points[i + 1]!,
      })),
    };
  }

  private locate(w: Waypoint): { lat: number; lng: number } {
    if ('location' in w) return w.location;
    const p = CATALOGUE.flatMap((c) => c.places).find((x) => x.placeId === w.placeId);
    return p?.location ?? { lat: 47.56, lng: -52.71 };
  }
}

/** Google's encoded polyline format (for fixture routes). */
function encodePolyline(points: { lat: number; lng: number }[]): string {
  let out = '';
  let prevLat = 0;
  let prevLng = 0;
  const enc = (v: number) => {
    let x = v < 0 ? ~(v << 1) : v << 1;
    while (x >= 0x20) {
      out += String.fromCharCode((0x20 | (x & 0x1f)) + 63);
      x >>= 5;
    }
    out += String.fromCharCode(x + 63);
  };
  for (const p of points) {
    const lat = Math.round(p.lat * 1e5);
    const lng = Math.round(p.lng * 1e5);
    enc(lat - prevLat);
    enc(lng - prevLng);
    prevLat = lat;
    prevLng = lng;
  }
  return out;
}
