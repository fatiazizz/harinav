import { describe, expect, it } from 'vitest';
import { checkFeasibility } from '../../src/domain/feasibility.js';
import { decodePolyline, distanceToRouteMeters, haversineMeters } from '../../src/domain/geo.js';

describe('checkFeasibility (FR-22)', () => {
  const eta = new Date('2026-12-20T17:10:00Z');
  const stops = [
    { label: 'gas', minutes: 10, source: 'estimated' as const },
    { label: 'pharmacy', minutes: 10, source: 'estimated' as const },
    { label: 'coffee', minutes: 25, source: 'user' as const },
  ];

  it('reports spare time when the deadline is met', () => {
    expect(checkFeasibility({ eta, deadline: new Date('2026-12-20T17:30:00Z'), stops })).toEqual({
      status: 'feasible',
      deadline: '2026-12-20T17:30:00.000Z',
      spareMinutes: 20,
    });
  });

  it('keeps the deadline and offers concrete alternatives when it cannot be met', () => {
    const r = checkFeasibility({ eta, deadline: new Date('2026-12-20T16:55:00Z'), stops });
    expect(r.status).toBe('infeasible');
    if (r.status !== 'infeasible') return;
    expect(r.deadline).toBe('2026-12-20T16:55:00.000Z'); // unchanged
    expect(r.shortByMinutes).toBe(15);
    expect(r.alternatives).toEqual([
      { kind: 'skip_stop', stopIndex: 2, label: 'coffee', savesStopMinutes: 25 },
      { kind: 'shorten_stops', savesStopMinutes: 30 },
      { kind: 'later_deadline', suggested: '2026-12-20T17:10:00.000Z' },
    ]);
  });

  it('only suggests a later deadline when no stop change is enough', () => {
    const r = checkFeasibility({ eta, deadline: new Date('2026-12-20T16:00:00Z'), stops: [] });
    expect(r).toMatchObject({ status: 'infeasible', shortByMinutes: 70 });
    if (r.status === 'infeasible')
      expect(r.alternatives.map((a) => a.kind)).toEqual(['later_deadline']);
  });

  it('has nothing to check without a deadline', () => {
    expect(checkFeasibility({ eta, deadline: null, stops })).toEqual({ status: 'no_deadline' });
  });
});

describe('geometry (DEC-30, DEC-44)', () => {
  it('decodes Google’s documented example polyline', () => {
    // From Google's "Encoded Polyline Algorithm Format" page.
    expect(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@')).toEqual([
      { lat: 38.5, lng: -120.2 },
      { lat: 40.7, lng: -120.95 },
      { lat: 43.252, lng: -126.453 },
    ]);
  });

  it('rejects a truncated polyline', () => {
    expect(() => decodePolyline('_p~iF~ps|U_')).toThrow();
  });

  it('measures great-circle distance', () => {
    // One degree of latitude is about 111.2 km.
    expect(haversineMeters({ lat: 47, lng: -52.7 }, { lat: 48, lng: -52.7 })).toBeCloseTo(
      111_195,
      -1,
    );
  });

  it('measures the distance from a position to the route line', () => {
    // A west–east route segment along latitude 47.56.
    const route = [
      { lat: 47.56, lng: -52.72 },
      { lat: 47.56, lng: -52.7 },
    ];
    // 0.0009° of latitude north of the line ≈ 100 m: off route (> 75 m).
    expect(distanceToRouteMeters({ lat: 47.5609, lng: -52.71 }, route)).toBeCloseTo(100, 0);
    // 0.0003° ≈ 33 m: still on route.
    expect(distanceToRouteMeters({ lat: 47.5603, lng: -52.71 }, route)).toBeLessThan(75);
    // Beyond the end of the segment: distance to the end point.
    const beyond = { lat: 47.56, lng: -52.69 };
    expect(distanceToRouteMeters(beyond, route)).toBeCloseTo(haversineMeters(beyond, route[1]!), 0);
  });
});

describe('routePosition', () => {
  it('gives the distance along the route to the closest point, and the distance off it', async () => {
    const { routePosition } = await import('../../src/domain/geo.js');
    // A straight line due north, about 11.1 km long.
    const line = [
      { lat: 47.5, lng: -52.7 },
      { lat: 47.6, lng: -52.7 },
    ];
    const pos = routePosition({ lat: 47.55, lng: -52.699 }, line);
    expect(pos.alongRouteMeters).toBeGreaterThan(5500);
    expect(pos.alongRouteMeters).toBeLessThan(5600);
    expect(pos.offRouteMeters).toBeGreaterThan(60);
    expect(pos.offRouteMeters).toBeLessThan(90);
  });
});
