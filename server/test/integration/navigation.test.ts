import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setModelAdapter } from '../../src/agent/index.js';
import { createApp } from '../../src/app.js';
import { env } from '../../src/config/env.js';
import { pool } from '../../src/db/pool.js';
import { setMapsProvider } from '../../src/integrations/maps/index.js';
import { ProviderError } from '../../src/integrations/maps/providerErrors.js';
import type { Waypoint } from '../../src/integrations/maps/types.js';
import { settled } from '../../src/modules/workflows/agentPlanningService.js';
import { FixtureMaps } from '../../eval/fixtureMaps.js';
import { clearAllTables } from '../helpers/db.js';
import { ScriptedModel, call, proposal, tools } from '../helpers/scriptedModel.js';

// CP7 live navigation over HTTP (FR-12, FR-13, FR-16, DEC-30, DEC-45).
// Real PostgreSQL; fixture maps draw straight routes through the real points;
// the clock is controlled (only Date is faked). Positions are labelled test data.

const ORIGIN = env.APP_ORIGIN;
const app = createApp({
  rateLimits: {
    loginPerIpHour: 1000,
    registerPerIpHour: 1000,
    aiPlanPerIpHour: 1000,
    aiPlanPerGuestDay: 1000,
  },
});

/** Fixture maps that can be told to fail the next route request. */
class NavMaps extends FixtureMaps {
  failNext = false;
  routeCalls: { origin: Waypoint; intermediates: Waypoint[]; destination: Waypoint }[] = [];
  override async computeRoute(input: {
    origin: Waypoint;
    intermediates: Waypoint[];
    destination: Waypoint;
  }) {
    this.routeCalls.push(input);
    if (this.failNext) {
      this.failNext = false;
      throw new ProviderError('google_maps', 'unavailable', 'TEST');
    }
    return super.computeRoute(input);
  }
}

// Test data: start in downtown St. John's; a gas stop (Irving, Kenmount Rd); Avalon Mall.
const START = { lat: 47.5615, lng: -52.7126 };
const GAS = { lat: 47.5589, lng: -52.7461 };
const AVALON_ID = 'ChIJfixture_avalon';
const GAS_ID = 'ChIJfixture_gas1';
const T0 = new Date('2026-12-21T15:00:00Z');
let maps: NavMaps;
let clock = T0.getTime();
const tick = (seconds: number) => {
  clock += seconds * 1000;
  vi.setSystemTime(clock);
};
/** A point `share` of the way from a to b, moved `northM` metres north. */
const between = (a: typeof START, b: typeof START, share: number, northM = 0) => ({
  lat: a.lat + (b.lat - a.lat) * share + northM / 111_195,
  lng: a.lng + (b.lng - a.lng) * share,
});

beforeEach(async () => {
  await clearAllTables();
  maps = new NavMaps();
  setMapsProvider(maps);
  clock = T0.getTime();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(clock);
});
afterEach(() => {
  vi.useRealTimers();
  setModelAdapter(null);
});
afterAll(async () => {
  setMapsProvider(null);
  await pool.end();
});

class Browser {
  cookies = new Map<string, string>();
  /** Starting a saved plan navigates a copy (R09): later calls follow the copy. */
  private navigated = new Map<string, string>();
  /** The id of the trip being navigated for a saved plan (for direct database checks). */
  active(id: string) {
    return this.navigated.get(id) ?? id;
  }
  private follow(path: string) {
    for (const [saved, copy] of this.navigated) path = path.replace(saved, copy);
    return path;
  }
  private header() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  private keep(res: request.Response) {
    const raw = (res.headers['set-cookie'] as unknown as string[] | undefined) ?? [];
    for (const c of raw) {
      const [pair] = c.split(';');
      const [name, value] = pair!.split('=');
      if (!value || /Expires=Thu, 01 Jan 1970/.test(c)) this.cookies.delete(name!);
      else this.cookies.set(name!, value);
    }
    return res;
  }
  async get(path: string) {
    return this.keep(await request(app).get(this.follow(path)).set('Cookie', this.header()));
  }
  async send(method: 'post', path: string, body?: object) {
    const r = request(app)
      [method](this.follow(path))
      .set('Cookie', this.header())
      .set('Origin', ORIGIN);
    return this.keep(await (body ? r.send(body) : r));
  }
  /** A confirmed manual trip: start → gas (10 min) → Avalon Mall. */
  async trip(): Promise<string> {
    await this.get('/api/session');
    const plan = await this.send('post', '/api/trips/plan/manual', {
      origin: { kind: 'current_location', ...START },
      destination: { placeId: AVALON_ID, label: 'avalon mall', displayName: 'Avalon Mall' },
      stops: [{ placeId: GAS_ID, label: 'gas', category: 'gas_station', durationMinutes: 10 }],
    });
    expect(plan.status).toBe(201);
    const saved = await this.send('post', '/api/trips', { workflowId: plan.body.workflowId });
    expect(saved.status).toBe(201);
    return saved.body.trip.id as string;
  }
  async start(id: string, at = START, accuracyM = 10) {
    const res = await this.send('post', `/api/trips/${id}/start`, {
      location: { ...at, accuracyM },
    });
    const copy = res.body.navigation?.tripId as string | undefined;
    if (copy && copy !== id) this.navigated.set(id, copy);
    return res;
  }
  async move(id: string, at: typeof START, accuracyM = 10) {
    const res = await this.send('post', `/api/trips/${id}/location`, { ...at, accuracyM });
    expect(res.status).toBe(200);
    return res.body.navigation;
  }
}

