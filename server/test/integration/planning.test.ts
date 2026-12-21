import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { env } from '../../src/config/env.js';
import { pool } from '../../src/db/pool.js';
import { setMapsProvider } from '../../src/integrations/maps/index.js';
import { ProviderError } from '../../src/integrations/maps/providerErrors.js';
import { SESSION_COOKIE } from '../../src/modules/sessions/sessionPolicy.js';
import { clearAllTables, createUser } from '../helpers/db.js';
import { FakeMaps } from '../helpers/fakeMaps.js';

// Integration tests with a FAKE maps provider: they prove our API, validation,
// storage and ownership rules. They do not prove the live Google integration.

const ORIGIN = env.APP_ORIGIN;
let maps: FakeMaps;
const app = createApp();

beforeEach(async () => {
  await clearAllTables();
  maps = new FakeMaps();
  setMapsProvider(maps);
});
afterAll(async () => {
  setMapsProvider(null);
  await pool.end();
});

async function guestCookie(): Promise<string> {
  const res = await request(app).get('/api/session');
  const raw = res.headers['set-cookie'] as unknown as string[];
  return raw.find((c) => c.startsWith(`${SESSION_COOKIE}=`))!.split(';')[0]!;
}

const validPlan = {
  origin: { kind: 'current_location', lat: 47.5615, lng: -52.7126 },
  destination: { placeId: 'ChIJdestination01', label: 'signal hill', displayName: 'Signal Hill' },
  stops: [
    { placeId: 'ChIJcoffee000001', label: 'coffee', displayName: 'Coffee Co', category: 'coffee' },
    { placeId: 'ChIJgrocery00001', label: 'groceries', category: 'grocery', durationMinutes: 20 },
  ],
  avoidTolls: true,
};

const postPlan = (cookie: string, body: object = validPlan) =>
  request(app)
    .post('/api/trips/plan/manual')
    .set('Cookie', cookie)
    .set('Origin', ORIGIN)
    .send(body);

describe('GET /api/places/autocomplete', () => {
  it('returns suggestions through the server proxy, with coarse location bias', async () => {
    const cookie = await guestCookie();
    const res = await request(app)
      .get('/api/places/autocomplete')
      .query({ q: 'tim', lat: 47.561523, lng: -52.712687, sessionToken: crypto.randomUUID() })
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.suggestions[0]).toEqual({
      placeId: 'ChIJfakeplace01',
      mainText: 'tim Place',
      secondaryText: 'St. John’s, NL',
    });
    expect(maps.calls[0]!.input).toMatchObject({ bias: { lat: 47.56, lng: -52.71 } });
  });

  it('rejects too-short queries and half a coordinate without calling Google', async () => {
    const cookie = await guestCookie();
    for (const query of [{ q: 'a' }, { q: 'coffee', lat: 47.5 }, { q: 'x'.repeat(121) }]) {
      const res = await request(app)
        .get('/api/places/autocomplete')
        .query(query)
        .set('Cookie', cookie);
      expect(res.status).toBe(400);
    }
    expect(maps.calls).toHaveLength(0);
  });

  it('is rate limited per session', async () => {
    const limited = createApp({ rateLimits: { autocompletePerSessionHour: 2 } });
    const cookie = await guestCookie();
    const call = () =>
      request(limited).get('/api/places/autocomplete').query({ q: 'cafe' }).set('Cookie', cookie);
    expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(200);
    const third = await call();
    expect(third.status).toBe(429);
    expect(third.body.error.code).toBe('rate_limited');
    expect(maps.calls).toHaveLength(2);
  });
});

