import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setModelAdapter } from '../../src/agent/index.js';
import { createApp } from '../../src/app.js';
import { env } from '../../src/config/env.js';
import { pool } from '../../src/db/pool.js';
import { setMapsProvider } from '../../src/integrations/maps/index.js';
import { settled } from '../../src/modules/workflows/agentPlanningService.js';
import { FixtureMaps } from '../../eval/fixtureMaps.js';
import { clearAllTables } from '../helpers/db.js';
import { ScriptedModel, call, proposal, tools } from '../helpers/scriptedModel.js';

// CP6, Capability D: structured preference memory (FR-25 to FR-29, DEC-34 to DEC-36).
// Scripted model, fixture maps, real PostgreSQL (harinav_test).

const ORIGIN = env.APP_ORIGIN;
const GPS = { lat: 47.5734, lng: -52.7329 };
const app = createApp({
  rateLimits: {
    loginPerIpHour: 1000,
    registerPerIpHour: 1000,
    aiPlanPerIpHour: 1000,
    aiPlanPerGuestDay: 1000,
  },
});
let maps: FixtureMaps;

beforeEach(async () => {
  await clearAllTables();
  maps = new FixtureMaps();
  setMapsProvider(maps);
});
afterEach(() => setModelAdapter(null));
afterAll(async () => {
  setMapsProvider(null);
  await pool.end();
});

class Browser {
  cookies = new Map<string, string>();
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
    return this.keep(await request(app).get(path).set('Cookie', this.header()));
  }
  async send(method: 'post' | 'put' | 'patch' | 'delete', path: string, body?: object) {
    const r = request(app)[method](path).set('Cookie', this.header()).set('Origin', ORIGIN);
    return this.keep(await (body ? r.send(body) : r));
  }
  async signUp(savePreferences: boolean) {
    await this.get('/api/session');
    const res = await this.send('post', '/api/auth/register', {
      email: `pref-${Math.random().toString(36).slice(2)}@example.test`,
      password: 'correct horse battery',
      saveTripHistory: false,
      savePreferences,
    });
    expect(res.status).toBe(201);
  }
  put(key: string, value: unknown) {
    return this.send('put', `/api/account/preferences/${key}`, { value });
  }
  /** Plans "Take me to Avalon Mall" with the scripted model and returns the workflow. */
  async plan(text = 'Take me to Avalon Mall', over: Record<string, unknown> = {}) {
    setModelAdapter(
      new ScriptedModel([
        tools(call('geocode_place', { query: 'Avalon Mall', near: 'CURRENT_LOCATION' })),
        tools(call('save_trip', proposal(over))),
      ]),
    );
    const res = await this.send('post', '/api/trips/plan', {
      text,
      timeZone: 'America/St_Johns',
      location: GPS,
    });
    expect(res.status).toBe(202);
    await settled(res.body.workflowId);
    const wf = await this.get(`/api/workflows/${res.body.workflowId}`);
    expect(wf.body.workflow.status).toBe('awaiting_confirmation');
    return { id: res.body.workflowId as string, workflow: wf.body.workflow };
  }
}

const lastRoute = () =>
  maps.calls.filter((c) => c.method === 'computeRoute').at(-1)!.input as {
    avoidTolls: boolean;
    avoidHighways: boolean;
  };
