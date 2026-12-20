import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { pool } from '../../src/db/pool.js';
import { hashToken } from '../../src/lib/tokens.js';
import { SESSION_COOKIE } from '../../src/modules/sessions/sessionPolicy.js';
import { clearAllTables } from '../helpers/db.js';

const app = createApp();

function sessionCookie(res: request.Response): string {
  const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
  const cookie = raw?.find((c) => c.startsWith(`${SESSION_COOKIE}=`));
  if (!cookie) throw new Error('no session cookie set');
  return cookie;
}
const tokenOf = (cookie: string) => cookie.split(';')[0]!.split('=')[1]!;

beforeEach(clearAllTables);
afterAll(() => pool.end());

describe('GET /api/health', () => {
  it('reports database status and provider configuration without exposing values', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.database).toBe('ok');
    expect(['configured', 'missing']).toContain(res.body.providers.googleMaps);
    expect(['configured', 'missing']).toContain(res.body.providers.openai);
    expect(JSON.stringify(res.body)).not.toMatch(/AIza|sk-/); // no key material
  });

  it('does not create a session', async () => {
    const res = await request(app).get('/api/health');
    expect(res.headers['set-cookie']).toBeUndefined();
  });
});

describe('guest sessions (FR-01, DEC-15)', () => {
  it('creates a guest session with a secure HttpOnly SameSite=Lax cookie', async () => {
    const res = await request(app).get('/api/session');
    expect(res.status).toBe(200);
    expect(res.body.sessionType).toBe('guest');
    const cookie = sessionCookie(res);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
  });

  it('stores only the hash of the token, never the token itself', async () => {
    const res = await request(app).get('/api/session');
    const token = tokenOf(sessionCookie(res));
    const raw = await pool.query('SELECT 1 FROM sessions WHERE token_hash = $1', [token]);
    const hashed = await pool.query('SELECT 1 FROM sessions WHERE token_hash = $1', [
      hashToken(token),
    ]);
    expect(raw.rowCount).toBe(0);
    expect(hashed.rowCount).toBe(1);
  });

  it('reuses the same session when the cookie is sent back', async () => {
    const first = await request(app).get('/api/session');
    const cookie = sessionCookie(first).split(';')[0]!;
    const second = await request(app).get('/api/session').set('Cookie', cookie);
    expect(second.status).toBe(200);
    const count = await pool.query('SELECT count(*)::int AS n FROM sessions');
    expect(count.rows[0].n).toBe(1);
  });

  it('deletes an idle-expired session (and its guest data) and issues a new one', async () => {
    const first = await request(app).get('/api/session');
    const cookie = sessionCookie(first).split(';')[0]!;
    const { rows } = await pool.query<{ id: string }>('SELECT id FROM sessions');
    const oldId = rows[0]!.id;
    await pool.query(
      `INSERT INTO trips (session_id, origin_label, destination_label) VALUES ($1, 'A', 'B')`,
      [oldId],
    );
    await pool.query(`UPDATE sessions SET expires_at = now() - interval '1 minute'`);

    const second = await request(app).get('/api/session').set('Cookie', cookie);
    expect(second.status).toBe(200);
    expect(await pool.query('SELECT 1 FROM sessions WHERE id = $1', [oldId])).toHaveProperty(
      'rowCount',
      0,
    );
    expect(await pool.query('SELECT 1 FROM trips')).toHaveProperty('rowCount', 0);
    expect(tokenOf(sessionCookie(second))).not.toBe(tokenOf(cookie));
  });

  it('expires a guest session at its 7-day absolute limit even if recently active', async () => {
    const first = await request(app).get('/api/session');
    const cookie = sessionCookie(first).split(';')[0]!;
    await pool.query(`UPDATE sessions SET absolute_expires_at = now() - interval '1 second'`);
    const second = await request(app).get('/api/session').set('Cookie', cookie);
    expect(tokenOf(sessionCookie(second))).not.toBe(tokenOf(cookie));
    const count = await pool.query('SELECT count(*)::int AS n FROM sessions');
    expect(count.rows[0].n).toBe(1);
  });

  it('ignores an unknown or forged cookie and starts a fresh guest session', async () => {
    const res = await request(app)
      .get('/api/session')
      .set('Cookie', `${SESSION_COOKIE}=forged-token`);
    expect(res.status).toBe(200);
    expect(res.body.sessionType).toBe('guest');
  });
});

describe('errors', () => {
  it('returns a JSON 404 for unknown routes', async () => {
    const res = await request(app).get('/api/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('not_found');
  });
});
