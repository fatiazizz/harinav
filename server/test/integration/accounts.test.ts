import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { env } from '../../src/config/env.js';
import { pool } from '../../src/db/pool.js';
import { setMapsProvider } from '../../src/integrations/maps/index.js';
import { runCleanup } from '../../src/jobs/cleanup.js';
import { GUEST_COOKIE } from '../../src/middleware/session.js';
import { SESSION_COOKIE } from '../../src/modules/sessions/sessionPolicy.js';
import { clearAllTables } from '../helpers/db.js';
import { FakeMaps } from '../helpers/fakeMaps.js';

// CP5: accounts, sessions, guest migration with consent, history, lifecycle and
// retention. FAKE maps provider; real PostgreSQL (harinav_test).

const ORIGIN = env.APP_ORIGIN;
const app = createApp({ rateLimits: { loginPerIpHour: 1000, registerPerIpHour: 1000 } });
const PASSWORD = 'correct horse battery';
/** Navigation starts from the user's position (CP7). */
const START = { location: { lat: 47.5615, lng: -52.7126, accuracyM: 10 } };

beforeEach(async () => {
  await clearAllTables();
  setMapsProvider(new FakeMaps());
});
afterAll(async () => {
  setMapsProvider(null);
  await pool.end();
});

/** A tiny cookie jar: keeps the latest value of each cookie, like a browser. */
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
  async send(method: 'post' | 'patch' | 'delete', path: string, body?: object) {
    const r = request(app)[method](path).set('Cookie', this.header()).set('Origin', ORIGIN);
    return this.keep(await (body ? r.send(body) : r));
  }
  register(email: string, privacy = { saveTripHistory: false, savePreferences: false }) {
    return this.send('post', '/api/auth/register', { email, password: PASSWORD, ...privacy });
  }
  login(email: string, password = PASSWORD) {
    return this.send('post', '/api/auth/login', { email, password });
  }
  /** Plans and confirms a one-stop trip through the manual planner (fake maps). */
  async trip(label = 'signal hill'): Promise<string> {
    const plan = await this.send('post', '/api/trips/plan/manual', {
      origin: { kind: 'current_location', lat: 47.5615, lng: -52.7126 },
      destination: { placeId: 'ChIJdestination01', label, displayName: 'Signal Hill' },
      stops: [{ placeId: 'ChIJcoffee000001', label: 'coffee', category: 'coffee' }],
    });
    expect(plan.status).toBe(201);
    const saved = await this.send('post', '/api/trips', { workflowId: plan.body.workflowId });
    expect(saved.status).toBe(201);
    return saved.body.trip.id as string;
  }
  /** Plans the same trip and starts navigation without saving it (R09); the active trip's id. */
  async navigate(label = 'signal hill'): Promise<string> {
    const plan = await this.send('post', '/api/trips/plan/manual', {
      origin: { kind: 'current_location', lat: 47.5615, lng: -52.7126 },
      destination: { placeId: 'ChIJdestination01', label, displayName: 'Signal Hill' },
      stops: [{ placeId: 'ChIJcoffee000001', label: 'coffee', category: 'coffee' }],
    });
    const nav = await this.send('post', '/api/trips/navigate', {
      workflowId: plan.body.workflowId,
      ...START,
    });
    expect(nav.status).toBe(201);
    return nav.body.navigation.tripId as string;
  }
}

