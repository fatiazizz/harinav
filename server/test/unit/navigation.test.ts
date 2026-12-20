import { describe, expect, it } from 'vitest';
import {
  NAV,
  assessUpdate,
  deadlineStatus,
  lineLengthMeters,
  measureStep,
  navigationDeadline,
  navigationEta,
  type NavStop,
} from '../../src/domain/navigation.js';

// Test data: a straight east–west route of about 3 km in St. John's, NL.
// 0.001° of latitude ≈ 111 m; 0.001° of longitude here ≈ 75 m.
const A = { lat: 47.5615, lng: -52.7126 };
const B = { lat: 47.5615, lng: -52.7526 };
const ROUTE = [A, B];
const T0 = new Date('2026-12-21T15:00:00Z');
const at = (s: number) => new Date(T0.getTime() + s * 1000);
const onRoute = (lng: number) => ({ lat: A.lat, lng });
const north = (lng: number, metres: number) => ({ lat: A.lat + metres / 111_195, lng });

const stops = (over: Partial<NavStop>[] = []): NavStop[] => [
  {
    seq: 1,
    kind: 'stop',
    location: onRoute(-52.7326),
    minutes: 10,
    status: 'pending',
    arrivedAt: null,
    ...over[0],
  },
  {
    seq: 2,
    kind: 'destination',
    location: B,
    minutes: 0,
    status: 'pending',
    arrivedAt: null,
    ...over[1],
  },
];

const assess = (
  point: { lat: number; lng: number },
  opts: { count?: number; last?: Date | null; accuracyM?: number; s?: NavStop[]; t?: Date } = {},
) =>
  assessUpdate({
    route: ROUTE,
    stops: opts.s ?? stops(),
    counters: { offRouteCount: opts.count ?? 0, lastRerouteAt: opts.last ?? null },
    sample: { point, accuracyM: opts.accuracyM ?? 10, at: opts.t ?? at(0) },
  });

describe('off-route detection (DEC-30, FR-12)', () => {
  it('on the route: not off route, and the counter resets', () => {
    const r = assess(onRoute(-52.72), { count: 2 });
    expect(r).toMatchObject({ valid: true, offRouteCount: 0, reroute: 'no' });
  });

  it('70 m away is still on the route; 80 m away counts as off route', () => {
    expect(assess(north(-52.72, 70))).toMatchObject({ offRouteCount: 0 });
    expect(assess(north(-52.72, 80))).toMatchObject({ offRouteCount: 1, reroute: 'no' });
  });

  it('one noisy update does not reroute; three in a row do', () => {
    const p = north(-52.72, 200);
    expect(assess(p, { count: 0 })).toMatchObject({ offRouteCount: 1, reroute: 'no' });
    expect(assess(p, { count: 1 })).toMatchObject({ offRouteCount: 2, reroute: 'no' });
    expect(assess(p, { count: 2 })).toMatchObject({ offRouteCount: 3, reroute: 'due' });
  });

  it('a second reroute within 60 s waits; after 60 s it is due again', () => {
    const p = north(-52.72, 200);
    expect(assess(p, { count: 5, last: at(0), t: at(45) })).toMatchObject({ reroute: 'waiting' });
    expect(assess(p, { count: 5, last: at(0), t: at(60) })).toMatchObject({ reroute: 'due' });
  });

  it('an update less precise than ±100 m is not used at all', () => {
    expect(assess(north(-52.72, 500), { accuracyM: 150, count: 2 })).toEqual({
      valid: false,
      reason: 'inaccurate',
    });
    expect(assess(onRoute(-52.72), { accuracyM: NaN })).toMatchObject({ valid: false });
  });

  it('reports the distance travelled along the route', () => {
    const r = assess(onRoute(-52.7226));
    if (!r.valid) throw new Error('invalid');
    expect(r.alongMeters).toBeGreaterThan(740);
    expect(r.alongMeters).toBeLessThan(770);
  });
});

describe('arriving at and leaving stops', () => {
  it('within 75 m of the next stop: arrived', () => {
    expect(assess(north(-52.7326, 50)).valid && assess(north(-52.7326, 50))).toMatchObject({
      stopChange: { seq: 1, status: 'arrived' },
    });
  });

  it('a car park more than 75 m from the road never counts as off route while at the stop', () => {
    const atStop = stops([{ status: 'arrived', arrivedAt: at(0) }]);
    expect(assess(north(-52.7326, 120), { s: atStop, count: 2 })).toMatchObject({
      offRouteCount: 0,
      reroute: 'no',
      stopChange: null,
    });
  });

  it('more than 150 m from a stop the user had reached: left it, heading to the next', () => {
    const atStop = stops([{ status: 'arrived', arrivedAt: at(0) }]);
    expect(assess(onRoute(-52.7126 - 0.0035), { s: atStop })).toMatchObject({
      stopChange: { seq: 1, status: 'completed' },
    });
  });

  it('the destination is never left automatically: the user ends the trip', () => {
    const done = stops([{ status: 'completed' }, { status: 'arrived', arrivedAt: at(0) }]);
    expect(assess(onRoute(-52.73), { s: done })).toMatchObject({ stopChange: null });
  });
});

