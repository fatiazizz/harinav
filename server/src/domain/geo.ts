/**
 * Geometry for live navigation (DEC-30) and history measurements (DEC-44):
 * polyline decoding, great-circle distance and distance from a point to a route.
 */

export interface Point {
  lat: number;
  lng: number;
}

const EARTH_RADIUS_M = 6_371_008.8;
const rad = (d: number) => (d * Math.PI) / 180;

/** Great-circle (haversine) distance in metres. */
export function haversineMeters(a: Point, b: Point): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Decodes Google's encoded polyline format (precision 5). */
export function decodePolyline(encoded: string): Point[] {
  const points: Point[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  const next = () => {
    let result = 0;
    let shift = 0;
    let byte: number;
    do {
      if (index >= encoded.length) throw new Error('Malformed polyline');
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (index < encoded.length) {
    lat += next();
    lng += next();
    points.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return points;
}

/** Where a point sits relative to a route line. */
export interface RoutePosition {
  /** Shortest distance from the point to the line, in metres. */
  offRouteMeters: number;
  /** Distance from the start of the route to the closest point on the line, in metres. */
  alongRouteMeters: number;
}

/**
 * Projects `p` onto the route line. Uses a local flat projection around `p`,
 * which is accurate to well under a metre at the distances that matter for
 * the 75 m off-route threshold.
 */
export function routePosition(p: Point, route: Point[]): RoutePosition {
  if (route.length === 0) return { offRouteMeters: Infinity, alongRouteMeters: 0 };
  if (route.length === 1)
    return { offRouteMeters: haversineMeters(p, route[0]!), alongRouteMeters: 0 };
  const mPerDegLat = (Math.PI * EARTH_RADIUS_M) / 180;
  const mPerDegLng = mPerDegLat * Math.cos(rad(p.lat));
  const xy = (q: Point) => ({ x: (q.lng - p.lng) * mPerDegLng, y: (q.lat - p.lat) * mPerDegLat });
  let best = Infinity;
  let bestAlong = 0;
  let travelled = 0;
  for (let i = 0; i < route.length - 1; i++) {
    const a = xy(route[i]!);
    const b = xy(route[i + 1]!);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    // Projection of the origin (p) onto segment ab, clamped to the segment.
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(a.x * dx + a.y * dy) / len2));
    const d = Math.hypot(a.x + t * dx, a.y + t * dy);
    if (d < best) {
      best = d;
      bestAlong = travelled + t * Math.sqrt(len2);
    }
    travelled += Math.sqrt(len2);
  }
  return { offRouteMeters: best, alongRouteMeters: bestAlong };
}

/** Shortest distance in metres from `p` to the route line. */
export function distanceToRouteMeters(p: Point, route: Point[]): number {
  return routePosition(p, route).offRouteMeters;
}