const tripCount = async () =>
  (await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM trips')).rows[0]!.n;

describe('registration, login and logout (FR-02, DEC-16, DEC-17)', () => {
  it('registers with the user’s privacy choices, OFF unless chosen, and signs in at once', async () => {
    const b = new Browser();
    await b.get('/api/session');
    const guestToken = b.cookies.get(SESSION_COOKIE);
    const res = await b.register('Ana@Example.com');
    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      user: { email: 'Ana@Example.com' },
      privacy: { saveTripHistory: false, savePreferences: false },
    });
    // A brand-new session token (no session fixation).
    expect(b.cookies.get(SESSION_COOKIE)).toBeDefined();
    expect(b.cookies.get(SESSION_COOKIE)).not.toBe(guestToken);
    const session = await b.get('/api/session');
    expect(session.body).toMatchObject({
      sessionType: 'authenticated',
      user: { email: 'Ana@Example.com' },
      privacy: { saveTripHistory: false, savePreferences: false },
    });
    // The password is stored only as an Argon2id hash.
    const { rows } = await pool.query('SELECT password_hash FROM users');
    expect(rows[0].password_hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(rows[0].password_hash).not.toContain(PASSWORD);
  });

  it('requires explicit privacy choices and a reasonable password', async () => {
    const b = new Browser();
    const noChoices = await b.send('post', '/api/auth/register', {
      email: 'a@example.com',
      password: PASSWORD,
    });
    expect(noChoices.status).toBe(400);
    const short = await b.send('post', '/api/auth/register', {
      email: 'a@example.com',
      password: 'short',
      saveTripHistory: false,
      savePreferences: false,
    });
    expect(short.status).toBe(400);
    const badEmail = await b.register('not-an-email');
    expect(badEmail.status).toBe(400);
    expect(await pool.query('SELECT 1 FROM users')).toMatchObject({ rowCount: 0 });
  });

  it('refuses a second account for the same email, whatever the case', async () => {
    await new Browser().register('ana@example.com');
    const again = await new Browser().register('ANA@example.com');
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('email_unavailable');
  });

  it('gives one generic answer for a wrong password and an unknown email', async () => {
    await new Browser().register('ana@example.com');
    const wrong = await new Browser().login('ana@example.com', 'wrong password!!');
    const unknown = await new Browser().login('nobody@example.com');
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body).toEqual(unknown.body);
    const ok = await new Browser().login('ANA@example.com');
    expect(ok.status).toBe(200);
    expect(ok.body.user.email).toBe('ana@example.com');
  });

  it('logout revokes the session at once; the old cookie no longer signs in', async () => {
    const b = new Browser();
    await b.register('ana@example.com');
    const token = b.cookies.get(SESSION_COOKIE)!;
    expect((await b.send('post', '/api/auth/logout')).status).toBe(204);
    expect(await pool.query('SELECT 1 FROM sessions')).toMatchObject({ rowCount: 0 });
    const replay = await request(app)
      .get('/api/session')
      .set('Cookie', `${SESSION_COOKIE}=${token}`);
    expect(replay.body.sessionType).toBe('guest');
    expect(replay.body.user).toBeNull();
  });

  it('signing in again revokes the previous signed-in session', async () => {
    const b = new Browser();
    await b.register('ana@example.com');
    const first = b.cookies.get(SESSION_COOKIE)!;
    await b.login('ana@example.com');
    const replay = await request(app)
      .get('/api/session')
      .set('Cookie', `${SESSION_COOKIE}=${first}`);
    expect(replay.body.user).toBeNull();
  });

  it('limits sign-in attempts per address', async () => {
    const limited = createApp({ rateLimits: { loginPerIpHour: 2 } });
    const attempt = () =>
      request(limited)
        .post('/api/auth/login')
        .set('Origin', ORIGIN)
        .send({ email: 'x@example.com', password: 'whatever12345' });
    expect((await attempt()).status).toBe(401);
    expect((await attempt()).status).toBe(401);
    expect((await attempt()).status).toBe(429);
  });
});

describe('ownership between accounts (FR-33)', () => {
  it('user B can neither read, change nor delete user A’s trips', async () => {
    const a = new Browser();
    await a.register('a@example.com', { saveTripHistory: true, savePreferences: false });
    const tripId = await a.trip();
    const b = new Browser();
    await b.register('b@example.com');
    expect((await b.get(`/api/trips/${tripId}`)).status).toBe(404);
    expect((await b.send('delete', `/api/trips/${tripId}`)).status).toBe(404);
    expect((await b.send('post', `/api/trips/${tripId}/cancel`)).status).toBe(404);
    expect((await b.get('/api/trips')).body.trips).toEqual([]);
    expect((await b.send('delete', '/api/trips?all=true')).body.deleted).toBe(0);
    expect(await tripCount()).toBe(1);
  });
});