const samples = async (id: string) =>
  (
    await pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM location_samples WHERE trip_id = $1',
      [id],
    )
  ).rows[0]!.n;

describe('starting navigation from a saved trip', () => {
  it('recalculates the route from where the user is now, through the stops in order', async () => {
    const b = new Browser();
    const id = await b.trip();
    maps.routeCalls = [];
    tick(300); // the user leaves five minutes after confirming, from a slightly different spot
    const here = between(START, GAS, 0.1);
    const res = await b.start(id, here);
    expect(res.status).toBe(200);
    const nav = res.body.navigation;
    expect(maps.routeCalls).toHaveLength(1);
    expect(maps.routeCalls[0]).toEqual({
      origin: { location: here },
      intermediates: [{ placeId: GAS_ID }],
      destination: { placeId: AVALON_ID },
      avoidTolls: false,
      avoidHighways: false,
    });
    expect(nav.startedAt).toBe(new Date(clock).toISOString());
    expect(nav.next).toMatchObject({ seq: 1, label: 'gas', status: 'pending' });
    expect(nav.stops.map((s: { label: string }) => s.label)).toEqual(['gas', 'avalon mall']);
    // Fixture route: 2 legs × 360 s driving, plus the 10-minute stop.
    expect(nav.eta).toBe(new Date(clock + (720 + 600) * 1000).toISOString());
    expect(nav.notice).toBe('started');
    expect((await b.get(`/api/trips/${id}`)).body.trip.status).toBe('active');
  });

  it('needs a precise enough position, and a planned trip', async () => {
    const b = new Browser();
    const id = await b.trip();
    expect((await b.send('post', `/api/trips/${id}/start`)).status).toBe(400);
    const vague = await b.start(id, START, 500);
    expect(vague.status).toBe(422);
    expect(vague.body.error.code).toBe('location_inaccurate');
    expect((await b.get(`/api/trips/${id}`)).body.trip.status).toBe('planned');
    expect((await b.start(id)).status).toBe(200);
    expect((await b.start(id)).body.error.code).toBe('invalid_transition');
  });

  it('if the route cannot be calculated, the trip stays planned', async () => {
    const b = new Browser();
    const id = await b.trip();
    maps.failNext = true;
    const res = await b.start(id);
    expect(res.status).toBe(503);
    expect((await b.get(`/api/trips/${id}`)).body.trip.status).toBe('planned');
  });

  it('nobody else can start, follow or update the trip', async () => {
    const a = new Browser();
    const id = await a.trip();
    await a.start(id);
    const other = new Browser();
    await other.get('/api/session');
    expect((await other.get(`/api/trips/${id}/navigation`)).status).toBe(404);
    expect(
      (await other.send('post', `/api/trips/${id}/location`, { ...START, accuracyM: 5 })).status,
    ).toBe(404);
    expect((await other.start(id)).status).toBe(404);
  });
});

