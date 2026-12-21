import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { pool } from '../../src/db/pool.js';
import { setMapsProvider } from '../../src/integrations/maps/index.js';
import { ProviderError } from '../../src/integrations/maps/providerErrors.js';
import { runCleanup } from '../../src/jobs/cleanup.js';
import { Browser } from '../helpers/browser.js';
import { clearAllTables } from '../helpers/db.js';
import { FakeMaps } from '../helpers/fakeMaps.js';

// CP7 review: R09 (navigate without saving), E04 (trip names), E01 (plan again),
// R02 (manual deadlines). FAKE maps provider; real PostgreSQL (harinav_test).

const app = createApp({ rateLimits: { loginPerIpHour: 1000, registerPerIpHour: 1000 } });
const HERE = { lat: 47.5615, lng: -52.7126, accuracyM: 10 };
let maps: FakeMaps;

beforeEach(async () => {
  await clearAllTables();
  maps = new FakeMaps();
  setMapsProvider(maps);
});
afterAll(async () => {
  setMapsProvider(null);
  await pool.end();
});

const count = async (where = 'true') =>
  (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM trips WHERE ${where}`)).rows[0]!
    .n;

async function plan(b: Browser, over: Record<string, unknown> = {}, origin?: object) {
  const res = await b.send('post', '/api/trips/plan/manual', {
    origin: origin ?? { kind: 'current_location', lat: HERE.lat, lng: HERE.lng },
    destination: { placeId: 'ChIJdestination01', label: 'beach', displayName: 'Beach' },
    stops: [{ placeId: 'ChIJcoffee000001', label: 'coffee', category: 'coffee' }],
    timeZone: 'America/St_Johns',
    ...over,
  });
  expect(res.status).toBe(201);
  return res.body as { workflowId: string; plan: Record<string, unknown> };
}
const PLACE_ORIGIN = { kind: 'place', placeId: 'ChIJorigin000001', label: 'work' };

describe('R09: starting navigation is not saving a trip', () => {
  it('"Start navigation" needs no saved plan, and nothing reusable is created', async () => {
    const b = new Browser(app);
    await b.get('/api/session');
    const p = await plan(b);
    const nav = await b.send('post', '/api/trips/navigate', {
      workflowId: p.workflowId,
      location: HERE,
    });
    expect(nav.status).toBe(201);
    const trip = (await b.get(`/api/trips/${nav.body.navigation.tripId}`)).body.trip;
    expect(trip).toMatchObject({ status: 'active', savedPlan: false });
    expect(await count('saved_plan')).toBe(0);
    // A repeated click returns the same navigation, never a second trip.
    const again = await b.send('post', '/api/trips/navigate', {
      workflowId: p.workflowId,
      location: HERE,
    });
    expect(again.body.navigation.tripId).toBe(trip.id);
    expect(await count()).toBe(1);
  });

  it('if navigation cannot start, nothing is left behind and the plan can be used again', async () => {
    const b = new Browser(app);
    await b.get('/api/session');
    const p = await plan(b);
    const vague = await b.send('post', '/api/trips/navigate', {
      workflowId: p.workflowId,
      location: { ...HERE, accuracyM: 500 },
    });
    expect(vague.status).toBe(422);
    expect(await count()).toBe(0);
    maps.routeError = new ProviderError('google_maps', 'unavailable');
    const down = await b.send('post', '/api/trips/navigate', {
      workflowId: p.workflowId,
      location: HERE,
    });
    expect(down.status).toBe(503);
    expect(await count()).toBe(0);
    const ok = await b.send('post', '/api/trips/navigate', {
      workflowId: p.workflowId,
      location: HERE,
    });
    expect(ok.status).toBe(201);
  });

  it('ending an unsaved navigation follows the history setting (OFF: gone)', async () => {
    const b = new Browser(app);
    await b.register('r09@example.test');
    const p = await plan(b);
    const id = (
      await b.send('post', '/api/trips/navigate', { workflowId: p.workflowId, location: HERE })
    ).body.navigation.tripId;
    const end = await b.send('post', `/api/trips/${id}/complete`);
    expect(end.body.kept).toBe(false);
    expect(await count()).toBe(0);
  });

  it('a saved plan stays reusable: starting it navigates a copy; its history follows the setting', async () => {
    const b = new Browser(app);
    await b.register('r09b@example.test', { saveTripHistory: true, savePreferences: false });
    const p = await plan(b, {}, PLACE_ORIGIN);
    const saved = (
      await b.send('post', '/api/trips', { workflowId: p.workflowId, name: 'Morning run' })
    ).body.trip;
    expect(saved).toMatchObject({ savedPlan: true, status: 'planned', title: 'Morning run' });
    const nav = (await b.send('post', `/api/trips/${saved.id}/start`, { location: HERE })).body
      .navigation;
    expect(nav.tripId).not.toBe(saved.id);
    // The saved plan is unchanged and can be started again later.
    expect((await b.get(`/api/trips/${saved.id}`)).body.trip).toMatchObject({
      status: 'planned',
      savedPlan: true,
    });
    await b.send('post', `/api/trips/${nav.tripId}/complete`);
    const list = (await b.get('/api/trips')).body.trips as {
      id: string;
      status: string;
      savedPlan: boolean;
    }[];
    expect(list.map((t) => [t.status, t.savedPlan]).sort()).toEqual([
      ['completed', false],
      ['planned', true],
    ]);
  });

  it('a plan saved from "my current location" keeps no position and no route', async () => {
    const b = new Browser(app);
    await b.get('/api/session');
    const p = await plan(b);
    const saved = (await b.send('post', '/api/trips', { workflowId: p.workflowId })).body.trip;
    expect(saved.plan).toBeNull();
    const coords = await pool.query('SELECT 1 FROM trip_stops WHERE latitude IS NOT NULL');
    expect(coords.rowCount).toBe(0);
    // It can still be navigated: the route is calculated from where the user is.
    const nav = await b.send('post', `/api/trips/${saved.id}/start`, { location: HERE });
    expect(nav.status).toBe(200);
    expect(nav.body.navigation.stops.map((s: { label: string }) => s.label)).toEqual([
      'coffee',
      'beach',
    ]);
  });

  it('a saved plan never keeps a deadline (deadlines belong to one day)', async () => {
    const b = new Browser(app);
    await b.get('/api/session');
    const p = await plan(b, { deadline: { kind: 'relative', minutes: 120 } }, PLACE_ORIGIN);
    const saved = (await b.send('post', '/api/trips', { workflowId: p.workflowId })).body.trip;
    const nav = (await b.send('post', `/api/trips/${saved.id}/start`, { location: HERE })).body
      .navigation;
    expect(nav.deadline).toBeNull();
  });
});

describe('E04: custom trip names', () => {
  it('saves with or without a name, renames, clears; nothing else changes and no Google call', async () => {
    const b = new Browser(app);
    await b.register('e04@example.test', { saveTripHistory: true, savePreferences: false });
    const p = await plan(b, {}, PLACE_ORIGIN);
    const t = (await b.send('post', '/api/trips', { workflowId: p.workflowId })).body.trip;
    expect(t).toMatchObject({ customName: null, title: 'work → beach' });
    const before = await pool.query('SELECT * FROM trips WHERE id = $1', [t.id]);
    const callsBefore = maps.calls.length;

    const renamed = await b.send('patch', `/api/trips/${t.id}`, {
      customName: '  Weekend beach trip ',
    });
    expect(renamed.body.trip).toMatchObject({
      customName: 'Weekend beach trip',
      title: 'Weekend beach trip',
    });
    const after = await pool.query('SELECT * FROM trips WHERE id = $1', [t.id]);
    const { custom_name: _a, ...restBefore } = before.rows[0];
    const { custom_name: _b, ...restAfter } = after.rows[0];
    expect(restAfter).toEqual(restBefore);
    expect(maps.calls.length).toBe(callsBefore);

    // Persists across sign-out and sign-in.
    await b.send('post', '/api/auth/logout');
    await b.login('e04@example.test');
    expect((await b.get(`/api/trips/${t.id}`)).body.trip.customName).toBe('Weekend beach trip');

    const cleared = await b.send('patch', `/api/trips/${t.id}`, { customName: null });
    expect(cleared.body.trip.title).toBe('work → beach');
  });

  it('renames a completed history record', async () => {
    const b = new Browser(app);
    await b.register('e04b@example.test', { saveTripHistory: true, savePreferences: false });
    const p = await plan(b);
    const id = (
      await b.send('post', '/api/trips/navigate', { workflowId: p.workflowId, location: HERE })
    ).body.navigation.tripId;
    await b.send('post', `/api/trips/${id}/complete`);
    const r = await b.send('patch', `/api/trips/${id}`, { customName: 'Coffee and beach' });
    expect(r.body.trip).toMatchObject({ status: 'completed', customName: 'Coffee and beach' });
  });

  it('refuses empty, too long and unsafe names, and other people\u2019s trips', async () => {
    const b = new Browser(app);
    await b.get('/api/session');
    const p = await plan(b);
    const t = (await b.send('post', '/api/trips', { workflowId: p.workflowId })).body.trip;
    for (const customName of ['   ', 'x'.repeat(61), 'a\u0000b', '<script>', 'line\nbreak']) {
      expect((await b.send('patch', `/api/trips/${t.id}`, { customName })).status).toBe(400);
    }
    const other = new Browser(app);
    await other.get('/api/session');
    expect((await other.send('patch', `/api/trips/${t.id}`, { customName: 'mine' })).status).toBe(
      404,
    );
    expect((await b.get(`/api/trips/${t.id}`)).body.trip.customName).toBeNull();
  });
});

describe('E01: plan this trip again', () => {
  it('gives an editable draft of places, labels, order, times and name; no route, position or deadline', async () => {
    const b = new Browser(app);
    await b.register('e01@example.test', { saveTripHistory: true, savePreferences: false });
    const p = await plan(b, {
      stops: [
        { placeId: 'ChIJcoffee000001', label: 'coffee', category: 'coffee', durationMinutes: 12 },
        { placeId: 'ChIJgas000000001', label: 'gas', category: 'gas_station' },
      ],
      deadline: { kind: 'relative', minutes: 120 },
    });
    const id = (
      await b.send('post', '/api/trips/navigate', { workflowId: p.workflowId, location: HERE })
    ).body.navigation.tripId;
    await b.send('patch', `/api/trips/${id}`, { customName: 'Errands' });
    await b.send('post', `/api/trips/${id}/complete`);
    const before = (await b.get(`/api/trips/${id}`)).body.trip;
    const calls = maps.calls.length;

    const draft = (await b.get(`/api/trips/${id}/replan`)).body.draft;
    expect(draft).toEqual({
      origin: { kind: 'current' },
      // The places' current names are fetched now (CP8-UAT-09); the label keeps what the
      // user typed and says so, so a search fragment is never shown as the name.
      destination: {
        placeId: 'ChIJdestination01',
        label: 'beach',
        labelSource: 'typed',
        displayName: 'Name of ChIJdestination01',
        secondaryText: 'St. John’s, NL',
      },
      stops: [
        {
          placeId: 'ChIJcoffee000001',
          label: 'coffee',
          labelSource: 'typed',
          displayName: 'Name of ChIJcoffee000001',
          secondaryText: 'St. John’s, NL',
          category: 'coffee',
          minutes: 12,
        },
        {
          placeId: 'ChIJgas000000001',
          label: 'gas',
          labelSource: 'typed',
          displayName: 'Name of ChIJgas000000001',
          secondaryText: 'St. John’s, NL',
          category: 'gas_station',
          minutes: null,
        },
      ],
      avoidTolls: false,
      avoidHighways: false,
      name: 'Errands',
    });
    expect(JSON.stringify(draft)).not.toMatch(/lat|lng|polyline|deadline/);
    // Read only: only name look-ups (no route), the record is unchanged, nothing new is
    // created or started.
    expect(maps.calls.slice(calls).every((c) => c.method === 'placeName')).toBe(true);
    expect((await b.get(`/api/trips/${id}`)).body.trip).toEqual(before);
    expect(await count()).toBe(1);
  });

  it('another account cannot read the draft', async () => {
    const b = new Browser(app);
    await b.get('/api/session');
    const t = (await b.send('post', '/api/trips', { workflowId: (await plan(b)).workflowId })).body
      .trip;
    const other = new Browser(app);
    await other.get('/api/session');
    expect((await other.get(`/api/trips/${t.id}/replan`)).status).toBe(404);
  });
});

describe('R02: deadlines in the manual planner', () => {
  it('checks a deadline with the same rules as the AI planner, and refuses a missed one', async () => {
    const b = new Browser(app);
    await b.get('/api/session');
    // Fake route: 2 legs × 240 s + a 10-minute coffee stop ≈ 18 min.
    const ok = await plan(b, { deadline: { kind: 'relative', minutes: 60 } });
    expect(ok.plan).toMatchObject({
      deadline: { kind: 'relative', minutes: 60 },
      feasibility: { status: 'feasible' },
    });
    const late = await plan(b, { deadline: { kind: 'relative', minutes: 5 } });
    expect(late.plan).toMatchObject({ feasibility: { status: 'infeasible' } });
    for (const path of ['/api/trips', '/api/trips/navigate']) {
      const r = await b.send('post', path, { workflowId: late.workflowId, location: HERE });
      expect(r.body.error?.code ?? r.status).not.toBe(201);
    }
    expect(await count()).toBe(0);
  });

  it('a clock time that has passed is refused clearly', async () => {
    const b = new Browser(app);
    await b.get('/api/session');
    const res = await b.send('post', '/api/trips/plan/manual', {
      origin: { kind: 'current_location', lat: HERE.lat, lng: HERE.lng },
      destination: { placeId: 'ChIJdestination01', label: 'beach' },
      deadline: { kind: 'clock', time: '00:00', day: 'today' },
      timeZone: 'America/St_Johns',
    });
    expect(res.status).toBe(422);
  });
});

describe('retention clean-up for R09', () => {
  it('a saved plan never keeps a Google route, even from a named start (DEC-46 revised)', async () => {
    const b = new Browser(app);
    await b.get('/api/session');
    const saved = (
      await b.send('post', '/api/trips', {
        workflowId: (await plan(b, {}, PLACE_ORIGIN)).workflowId,
      })
    ).body.trip;
    expect(saved).toMatchObject({ savedPlan: true, plan: null });
    // The database itself refuses route data on a saved plan (migration 008).
    await expect(
      pool.query(`UPDATE trips SET route_data = '{}'::jsonb WHERE id = $1`, [saved.id]),
    ).rejects.toThrow(/trips_saved_plan_no_route/);
    // It is kept until the user deletes it: the clean-up leaves it alone.
    await pool.query(`UPDATE trips SET created_at = now() - interval '90 days'`);
    await runCleanup();
    expect((await b.get(`/api/trips/${saved.id}`)).status).toBe(200);
  });
});