describe('trip history (FR-14, FR-15, DEC-32, DEC-33)', () => {
  it('history ON: trips are kept across logout and login', async () => {
    const b = new Browser();
    await b.register('ana@example.com', { saveTripHistory: true, savePreferences: false });
    const id = await b.trip();
    await b.send('post', '/api/auth/logout');
    await b.login('ana@example.com');
    const list = await b.get('/api/trips');
    expect(list.body.trips.map((t: { id: string }) => t.id)).toEqual([id]);
    expect(list.body.trips[0].retainInHistory).toBe(true);
  });

  it('history OFF (the default): an unsaved trip lives only as long as the session', async () => {
    const b = new Browser();
    await b.register('ana@example.com');
    const id = await b.navigate();
    expect((await b.get(`/api/trips/${id}`)).body.trip.retainInHistory).toBe(false);
    await b.send('post', '/api/auth/logout');
    await b.login('ana@example.com');
    expect((await b.get('/api/trips')).body.trips).toEqual([]);
    expect(await tripCount()).toBe(0);
  });

  it('CP8-UAT-08 (DEC-46 revised): a saved plan stays across sign-out with history OFF, with its name', async () => {
    const b = new Browser();
    await b.register('ana@example.com');
    const id = await b.trip();
    await b.send('patch', `/api/trips/${id}`, { customName: 'Saturday errands' });
    await b.send('post', '/api/auth/logout');
    await b.login('ana@example.com');
    const list = (await b.get('/api/trips')).body.trips;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id, savedPlan: true, customName: 'Saturday errands' });
    // Account-owned, not tied to a sign-in session; and no Google content kept.
    const row = await pool.query(
      `SELECT ephemeral_session_id, route_data FROM trips WHERE id = $1`,
      [id],
    );
    expect(row.rows[0]).toEqual({ ephemeral_session_id: null, route_data: null });
    const stops = await pool.query(
      `SELECT count(*)::int AS n FROM trip_stops WHERE trip_id = $1
          AND (display_name IS NOT NULL OR latitude IS NOT NULL)`,
      [id],
    );
    expect(stops.rows[0].n).toBe(0);
    // Turning history OFF again, and ending a navigation of it, leave it in place.
    await b.send('patch', '/api/account/privacy', { saveTripHistory: false });
    const started = await b.send('post', `/api/trips/${id}/start`, START);
    expect(started.status).toBe(200);
    await b.send('post', `/api/trips/${started.body.navigation.tripId}/cancel`);
    expect((await b.get(`/api/trips/${id}`)).status).toBe(200);
    // Another account cannot see or delete it.
    const other = new Browser();
    await other.register('bob@example.com');
    expect((await other.get(`/api/trips/${id}`)).status).toBe(404);
    expect((await other.send('delete', `/api/trips/${id}`)).status).toBe(404);
    // Deleting it is the user's own explicit action.
    expect((await b.send('delete', `/api/trips/${id}`)).status).toBe(204);
  });

  it('history OFF: an ended trip is deleted; history ON: kept, without route data or coordinates', async () => {
    const off = new Browser();
    await off.register('off@example.com');
    const t1 = await off.navigate();
    const done = await off.send('post', `/api/trips/${t1}/complete`);
    expect(done.body).toMatchObject({ kept: false, trip: { status: 'completed', plan: null } });
    expect((await off.get(`/api/trips/${t1}`)).status).toBe(404);

    const on = new Browser();
    await on.register('on@example.com', { saveTripHistory: true, savePreferences: false });
    const t2 = await on.trip();
    const cancelled = await on.send('post', `/api/trips/${t2}/cancel`);
    expect(cancelled.body.kept).toBe(true);
    const kept = (await on.get(`/api/trips/${t2}`)).body.trip;
    expect(kept).toMatchObject({ status: 'cancelled', plan: null });
    const coords = await pool.query(
      'SELECT count(*)::int AS n FROM trip_stops WHERE trip_id = $1 AND latitude IS NOT NULL',
      [t2],
    );
    expect(coords.rows[0].n).toBe(0);
  });

  it('turning history OFF keeps existing trips and says how many; deleting is a separate choice', async () => {
    const b = new Browser();
    await b.register('ana@example.com', { saveTripHistory: true, savePreferences: false });
    for (const label of ['one', 'two']) {
      await b.send('post', `/api/trips/${await b.navigate(label)}/complete`);
    }
    await b.trip('a saved plan'); // not history: not counted, and kept either way
    const off = await b.send('patch', '/api/account/privacy', { saveTripHistory: false });
    expect(off.body).toEqual({
      privacy: { saveTripHistory: false, savePreferences: false },
      keptTrips: 2,
    });
    expect(await tripCount()).toBe(3);
    // New trips now follow history OFF.
    const t3 = await b.trip('three');
    expect((await b.get(`/api/trips/${t3}`)).body.trip.retainInHistory).toBe(false);
  });

  it('deletes one trip, or all of the caller’s trips only with explicit confirmation', async () => {
    const b = new Browser();
    await b.register('ana@example.com', { saveTripHistory: true, savePreferences: false });
    const t1 = await b.trip('one');
    await b.trip('two');
    const other = new Browser();
    await other.get('/api/session');
    await other.trip('guest');

    expect((await b.send('delete', `/api/trips/${t1}`)).status).toBe(204);
    expect((await b.send('delete', `/api/trips/${t1}`)).status).toBe(404);
    expect(await pool.query('SELECT 1 FROM trip_stops WHERE trip_id = $1', [t1])).toMatchObject({
      rowCount: 0,
    });
    expect((await b.send('delete', '/api/trips')).status).toBe(400);
    // "Delete all" removes history and unsaved trips; saved plans are not history and
    // stay until deleted one by one (DEC-46 revised, CP8-UAT-08).
    const ended = await b.navigate('three');
    await b.send('post', `/api/trips/${ended}/complete`);
    expect((await b.send('delete', '/api/trips?all=true')).body.deleted).toBe(1);
    const left = (await b.get('/api/trips')).body.trips;
    expect(left.map((t: { savedPlan: boolean }) => t.savedPlan)).toEqual([true]);
    expect(await tripCount()).toBe(2); // the saved plan, and the other browser's trip
  });

  it('privacy settings are only for signed-in users', async () => {
    const guest = new Browser();
    await guest.get('/api/session');
    expect((await guest.get('/api/account/privacy')).status).toBe(401);
    expect(
      (await guest.send('patch', '/api/account/privacy', { saveTripHistory: true })).status,
    ).toBe(401);
  });
});