describe('location updates (DEC-30)', () => {
  it('refreshes the ETA on each update', async () => {
    const b = new Browser();
    const id = await b.trip();
    const first = (await b.start(id)).body.navigation;
    tick(15);
    const next = await b.move(id, between(START, GAS, 0.5));
    expect(next.notice).toBe('on_route');
    expect(next.remainingDistanceM).toBeLessThan(first.remainingDistanceM);
    expect(next.lastUpdateAt).toBe(new Date(clock).toISOString());
    expect(next.eta).not.toBe(first.eta);
  });

  it('one noisy update does not reroute; three off-route updates in a row do, keeping the stops', async () => {
    const b = new Browser();
    const id = await b.trip();
    await b.start(id);
    maps.routeCalls = [];
    tick(15);
    let nav = await b.move(id, between(START, GAS, 0.3, 200));
    expect(nav.offRoute).toMatchObject({ count: 1, needed: 3, thresholdM: 75 });
    tick(15);
    nav = await b.move(id, between(START, GAS, 0.35));
    expect(nav.offRoute.count).toBe(0);
    expect(maps.routeCalls).toHaveLength(0);

    for (let i = 0; i < 3; i++) {
      tick(15);
      nav = await b.move(id, between(START, GAS, 0.4, 200));
    }
    expect(nav.notice).toBe('rerouted');
    expect(nav.reroutes.count).toBe(1);
    expect(nav.offRoute.count).toBe(0);
    expect(maps.routeCalls).toEqual([
      {
        origin: { location: between(START, GAS, 0.4, 200) },
        intermediates: [{ placeId: GAS_ID }],
        destination: { placeId: AVALON_ID },
        avoidTolls: false,
        avoidHighways: false,
      },
    ]);
  });

  it('reroutes at most once a minute', async () => {
    const b = new Browser();
    const id = await b.trip();
    await b.start(id);
    maps.routeCalls = [];
    let nav;
    for (let i = 0; i < 3; i++) {
      tick(15);
      nav = await b.move(id, between(START, GAS, 0.2, 300));
    }
    expect(maps.routeCalls).toHaveLength(1);
    // Off the new route too, three times within the minute: waits.
    for (let i = 0; i < 3; i++) {
      tick(15);
      nav = await b.move(id, between(START, GAS, 0.25, 900));
    }
    expect(nav.notice).toBe('reroute_waiting');
    expect(maps.routeCalls).toHaveLength(1);
    tick(15); // 60 s after the first reroute
    nav = await b.move(id, between(START, GAS, 0.25, 900));
    expect(nav.notice).toBe('rerouted');
    expect(maps.routeCalls).toHaveLength(2);
    expect(nav.reroutes.count).toBe(2);
  });

  it('a failed reroute keeps the current route and says so', async () => {
    const b = new Browser();
    const id = await b.trip();
    const started = (await b.start(id)).body.navigation;
    maps.failNext = true;
    let nav;
    for (let i = 0; i < 3; i++) {
      tick(15);
      nav = await b.move(id, between(START, GAS, 0.3, 250));
    }
    expect(nav.notice).toBe('reroute_failed');
    expect(nav.route.encodedPolyline).toBe(started.route.encodedPolyline);
    expect(nav.reroutes.count).toBe(0);
  });

  it('imprecise and too-frequent updates are not used; only the last 3 positions are kept', async () => {
    const b = new Browser();
    const id = await b.trip();
    await b.start(id);
    tick(15);
    let nav = await b.move(id, between(START, GAS, 0.2, 400), 250);
    expect(nav.notice).toBe('inaccurate');
    expect(nav.accuracyM).toBe(250);
    expect(nav.offRoute.count).toBe(0);
    expect(await samples(b.active(id))).toBe(1);
    tick(2);
    await b.move(id, between(START, GAS, 0.21));
    tick(1);
    nav = await b.move(id, between(START, GAS, 0.22));
    expect(nav.notice).toBe('too_soon');
    for (let i = 0; i < 4; i++) {
      tick(15);
      await b.move(id, between(START, GAS, 0.3 + i * 0.1));
    }
    expect(await samples(b.active(id))).toBe(3);
  });
});

