import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { pool } from '../../src/db/pool.js';
import { setMapsProvider } from '../../src/integrations/maps/index.js';
import { Browser } from '../helpers/browser.js';
import { clearAllTables } from '../helpers/db.js';
import { FakeMaps } from '../helpers/fakeMaps.js';

// E03: saved places API. Synthetic place IDs only; FAKE maps; real PostgreSQL.
const app = createApp({ rateLimits: { loginPerIpHour: 1000, registerPerIpHour: 1000 } });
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

const A = 'ChIJsyntheticA0001';
const B = 'ChIJsyntheticB0002';

describe('saved places (E03)', () => {
  it('add Home, Work and a favourite; rename; move; delete; survives sign-out; no Google call', async () => {
    const b = new Browser(app);
    await b.register('places@example.test');
    const home = await b.send('post', '/api/account/places', { kind: 'home', placeId: A });
    expect(home.status).toBe(201);
    expect(home.body.place).toMatchObject({ kind: 'home', label: 'Home', placeId: A });
    await b.send('post', '/api/account/places', { kind: 'work', placeId: B });
    const gym = (
      await b.send('post', '/api/account/places', { kind: 'favorite', label: 'Gym', placeId: B })
    ).body.place;

    // Home and Work only once; favourite labels unique (any case).
    expect((await b.send('post', '/api/account/places', { kind: 'home', placeId: B })).status).toBe(
      409,
    );
    expect(
      (await b.send('post', '/api/account/places', { kind: 'favorite', label: 'gym', placeId: A }))
        .status,
    ).toBe(409);

    const renamed = await b.send('patch', `/api/account/places/${gym.id}`, {
      label: 'Climbing gym',
    });
    expect(renamed.body.place.label).toBe('Climbing gym');
    const moved = await b.send('patch', `/api/account/places/${home.body.place.id}`, {
      placeId: B,
    });
    expect(moved.body.place).toMatchObject({ label: 'Home', placeId: B });

    await b.send('post', '/api/auth/logout');
    await b.login('places@example.test');
    const list = (await b.get('/api/account/places')).body.places;
    expect(list.map((p: { label: string }) => p.label)).toEqual(['Home', 'Work', 'Climbing gym']);

    expect((await b.send('delete', `/api/account/places/${gym.id}`)).status).toBe(204);
    expect((await b.get('/api/account/places')).body.places).toHaveLength(2);
    expect(maps.calls).toEqual([]);
  });

  it('only a place ID and the user\u2019s label are stored', async () => {
    const b = new Browser(app);
    await b.register('cols@example.test');
    await b.send('post', '/api/account/places', {
      kind: 'favorite',
      label: 'University',
      placeId: A,
    });
    const { rows } = await pool.query('SELECT * FROM saved_places');
    expect(Object.keys(rows[0]).sort()).toEqual(
      ['created_at', 'id', 'kind', 'label', 'place_id', 'updated_at', 'user_id'].sort(),
    );
  });

  it('validates input: bad place IDs, unsafe or empty labels, Home/Work as favourite names', async () => {
    const b = new Browser(app);
    await b.register('valid@example.test');
    for (const body of [
      { kind: 'home', placeId: 'not a place id' },
      { kind: 'favorite', label: '', placeId: A },
      { kind: 'favorite', label: 'x'.repeat(41), placeId: A },
      { kind: 'favorite', label: '<img src=x>', placeId: A },
      { kind: 'favorite', label: 'home', placeId: A },
      { kind: 'office', label: 'x', placeId: A },
    ]) {
      expect((await b.send('post', '/api/account/places', body)).status).toBe(400);
    }
  });

  it('guests cannot store places; other accounts cannot see, change or delete them', async () => {
    const guest = new Browser(app);
    await guest.get('/api/session');
    expect((await guest.get('/api/account/places')).status).toBe(401);
    expect(
      (await guest.send('post', '/api/account/places', { kind: 'home', placeId: A })).status,
    ).toBe(401);

    const owner = new Browser(app);
    await owner.register('owner@example.test');
    const p = (await owner.send('post', '/api/account/places', { kind: 'home', placeId: A })).body
      .place;
    const other = new Browser(app);
    await other.register('other@example.test');
    expect((await other.get('/api/account/places')).body.places).toEqual([]);
    expect((await other.send('patch', `/api/account/places/${p.id}`, { placeId: B })).status).toBe(
      404,
    );
    expect((await other.send('delete', `/api/account/places/${p.id}`)).status).toBe(404);
    expect((await owner.get('/api/account/places')).body.places[0].placeId).toBe(A);
  });

  it('independent of trip history and of the memory switch', async () => {
    const b = new Browser(app);
    await b.register('indep@example.test', { saveTripHistory: true, savePreferences: false });
    await b.send('post', '/api/account/places', { kind: 'work', placeId: A });
    await b.send('patch', '/api/account/privacy', { saveTripHistory: false });
    await b.send('delete', '/api/trips?all=true');
    // Memory is OFF, history is OFF and deleted: the explicitly saved place remains.
    expect((await b.get('/api/account/places')).body.places).toHaveLength(1);
  });
});