describe('trip lifecycle (FR-13)', () => {
  it('allows only planned → active → completed and planned/active → cancelled', async () => {
    const b = new Browser();
    await b.register('ana@example.com', { saveTripHistory: true, savePreferences: false });
    const saved = await b.trip();
    expect((await b.send('post', `/api/trips/${saved}/complete`)).status).toBe(409);
    const id = await b.navigate();
    expect((await b.get(`/api/trips/${id}`)).body.trip.status).toBe('active');
    expect((await b.send('post', `/api/trips/${id}/start`, START)).status).toBe(409);
    expect((await b.send('post', `/api/trips/${id}/complete`)).body.trip.status).toBe('completed');
    const again = await b.send('post', `/api/trips/${id}/cancel`);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('invalid_transition');
    expect((await b.get(`/api/trips/${id}`)).body.trip.status).toBe('completed');
  });

  it('allows at most one active trip per owner', async () => {
    const b = new Browser();
    await b.register('ana@example.com', { saveTripHistory: true, savePreferences: false });
    await b.navigate('one');
    const t2 = await b.trip('two');
    const before = await tripCount();
    const second = await b.send('post', `/api/trips/${t2}/start`, START);
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('active_trip_exists');
    expect((await b.get(`/api/trips/${t2}`)).body.trip.status).toBe('planned');
    expect(await tripCount()).toBe(before); // the copy that could not start is gone
  });
});