describe('stops along the way', () => {
  it('arrives at a stop, keeps the stop time in the ETA, and moves on when the user leaves', async () => {
    const b = new Browser();
    const id = await b.trip();
    await b.start(id);
    tick(15);
    let nav = await b.move(id, between(START, GAS, 0.995));
    expect(nav.notice).toBe('arrived_stop');
    expect(nav.next).toMatchObject({ seq: 1, status: 'arrived' });
    tick(240);
    nav = await b.move(id, between(START, GAS, 1, 120)); // in the car park
    expect(nav.offRoute.count).toBe(0);
    expect(nav.remainingStopS).toBe(360);
    tick(30);
    maps.routeCalls = [];
    nav = await b.move(id, between(GAS, { lat: 47.5607, lng: -52.7525 }, 0.5));
    expect(nav.notice).toBe('left_stop');
    expect(nav.next).toMatchObject({ seq: 2, kind: 'destination' });
    expect(nav.remainingStopS).toBe(0);

    // Off route after the stop: the new route goes straight to the destination.
    for (let i = 0; i < 3; i++) {
      tick(20);
      nav = await b.move(id, between(GAS, { lat: 47.5607, lng: -52.7525 }, 0.6, 300));
    }
    expect(maps.routeCalls.at(-1)?.intermediates).toEqual([]);
  });

  it('“Skip this stop” is the user’s choice: the route is recalculated without it', async () => {
    const b = new Browser();
    const id = await b.trip();
    await b.start(id);
    tick(15);
    await b.move(id, between(START, GAS, 0.3));
    maps.routeCalls = [];
    const res = await b.send('post', `/api/trips/${id}/stops/1/skip`);
    expect(res.status).toBe(200);
    expect(res.body.navigation.notice).toBe('stop_skipped');
    expect(res.body.navigation.next).toMatchObject({ seq: 2 });
    expect(maps.routeCalls).toHaveLength(1);
    expect(maps.routeCalls[0]!.intermediates).toEqual([]);
    // Only the stop being headed to can be skipped or marked done.
    expect((await b.send('post', `/api/trips/${id}/stops/1/done`)).status).toBe(409);
  });

  it('arriving at the destination does not end the trip by itself', async () => {
    const b = new Browser();
    const id = await b.trip();
    await b.start(id);
    tick(15);
    await b.send('post', `/api/trips/${id}/stops/1/done`);
    tick(15);
    const nav = await b.move(id, { lat: 47.5607, lng: -52.7524 });
    expect(nav.notice).toBe('arrived_destination');
    expect(nav.arrivedAtDestination).toBe(true);
    expect((await b.get(`/api/trips/${id}`)).body.trip.status).toBe('active');
  });
});

describe('after a refresh, and at the end (FR-13, FR-16, DEC-44)', () => {
  it('the active session is restored from the server', async () => {
    const b = new Browser();
    const id = await b.trip();
    await b.start(id);
    tick(15);
    const before = await b.move(id, between(START, GAS, 0.4));
    const restored = await b.get(`/api/trips/${id}/navigation`);
    expect(restored.status).toBe(200);
    expect(restored.body.navigation).toEqual(before);
  });

  it('ending keeps only the measured distance in history and deletes the navigation data', async () => {
    const b = new Browser();
    await b.get('/api/session');
    await b.send('post', '/api/auth/register', {
      email: 'nav@example.test',
      password: 'correct horse battery',
      saveTripHistory: true,
      savePreferences: false,
    });
    const id = await b.trip();
    await b.start(id);
    for (const share of [0.25, 0.5, 0.75]) {
      tick(15);
      await b.move(id, between(START, GAS, share));
    }
    const done = await b.send('post', `/api/trips/${id}/complete`);
    expect(done.body).toMatchObject({ kept: true, trip: { status: 'completed' } });
    const row = await pool.query(
      `SELECT measured_distance_m, distance_quality, route_data FROM trips WHERE id = $1`,
      [b.active(id)],
    );
    // Three quarters of ~2.5 km measured from the user's own updates.
    expect(row.rows[0].measured_distance_m).toBeGreaterThan(1500);
    expect(row.rows[0].distance_quality).toBe('approximate');
    expect(row.rows[0].route_data).toBeNull();
    expect(await samples(b.active(id))).toBe(0);
    const state = await pool.query('SELECT 1 FROM active_trip_state WHERE trip_id = $1', [
      b.active(id),
    ]);
    expect(state.rowCount).toBe(0);
    expect((await b.get(`/api/trips/${id}/navigation`)).status).toBe(409);
  });

  it('a guest’s cancelled trip is deleted, with everything it held', async () => {
    const b = new Browser();
    const id = await b.trip();
    await b.start(id);
    const res = await b.send('post', `/api/trips/${id}/cancel`);
    expect(res.body.kept).toBe(false);
    expect((await b.get(`/api/trips/${id}`)).status).toBe(404);
    expect(await samples(b.active(id))).toBe(0);
  });

  // Owner's final acceptance: "End trip" (complete) with history OFF, as a guest and signed in.
  // Every row of the navigated trip is gone; the saved plan it was started from stays (DEC-55).
  for (const who of ['guest', 'signed in, history OFF'] as const) {
    it(`ending a trip (${who}) deletes the trip, its stops, route state and positions`, async () => {
      const b = new Browser();
      await b.get('/api/session');
      if (who !== 'guest') {
        await b.send('post', '/api/auth/register', {
          email: 'nav-off@example.test',
          password: 'correct horse battery',
          saveTripHistory: false,
          savePreferences: false,
        });
      }
      const id = await b.trip();
      await b.start(id);
      for (const share of [0.25, 0.5]) {
        tick(15);
        await b.move(id, between(START, GAS, share));
      }
      const trip = b.active(id);
      expect(trip).not.toBe(id);
      expect(await samples(trip)).toBeGreaterThan(0);

      const done = await b.send('post', `/api/trips/${id}/complete`);
      expect(done.status).toBe(200);
      expect(done.body.kept).toBe(false);

      const count = async (sql: string, tripId = trip) =>
        (await pool.query<{ n: number }>(sql, [tripId])).rows[0]!.n;
      expect(await count('SELECT count(*)::int AS n FROM trips WHERE id = $1')).toBe(0);
      expect(await count('SELECT count(*)::int AS n FROM trip_stops WHERE trip_id = $1')).toBe(0);
      expect(
        await count('SELECT count(*)::int AS n FROM active_trip_state WHERE trip_id = $1'),
      ).toBe(0);
      expect(await samples(trip)).toBe(0);
      expect((await b.get(`/api/trips/${trip}`)).status).toBe(404);
      // The saved plan the trip was started from is not touched.
      expect(await count('SELECT count(*)::int AS n FROM trips WHERE id = $1', id)).toBe(1);
    });
  }
});