describe('ETA during navigation (FR-12, FR-20)', () => {
  const length = lineLengthMeters(ROUTE);

  it('the route length is measured from the line itself', () => {
    expect(length).toBeGreaterThan(2950);
    expect(length).toBeLessThan(3050);
  });

  it('driving time scales with the share of the route ahead, plus stop time to come', () => {
    const e = navigationEta({
      routeDurationS: 600,
      routeLengthM: length,
      alongMeters: length / 2,
      stops: stops(),
      now: T0,
    });
    expect(e.remainingDrivingS).toBe(300);
    expect(e.remainingStopS).toBe(600);
    expect(e.eta.toISOString()).toBe(at(900).toISOString());
  });

  it('at a stop, only what is left of its planned time counts', () => {
    const e = navigationEta({
      routeDurationS: 600,
      routeLengthM: length,
      alongMeters: length / 2,
      stops: stops([{ status: 'arrived', arrivedAt: at(-240) }]),
      now: T0,
    });
    expect(e.remainingStopS).toBe(360);
    const over = navigationEta({
      routeDurationS: 600,
      routeLengthM: length,
      alongMeters: length / 2,
      stops: stops([{ status: 'arrived', arrivedAt: at(-900) }]),
      now: T0,
    });
    expect(over.remainingStopS).toBe(0);
  });

  it('skipped and completed stops add no time', () => {
    const e = navigationEta({
      routeDurationS: 600,
      routeLengthM: length,
      alongMeters: 0,
      stops: stops([{ status: 'skipped' }]),
      now: T0,
    });
    expect(e.remainingStopS).toBe(0);
    expect(e.remainingDistanceM).toBe(Math.round(length));
  });
});

describe('deadlines after departure (DEC-45)', () => {
  const started = new Date('2026-12-21T15:10:00Z');

  it('a relative window is fixed to the actual departure', () => {
    expect(navigationDeadline({ kind: 'relative', minutes: 40 }, null, started)).toEqual({
      kind: 'relative',
      at: new Date('2026-12-21T15:50:00Z'),
    });
  });

  it('a trip-length limit is counted from the actual departure', () => {
    expect(navigationDeadline({ kind: 'duration', minutes: 30 }, null, started)?.at).toEqual(
      new Date('2026-12-21T15:40:00Z'),
    );
  });

  it('a clock deadline keeps the instant the plan resolved', () => {
    expect(
      navigationDeadline(
        { kind: 'clock', time: '17:30', day: 'today' },
        '2026-12-21T21:00:00.000Z',
        started,
      )?.at,
    ).toEqual(new Date('2026-12-21T21:00:00.000Z'));
  });

  it('no deadline → none', () => {
    expect(navigationDeadline(null, null, started)).toBeNull();
  });

  it('on time, at risk (under 5 min spare) or late', () => {
    const d = new Date('2026-12-21T16:00:00Z');
    expect(deadlineStatus(new Date('2026-12-21T15:50:00Z'), d)).toEqual({
      status: 'on_time',
      minutes: 10,
    });
    expect(deadlineStatus(new Date('2026-12-21T15:57:00Z'), d)).toEqual({
      status: 'at_risk',
      minutes: 3,
    });
    expect(deadlineStatus(new Date('2026-12-21T16:04:30Z'), d)).toEqual({
      status: 'late',
      minutes: 5,
    });
  });
});

describe('the trip’s own distance measurement (DEC-44)', () => {
  it('adds the distance between updates', () => {
    const r = measureStep({ point: A, at: at(0) }, { point: onRoute(-52.7226), at: at(15) });
    expect(r.gap).toBe(false);
    expect(r.addM).toBeGreaterThan(740);
  });

  it('a long silence or an impossible jump is a gap, not distance', () => {
    expect(
      measureStep({ point: A, at: at(0) }, { point: B, at: at(NAV.MEASURE_MAX_GAP_MS / 1000 + 1) }),
    ).toEqual({
      addM: 0,
      gap: true,
    });
    expect(measureStep({ point: A, at: at(0) }, { point: B, at: at(10) })).toEqual({
      addM: 0,
      gap: true,
    });
  });

  it('the first update has nothing to measure from', () => {
    expect(measureStep(null, { point: A, at: T0 })).toEqual({ addM: 0, gap: false });
  });
});
