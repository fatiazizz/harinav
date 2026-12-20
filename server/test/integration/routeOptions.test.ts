import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { pool } from '../../src/db/pool.js';
import { setMapsProvider } from '../../src/integrations/maps/index.js';
import { Browser } from '../helpers/browser.js';
import { clearAllTables } from '../helpers/db.js';
import { FakeMaps } from '../helpers/fakeMaps.js';

// E02: alternative routes for direct trips. FAKE maps; real PostgreSQL.
const app = createApp({ rateLimits: { loginPerIpHour: 1000, registerPerIpHour: 1000 } });
const HERE = { lat: 47.5615, lng: -52.7126, accuracyM: 10 };
// A straight recommended route and a detour to the east (synthetic lines).
const STRAIGHT = '_ahaHn|u`I_|B?_|B?';
const DETOUR = '_ahaHn|u`I_|BozD_|BnzD';
let maps: FakeMaps;

beforeEach(async () => {
  await clearAllTables();
  maps = new FakeMaps();
  maps.polyline = STRAIGHT;
  setMapsProvider(maps);
});
afterAll(async () => {
  setMapsProvider(null);
  await pool.end();
});

async function plan(b: Browser, stops: object[] = [], deadline: object | null = null) {
  const res = await b.send('post', '/api/trips/plan/manual', {
    origin: { kind: 'current_location', lat: HERE.lat, lng: HERE.lng },
    destination: { placeId: 'ChIJdestination01', label: 'beach' },
    stops,
    deadline,
    timeZone: 'America/St_Johns',
  });
  expect(res.status).toBe(201);
  return res.body as { workflowId: string; plan: Record<string, any> };
}

describe('alternative routes (E02)', () => {
  it('a direct trip lists every route Google returned, recommended first', async () => {
    maps.alternativeRoutes = [
      { encodedPolyline: DETOUR, distanceMeters: 2600, durationSeconds: 300 },
    ];
    const b = new Browser(app);
    await b.get('/api/session');
    const p = await plan(b);
    expect(p.plan.routeOptions).toHaveLength(2);
    expect(p.plan.routeOptions[0]).toMatchObject({
      isDefault: true,
      via: null,
      distanceMeters: 2000,
    });
    expect(p.plan.routeOptions[1]).toMatchObject({ isDefault: false, distanceMeters: 2600 });
    expect(p.plan.routeOptions[1].via).not.toBeNull();
    expect(p.plan.selectedRoute).toBe(0);
    expect((maps.calls[0]!.input as { alternatives: boolean }).alternatives).toBe(true);
  });

  it('only one route returned: no alternatives are shown or invented', async () => {
    const b = new Browser(app);
    await b.get('/api/session');
    const p = await plan(b);
    expect(p.plan.routeOptions).toBeUndefined();
  });

  it('a trip with stops does not ask for alternatives (Google returns none with stops)', async () => {
    maps.alternativeRoutes = [
      { encodedPolyline: DETOUR, distanceMeters: 2600, durationSeconds: 300 },
    ];
    const b = new Browser(app);
    await b.get('/api/session');
    const p = await plan(b, [{ placeId: 'ChIJcoffee000001', label: 'coffee', category: 'coffee' }]);
    expect(p.plan.routeOptions).toBeUndefined();
  });

  it('choosing an alternative updates metrics, line and the deadline check without a Google call', async () => {
    maps.alternativeRoutes = [
      { encodedPolyline: DETOUR, distanceMeters: 2600, durationSeconds: 900 },
    ];
    const b = new Browser(app);
    await b.get('/api/session');
    const p = await plan(b, [], { kind: 'relative', minutes: 10 });
    expect(p.plan.feasibility.status).toBe('feasible'); // 4 min
    const calls = maps.calls.length;
    const res = await b.send('post', `/api/workflows/${p.workflowId}/route`, {
      index: 1,
      timeZone: 'America/St_Johns',
    });
    expect(res.status).toBe(200);
    expect(res.body.plan).toMatchObject({
      selectedRoute: 1,
      encodedPolyline: DETOUR,
      totals: { distanceMeters: 2600, drivingSeconds: 900 },
      feasibility: { status: 'infeasible' }, // 15 min
    });
    expect(maps.calls.length).toBe(calls);
    expect(
      (await b.send('post', `/api/workflows/${p.workflowId}/route`, { index: 3, timeZone: 'UTC' }))
        .status,
    ).toBe(409);
  });

  it('navigation follows the chosen route through its via point; avoid options stay applied', async () => {
    maps.alternativeRoutes = [
      { encodedPolyline: DETOUR, distanceMeters: 2600, durationSeconds: 300 },
    ];
    const b = new Browser(app);
    await b.get('/api/session');
    const p = await plan(b);
    const via = p.plan.routeOptions[1].via;
    await b.send('post', `/api/workflows/${p.workflowId}/route`, { index: 1, timeZone: 'UTC' });
    const nav = await b.send('post', '/api/trips/navigate', {
      workflowId: p.workflowId,
      location: HERE,
    });
    expect(nav.status).toBe(201);
    const start = maps.calls.at(-1)!.input as { intermediates: unknown[] };
    expect(start.intermediates).toEqual([{ location: via, via: true }]);
  });

  it('another session cannot choose a route on someone else\u2019s plan', async () => {
    maps.alternativeRoutes = [
      { encodedPolyline: DETOUR, distanceMeters: 2600, durationSeconds: 300 },
    ];
    const a = new Browser(app);
    await a.get('/api/session');
    const p = await plan(a);
    const other = new Browser(app);
    await other.get('/api/session');
    expect(
      (
        await other.send('post', `/api/workflows/${p.workflowId}/route`, {
          index: 1,
          timeZone: 'UTC',
        })
      ).status,
    ).toBe(404);
  });
});