const prefRows = async () =>
  (await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM user_preferences')).rows[0]!.n;

describe('preference memory is for signed-in users who opted in (DEC-34, DEC-36)', () => {
  it('guests have no stored preferences: 401', async () => {
    const b = new Browser();
    await b.get('/api/session');
    expect((await b.get('/api/account/preferences')).status).toBe(401);
    expect((await b.put('avoid_tolls', true)).status).toBe(401);
  });

  it('a guest’s “no tolls” applies to that plan only and stores nothing', async () => {
    const b = new Browser();
    await b.get('/api/session');
    await b.plan('Take me to Avalon Mall, no tolls', { avoid_tolls: true });
    expect(lastRoute().avoidTolls).toBe(true);
    expect(await prefRows()).toBe(0);
  });

  it('nothing is saved while the memory switch is OFF (the default)', async () => {
    const b = new Browser();
    await b.signUp(false);
    expect((await b.get('/api/account/preferences')).body).toEqual({
      enabled: false,
      preferences: [],
    });
    const res = await b.put('avoid_tolls', true);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('preferences_off');
    expect(await prefRows()).toBe(0);
  });

  it('a request never saves a preference on its own (FR-25: explicit saving only)', async () => {
    const b = new Browser();
    await b.signUp(true);
    await b.plan('Take me to Avalon Mall, no tolls', { avoid_tolls: true });
    expect(await prefRows()).toBe(0);
  });
});

describe('view, edit, disable and delete (FR-29)', () => {
  it('only the approved keys and values are accepted', async () => {
    const b = new Browser();
    await b.signUp(true);
    expect((await b.put('home_address', 'x')).status).toBe(404);
    expect((await b.put('avoid_tolls', 'yes')).status).toBe(400);
    expect((await b.put('preferred_stop_duration_minutes', 500)).status).toBe(400);
    expect((await b.put('preferred_fuel_type', 'hydrogen')).status).toBe(400);
    const extra = await b.send('put', '/api/account/preferences/avoid_tolls', {
      value: true,
      note: 'my home is on Elm St',
    });
    expect(extra.status).toBe(400);
    expect(await prefRows()).toBe(0);
  });

  it('saves, changes, disables, enables and deletes one preference', async () => {
    const b = new Browser();
    await b.signUp(true);
    expect((await b.put('preferred_stop_duration_minutes', 20)).status).toBe(200);
    expect((await b.put('preferred_stop_duration_minutes', 25)).body.preference).toMatchObject({
      key: 'preferred_stop_duration_minutes',
      value: 25,
      isActive: true,
    });
    const off = await b.send('patch', '/api/account/preferences/preferred_stop_duration_minutes', {
      isActive: false,
    });
    expect(off.body.preference).toMatchObject({ value: 25, isActive: false });
    const list = await b.get('/api/account/preferences');
    expect(list.body.preferences).toHaveLength(1);
    expect(
      (await b.send('delete', '/api/account/preferences/preferred_stop_duration_minutes')).status,
    ).toBe(204);
    expect(await prefRows()).toBe(0);
    expect(
      (await b.send('delete', '/api/account/preferences/preferred_stop_duration_minutes')).status,
    ).toBe(404);
  });

  it('turning memory OFF keeps saved values unused; deleting still works', async () => {
    const b = new Browser();
    await b.signUp(true);
    await b.put('avoid_tolls', true);
    await b.send('patch', '/api/account/privacy', { savePreferences: false });
    await b.plan();
    expect(lastRoute().avoidTolls).toBe(false);
    expect((await b.get('/api/account/preferences')).body.enabled).toBe(false);
    expect((await b.send('delete', '/api/account/preferences/avoid_tolls')).status).toBe(204);
  });

  it('one user cannot see or change another user’s preferences', async () => {
    const a = new Browser();
    await a.signUp(true);
    await a.put('avoid_highways', true);
    const b = new Browser();
    await b.signUp(true);
    expect((await b.get('/api/account/preferences')).body.preferences).toEqual([]);
    expect((await b.send('delete', '/api/account/preferences/avoid_highways')).status).toBe(404);
    expect(await prefRows()).toBe(1);
  });
});

describe('saved preferences in AI planning (FR-26 to FR-28)', () => {
  it('a saved avoid-tolls reaches the route request and is recorded on the confirmed trip', async () => {
    const b = new Browser();
    await b.signUp(true);
    await b.put('avoid_tolls', true);
    const { id, workflow } = await b.plan();
    expect(lastRoute()).toMatchObject({ avoidTolls: true, avoidHighways: false });
    expect(workflow.plan.agent.appliedPreferences).toEqual([
      { key: 'avoid_tolls', value: true, source: 'saved' },
    ]);
    const saved = await b.send('post', '/api/trips', { workflowId: id });
    expect(saved.status).toBe(201);
    const row = await pool.query<{ applied_preferences: unknown }>(
      'SELECT applied_preferences FROM trips WHERE id = $1',
      [saved.body.trip.id],
    );
    expect(row.rows[0]!.applied_preferences).toEqual([
      { key: 'avoid_tolls', value: true, source: 'saved' },
    ]);
  });

  it('this request wins for this trip only; the saved value is unchanged', async () => {
    const b = new Browser();
    await b.signUp(true);
    await b.put('avoid_tolls', true);
    await b.plan('Take me to Avalon Mall, tolls are fine today', { avoid_tolls: false });
    expect(lastRoute().avoidTolls).toBe(false);
    const list = await b.get('/api/account/preferences');
    expect(list.body.preferences[0]).toMatchObject({ key: 'avoid_tolls', value: true });
  });

  it('disabled or deleted preferences are not applied', async () => {
    const b = new Browser();
    await b.signUp(true);
    await b.put('avoid_tolls', true);
    await b.put('avoid_highways', true);
    await b.send('patch', '/api/account/preferences/avoid_tolls', { isActive: false });
    await b.send('delete', '/api/account/preferences/avoid_highways');
    const { workflow } = await b.plan();
    expect(lastRoute()).toMatchObject({ avoidTolls: false, avoidHighways: false });
    expect(workflow.plan.agent.appliedPreferences).toEqual([]);
  });

  it('a saved fuel type is not applied to a trip without a fuel stop', async () => {
    const b = new Browser();
    await b.signUp(true);
    await b.put('preferred_fuel_type', 'diesel');
    const { workflow } = await b.plan();
    expect(workflow.plan.agent.appliedPreferences).toEqual([]);
  });
});