describe('guest trips after sign-in: explicit consent (FR-03, DEC-18)', () => {
  async function guestWithTrips(n: number) {
    const b = new Browser();
    await b.get('/api/session');
    const ids = [];
    for (let i = 0; i < n; i++) ids.push(await b.trip(`guest trip ${i + 1}`));
    return { b, ids };
  }

  it('nothing moves without consent; only the selected trips move, without copies', async () => {
    const { b, ids } = await guestWithTrips(2);
    await b.register('ana@example.com', { saveTripHistory: true, savePreferences: false });
    expect(b.cookies.get(GUEST_COOKIE)).toBeDefined();
    expect((await b.get('/api/session')).body.guestTripsPending).toBe(true);
    // Not moved yet: the account has no trips.
    expect((await b.get('/api/trips')).body.trips).toEqual([]);
    const offered = await b.get('/api/account/guest-trips');
    expect(offered.body.trips.map((t: { id: string }) => t.id).sort()).toEqual([...ids].sort());

    const moved = await b.send('post', '/api/account/guest-trips/migrate', { tripIds: [ids[0]] });
    expect(moved.body).toEqual({ moved: 1 });
    const mine = (await b.get('/api/trips')).body.trips;
    expect(mine.map((t: { id: string }) => t.id)).toEqual([ids[0]]); // same ID: moved, not copied
    expect(mine[0].retainInHistory).toBe(true);
    // The unselected trip went with the guest session.
    expect(await tripCount()).toBe(1);
    expect(b.cookies.get(GUEST_COOKIE)).toBeUndefined();
    expect((await b.get('/api/session')).body.guestTripsPending).toBe(false);
    // Asking again moves nothing.
    expect(
      (await b.send('post', '/api/account/guest-trips/migrate', { tripIds: [ids[1]] })).status,
    ).toBe(404);
    // No preferences were created.
    expect(await pool.query('SELECT 1 FROM user_preferences')).toMatchObject({ rowCount: 0 });
  });

  it('the user can discard the guest trips instead', async () => {
    const { b } = await guestWithTrips(1);
    await b.register('ana@example.com');
    expect((await b.send('post', '/api/account/guest-trips/discard')).status).toBe(204);
    expect(await tripCount()).toBe(0);
    expect((await b.get('/api/account/guest-trips')).body.trips).toEqual([]);
  });

  it('refuses trips that are not in this browser’s guest session', async () => {
    const { b } = await guestWithTrips(1);
    const { ids: others } = await guestWithTrips(1);
    await b.register('ana@example.com');
    const res = await b.send('post', '/api/account/guest-trips/migrate', { tripIds: others });
    expect(res.status).toBe(422);
    expect(await tripCount()).toBe(2);
  });

  it('with history OFF, moved saved plans belong to the account (DEC-46 revised)', async () => {
    const { b, ids } = await guestWithTrips(1);
    await b.register('ana@example.com');
    await b.send('post', '/api/account/guest-trips/migrate', { tripIds: ids });
    const trip = (await b.get(`/api/trips/${ids[0]}`)).body.trip;
    expect(trip.retainInHistory).toBe(false);
    await b.send('post', '/api/auth/logout');
    // Saving the plan was the consent to keep it; signing out does not remove it.
    expect(await tripCount()).toBe(1);
  });

  it('when both sides have an active trip, the user chooses which stays active', async () => {
    const acct = new Browser();
    await acct.register('ana@example.com', { saveTripHistory: true, savePreferences: false });
    const accountTrip = await acct.navigate('account trip');

    const b = new Browser();
    await b.get('/api/session');
    const ids = [await b.navigate('guest trip 1')];
    await b.login('ana@example.com');
    const conflict = await b.send('post', '/api/account/guest-trips/migrate', { tripIds: ids });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('active_trip_conflict');
    expect(await tripCount()).toBe(2); // nothing changed

    const chosen = await b.send('post', '/api/account/guest-trips/migrate', {
      tripIds: ids,
      activeTripChoice: 'guest',
    });
    expect(chosen.status).toBe(200);
    const trips = (await b.get('/api/trips')).body.trips as { id: string; status: string }[];
    expect(trips.find((t) => t.id === ids[0])!.status).toBe('active');
    expect(trips.find((t) => t.id === accountTrip)!.status).toBe('cancelled');
  });

  it('an empty guest session is simply removed at sign-in', async () => {
    const b = new Browser();
    await b.get('/api/session');
    await b.register('ana@example.com');
    expect(b.cookies.get(GUEST_COOKIE)).toBeUndefined();
    const { rows } = await pool.query(`SELECT session_type FROM sessions`);
    expect(rows).toEqual([{ session_type: 'authenticated' }]);
  });
});

describe('hourly retention clean-up (NFR-02)', () => {
  it('removes expired sessions with what they own, old samples and old events; keeps history', async () => {
    const keeper = new Browser();
    await keeper.register('keep@example.com', { saveTripHistory: true, savePreferences: false });
    const kept = await keeper.trip('kept');

    const guest = new Browser();
    await guest.get('/api/session');
    await guest.trip('guest');
    await pool.query(
      `UPDATE sessions SET expires_at = now() - interval '1 minute' WHERE session_type = 'guest'`,
    );
    await pool.query(
      `INSERT INTO location_samples (trip_id, latitude, longitude, recorded_at)
       VALUES ($1, 47.5, -52.7, now() - interval '25 hours'), ($1, 47.5, -52.7, now())`,
      [kept],
    );
    await pool.query(
      `INSERT INTO evaluation_events (event_type, success, created_at)
       VALUES ('llm_call', true, now() - interval '31 days'), ('llm_call', true, now())`,
    );

    const counts = await runCleanup();
    expect(counts).toEqual({
      expiredSessions: 1,
      endedUnkeptTrips: 0,
      unstartedNavigations: 0,
      oldLocationSamples: 1,
      oldEvaluationEvents: 1,
    });
    const trips = await pool.query<{ id: string }>('SELECT id FROM trips');
    expect(trips.rows.map((r) => r.id)).toEqual([kept]);
    expect(await pool.query('SELECT 1 FROM workflow_states')).toMatchObject({ rowCount: 1 });
    // Running it again changes nothing.
    expect(Object.values(await runCleanup()).every((n) => n === 0)).toBe(true);
  });
});
