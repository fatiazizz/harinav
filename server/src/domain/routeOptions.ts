import { decodePolyline, routePosition, type Point } from './geo.js';
import type { RouteResult } from '../integrations/maps/types.js';
import type { RouteOption } from '../modules/planning/planTypes.js';

/** An alternative must leave the recommended route by more than this to get a via point. */
const MIN_SEPARATION_M = 150;

function decode(encoded: string): Point[] {
  try {
    return decodePolyline(encoded);
  } catch {
    return [];
  }
}

/**
 * The point of an alternative that is farthest from the recommended route. Passing it
 * as a `via` waypoint at departure keeps navigation on the route the user picked
 * (Google: via waypoints route through a point without adding a stop).
 */
export function viaPoint(alternative: Point[], recommended: Point[]): Point | null {
  if (alternative.length < 3 || recommended.length < 2) return null;
  let best: { p: Point; off: number } | null = null;
  for (const p of alternative) {
    const off = routePosition(p, recommended).offRouteMeters;
    if (!best || off > best.off) best = { p, off };
  }
  return best && best.off >= MIN_SEPARATION_M
    ? { lat: Math.round(best.p.lat * 1e5) / 1e5, lng: Math.round(best.p.lng * 1e5) / 1e5 }
    : null;
}

/**
 * Every genuine route Google returned for a direct trip (E02), the recommended one
 * first. Undefined when Google returned only one: nothing is ever invented.
 */
export function routeOptions(r: RouteResult): RouteOption[] | undefined {
  if (!r.alternatives?.length) return undefined;
  const main = decode(r.encodedPolyline);
  return [
    {
      encodedPolyline: r.encodedPolyline,
      distanceMeters: r.distanceMeters,
      durationSeconds: r.durationSeconds,
      isDefault: true,
      via: null,
    },
    ...r.alternatives.map((a) => ({
      encodedPolyline: a.encodedPolyline,
      distanceMeters: a.distanceMeters,
      durationSeconds: a.durationSeconds,
      isDefault: false,
      via: viaPoint(decode(a.encodedPolyline), main),
    })),
  ];
}