describe('POST /api/trips/plan/manual (manual planner)', () => {
  it('builds a plan with stops in the user’s order and backend totals', async () => {
    const cookie = await guestCookie();
    const res = await postPlan(cookie);
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('awaiting_confirmation');
    const plan = res.body.plan;

    // One route call, stops in the given order, preferences passed on.
    const routeCall = maps.calls.filter((c) => c.method === 'computeRoute');
    expect(routeCall).toHaveLength(1);
    expect(routeCall[0]!.input).toMatchObject({
      origin: { location: { lat: 47.5615, lng: -52.7126 } },
      intermediates: [{ placeId: 'ChIJcoffee000001' }, { placeId: 'ChIJgrocery00001' }],
      destination: { placeId: 'ChIJdestination01' },
      avoidTolls: true,
      avoidHighways: false,
    });

    expect(plan.points.map((p: { kind: string; label: string }) => `${p.kind}:${p.label}`)).toEqual(
      ['origin:Current location', 'stop:coffee', 'stop:groceries', 'destination:signal hill'],
    );
    // Coffee uses the rules table (estimate); groceries uses the user's own 20 minutes.
    expect(plan.points[1]).toMatchObject({ durationMinutes: 10, durationSource: 'estimated' });
    expect(plan.points[2]).toMatchObject({ durationMinutes: 20, durationSource: 'user' });
    expect(plan.legs).toHaveLength(3);
    expect(plan.totals).toMatchObject({
      distanceMeters: 6000,
      drivingSeconds: 720,
      stopMinutes: 30,
    });
    expect(
      new Date(plan.totals.eta).getTime() - new Date(plan.totals.departureTime).getTime(),
    ).toBe((720 + 30 * 60) * 1000);
    expect(plan.trafficAware).toBe(true);
  });

  it('discloses when traffic-aware routing was not available', async () => {
    maps.trafficAware = false;
    const res = await postPlan(await guestCookie());
    expect(res.body.plan.trafficAware).toBe(false);
  });

  it('rejects more than 5 stops, bad place IDs, bad coordinates and unknown fields', async () => {
    const cookie = await guestCookie();
    const stop = { placeId: 'ChIJcoffee000001', label: 'coffee' };
    const bad = [
      { ...validPlan, stops: Array(6).fill(stop) },
      { ...validPlan, destination: { placeId: 'not valid!', label: 'x' } },
      { ...validPlan, origin: { kind: 'current_location', lat: 123, lng: 0 } },
      { ...validPlan, destination: { ...validPlan.destination, label: '' } },
      { ...validPlan, destination: { ...validPlan.destination, label: 'bad\u0007label' } },
      { ...validPlan, extra: 'field' },
      { ...validPlan, stops: [{ ...stop, durationMinutes: 500 }] },
    ];
    for (const body of bad) {
      const res = await postPlan(cookie, body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('invalid_request');
    }
    expect(maps.calls).toHaveLength(0);
  });

  it('gives a clear message when Google cannot find a place or is down', async () => {
    const cookie = await guestCookie();
    maps.routeError = new ProviderError('google_maps', 'not_found', 'INVALID_ARGUMENT');
    let res = await postPlan(cookie);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('place_not_found');

    maps.routeError = new ProviderError('google_maps', 'timeout');
    res = await postPlan(cookie);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('maps_unavailable');
  });

  it('refuses requests from another site (CSRF) and non-JSON bodies', async () => {
    const cookie = await guestCookie();
    let res = await request(app)
      .post('/api/trips/plan/manual')
      .set('Cookie', cookie)
      .set('Origin', 'https://evil.example')
      .send(validPlan);
    expect(res.status).toBe(403);
    res = await request(app).post('/api/trips/plan/manual').set('Cookie', cookie).send(validPlan);
    expect(res.status).toBe(403); // no Origin header
    res = await request(app)
      .post('/api/trips/plan/manual')
      .set('Cookie', cookie)
      .set('Origin', ORIGIN)
      .set('Content-Type', 'text/plain')
      .send('hello');
    expect(res.status).toBe(415);
    expect(maps.calls).toHaveLength(0);
  });

  it('keeps only the latest unconfirmed manual plan per session', async () => {
    const cookie = await guestCookie();
    await postPlan(cookie);
    await postPlan(cookie);
    const { rows } = await pool.query(
      `SELECT count(*)::int n FROM workflow_states WHERE workflow_type = 'manual_planning'`,
    );
    expect(rows[0].n).toBe(1);
  });
});

describe('POST /api/trips (confirm) and GET /api/trips', () => {
  it('creates the trip only on confirmation, once, with user labels for history', async () => {
    const cookie = await guestCookie();
    const planned = await postPlan(cookie);
    expect((await pool.query('SELECT count(*)::int n FROM trips')).rows[0].n).toBe(0);

    const confirm = () =>
      request(app)
        .post('/api/trips')
        .set('Cookie', cookie)
        .set('Origin', ORIGIN)
        .send({ workflowId: planned.body.workflowId });
    const first = await confirm();
    expect(first.status).toBe(201);
    const trip = first.body.trip;
    expect(trip).toMatchObject({
      status: 'planned',
      retainInHistory: false,
      originLabel: 'Current location',
      destinationLabel: 'signal hill',
      plannedStopMinutes: 30,
      options: { avoidTolls: true, avoidHighways: false },
    });
    expect(trip.stops.map((s: { type: string }) => s.type)).toEqual([
      'origin',
      'waypoint',
      'waypoint',
      'destination',
    ]);
    // A saved plan keeps only the place ID and the user's label (DEC-46 revised): Google's
    // name is fetched when the plan is shown (CP8-UAT-09); the fake maps name it here.
    expect(trip.stops[3]).toMatchObject({
      label: 'signal hill',
      labelSource: 'typed',
      displayName: null,
      placeId: 'ChIJdestination01',
    });
    const shown = await request(app).get(`/api/trips/${trip.id}`).set('Cookie', cookie);
    expect(shown.body.trip.stops[3].displayName).toBe('Name of ChIJdestination01');
    // Saved for later from "my current location": no route and no position are kept (R09);
    // the route is calculated from wherever the user starts.
    expect(trip).toMatchObject({ savedPlan: true, plan: null });

    // Confirming again returns the same trip, no duplicate (idempotent).
    const second = await confirm();
    expect(second.status).toBe(200);
    expect(second.body.trip.id).toBe(trip.id);
    expect((await pool.query('SELECT count(*)::int n FROM trips')).rows[0].n).toBe(1);

    // A saved plan keeps no coordinates at all.
    const coords = await pool.query(
      'SELECT stop_type FROM trip_stops WHERE latitude IS NOT NULL AND trip_id = $1',
      [trip.id],
    );
    expect(coords.rows).toEqual([]);

    // Reloading in the same session keeps the trip (FR-01).
    const list = await request(app).get('/api/trips').set('Cookie', cookie);
    expect(list.body.trips.map((t: { id: string }) => t.id)).toEqual([trip.id]);
    expect(list.body.trips[0].plan).toBeUndefined();
    const one = await request(app).get(`/api/trips/${trip.id}`).set('Cookie', cookie);
    expect(one.status).toBe(200);
  });

  it("hides one session's plans and trips from another (404)", async () => {
    const alice = await guestCookie();
    const bob = await guestCookie();
    const planned = await postPlan(alice);

    const steal = await request(app)
      .post('/api/trips')
      .set('Cookie', bob)
      .set('Origin', ORIGIN)
      .send({ workflowId: planned.body.workflowId });
    expect(steal.status).toBe(404);

    const confirmed = await request(app)
      .post('/api/trips')
      .set('Cookie', alice)
      .set('Origin', ORIGIN)
      .send({ workflowId: planned.body.workflowId });
    const tripId = confirmed.body.trip.id;
    expect((await request(app).get(`/api/trips/${tripId}`).set('Cookie', bob)).status).toBe(404);
    expect((await request(app).get('/api/trips').set('Cookie', bob)).body.trips).toEqual([]);
    expect((await request(app).get('/api/trips/not-a-uuid').set('Cookie', alice)).status).toBe(404);
  });

  it('places a registered user’s trip in history only when history is ON (DEC-33)', async () => {
    const userId = await createUser();
    const token = 'registered-user-token-for-test';
    const { createHash } = await import('node:crypto');
    await pool.query(
      `INSERT INTO sessions (user_id, token_hash, session_type, expires_at)
       VALUES ($1, $2, 'authenticated', now() + interval '7 days')`,
      [userId, createHash('sha256').update(token).digest('hex')],
    );
    const cookie = `${SESSION_COOKIE}=${token}`;
    const confirmNew = async () => {
      const planned = await postPlan(cookie);
      const res = await request(app)
        .post('/api/trips')
        .set('Cookie', cookie)
        .set('Origin', ORIGIN)
        .send({ workflowId: planned.body.workflowId });
      return pool.query(
        'SELECT user_id, session_id, ephemeral_session_id, retain_in_history FROM trips WHERE id = $1',
        [res.body.trip.id],
      );
    };

    // No privacy row yet → defaults OFF. A saved plan still belongs to the account, not
    // to this sign-in session (DEC-46 revised, CP8-UAT-08).
    let row = (await confirmNew()).rows[0];
    expect(row).toMatchObject({ user_id: userId, retain_in_history: false });
    expect(row.ephemeral_session_id).toBeNull();

    await pool.query(
      'INSERT INTO privacy_settings (user_id, save_trip_history) VALUES ($1, true)',
      [userId],
    );
    row = (await confirmNew()).rows[0];
    expect(row).toMatchObject({
      user_id: userId,
      retain_in_history: true,
      ephemeral_session_id: null,
    });
  });

  it('rejects a malformed confirmation', async () => {
    const cookie = await guestCookie();
    const res = await request(app)
      .post('/api/trips')
      .set('Cookie', cookie)
      .set('Origin', ORIGIN)
      .send({ workflowId: 'abc' });
    expect(res.status).toBe(400);
  });
});

describe('GET /api/places/:placeId/area (UAT-001)', () => {
  it('returns only a rounded (about 1 km) area for ranking suggestions', async () => {
    const cookie = await guestCookie();
    const token = crypto.randomUUID();
    const res = await request(app)
      .get('/api/places/ChIJfakeplace01/area')
      .query({ sessionToken: token })
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ area: { lat: 47.57, lng: -52.71 } });
    expect(maps.calls[0]).toEqual({
      method: 'placeArea',
      input: { placeId: 'ChIJfakeplace01', sessionToken: token },
    });
  });

  it('rejects malformed place IDs without calling Google', async () => {
    const cookie = await guestCookie();
    const res = await request(app).get('/api/places/bad!id/area').set('Cookie', cookie);
    expect(res.status).toBe(400);
    expect(maps.calls).toHaveLength(0);
  });
});