describe('deadlines after departure (DEC-45, FR-22)', () => {
  async function aiTrip(b: Browser, deadline: object) {
    await b.get('/api/session');
    setModelAdapter(
      new ScriptedModel([
        tools(call('geocode_place', { query: 'Avalon Mall', near: 'CURRENT_LOCATION' })),
        tools(call('save_trip', proposal({ deadline }))),
      ]),
    );
    const res = await b.send('post', '/api/trips/plan', {
      text: 'Take me to Avalon Mall, I need to be there in 40 minutes',
      timeZone: 'America/St_Johns',
      location: START,
    });
    await settled(res.body.workflowId);
    return res.body.workflowId as string;
  }
  /** "Start navigation" straight from the plan, without saving it (R09). */
  async function navigate(b: Browser, workflowId: string) {
    const res = await b.send('post', '/api/trips/navigate', {
      workflowId,
      location: { ...START, accuracyM: 10 },
    });
    expect(res.status).toBe(201);
    return res.body.navigation;
  }

  it('a relative window is fixed to the actual departure and does not move afterwards', async () => {
    const b = new Browser();
    const wf = await aiTrip(b, { kind: 'relative', minutes: 40, time: null, day: null });
    tick(600); // leaves ten minutes after planning
    const nav = await navigate(b, wf);
    const id = nav.tripId as string;
    const expected = new Date(clock + 40 * 60_000).toISOString();
    expect(nav.deadline).toMatchObject({ kind: 'relative', at: expected, status: 'on_time' });
    for (let i = 0; i < 3; i++) {
      tick(20);
      await b.move(id, between(START, { lat: 47.5607, lng: -52.7525 }, 0.3, 300));
    }
    const later = await b.get(`/api/trips/${id}/navigation`);
    expect(later.body.navigation.reroutes.count).toBe(1);
    expect(later.body.navigation.deadline.at).toBe(expected);
  });

  it('a clock deadline stays at the time the user said', async () => {
    const b = new Browser();
    // 15:00 UTC is 11:30 in St. John's; "by 12:30" is 16:00 UTC.
    const wf = await aiTrip(b, { kind: 'clock', minutes: null, time: '12:30', day: 'today' });
    tick(600);
    const nav = await navigate(b, wf);
    expect(nav.deadline).toMatchObject({ kind: 'clock', at: '2026-12-21T16:00:00.000Z' });
  });
});
