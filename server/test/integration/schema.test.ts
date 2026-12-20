import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../../src/db/pool.js';
import { clearAllTables, createGuestSession, createUser } from '../helpers/db.js';

// These tests prove the database itself refuses invalid data, as a second line
// of defence behind backend validation.

beforeEach(clearAllTables);
afterAll(() => pool.end());

const insertTrip = (cols: string, vals: unknown[]) =>
  pool.query(
    `INSERT INTO trips (${cols}, origin_label, destination_label)
              VALUES (${vals.map((_, i) => `$${i + 1}`).join(', ')}, 'A', 'B') RETURNING id`,
    vals,
  );

describe('trip ownership (DEC-07)', () => {
  it('rejects a trip with no owner', async () => {
    await expect(
      pool.query(`INSERT INTO trips (origin_label, destination_label) VALUES ('A', 'B')`),
    ).rejects.toThrow(/check constraint/);
  });

  it('rejects a trip owned by both a user and a session', async () => {
    const userId = await createUser();
    const sessionId = await createGuestSession();
    await expect(insertTrip('user_id, session_id', [userId, sessionId])).rejects.toThrow(
      /check constraint/,
    );
  });

  it('allows at most one active trip per guest session and per user', async () => {
    const sessionId = await createGuestSession();
    await insertTrip('session_id, status, started_at', [sessionId, 'active', new Date()]);
    await expect(
      insertTrip('session_id, status, started_at', [sessionId, 'active', new Date()]),
    ).rejects.toThrow(/one_active_trip_per_session/);

    const userId = await createUser();
    await insertTrip('user_id, status, started_at', [userId, 'active', new Date()]);
    await expect(
      insertTrip('user_id, status, started_at', [userId, 'active', new Date()]),
    ).rejects.toThrow(/one_active_trip_per_user/);
  });

  it('never keeps guest trips in history', async () => {
    const sessionId = await createGuestSession();
    await expect(insertTrip('session_id, retain_in_history', [sessionId, true])).rejects.toThrow(
      /check constraint/,
    );
  });
});

describe('privacy and Google storage rules (DEC-38, DEC-40)', () => {
  it('refuses route data on a completed trip', async () => {
    const userId = await createUser();
    await expect(
      insertTrip('user_id, status, started_at, completed_at, route_data', [
        userId,
        'completed',
        new Date(),
        new Date(),
        JSON.stringify({ polyline: 'abc' }),
      ]),
    ).rejects.toThrow(/check constraint/);
  });

  it('requires a completion timestamp for a completed trip', async () => {
    const userId = await createUser();
    await expect(
      insertTrip('user_id, status, started_at', [userId, 'completed', new Date()]),
    ).rejects.toThrow(/check constraint/);
  });

  it('new accounts have history and preference memory switched OFF by default', async () => {
    const userId = await createUser();
    const { rows } = await pool.query(
      `INSERT INTO privacy_settings (user_id) VALUES ($1) RETURNING save_trip_history, save_preferences`,
      [userId],
    );
    expect(rows[0]).toEqual({ save_trip_history: false, save_preferences: false });
  });
});

describe('trip stops', () => {
  it('rejects duplicate stop positions and non-origin stops without a Google place ID', async () => {
    const sessionId = await createGuestSession();
    const trip = await insertTrip('session_id', [sessionId]);
    const tripId = trip.rows[0].id;
    await pool.query(
      `INSERT INTO trip_stops (trip_id, sequence_order, stop_type, label) VALUES ($1, 0, 'origin', 'Current location')`,
      [tripId],
    );
    await expect(
      pool.query(
        `INSERT INTO trip_stops (trip_id, sequence_order, stop_type, label, place_id) VALUES ($1, 0, 'waypoint', 'Coffee', 'p1')`,
        [tripId],
      ),
    ).rejects.toThrow(/duplicate key/);
    await expect(
      pool.query(
        `INSERT INTO trip_stops (trip_id, sequence_order, stop_type, label) VALUES ($1, 1, 'destination', 'Mall')`,
        [tripId],
      ),
    ).rejects.toThrow(/check constraint/);
  });
});

describe('preferences allowlist (DEC-35)', () => {
  it('accepts the four approved keys with correctly typed values', async () => {
    const userId = await createUser();
    for (const [key, value] of [
      ['avoid_tolls', true],
      ['avoid_highways', false],
      ['preferred_stop_duration_minutes', 20],
      ['preferred_fuel_type', 'diesel'],
    ] as const) {
      await pool.query(
        `INSERT INTO user_preferences (user_id, preference_key, preference_value) VALUES ($1, $2, $3)`,
        [userId, key, JSON.stringify(value)],
      );
    }
  });

  it('rejects unknown keys, free text and out-of-range values', async () => {
    const userId = await createUser();
    const attempt = (key: string, value: unknown) =>
      pool.query(
        `INSERT INTO user_preferences (user_id, preference_key, preference_value) VALUES ($1, $2, $3)`,
        [userId, key, JSON.stringify(value)],
      );
    await expect(attempt('home_address', '1 Main St')).rejects.toThrow(/check constraint/);
    await expect(attempt('avoid_tolls', 'yes please')).rejects.toThrow(/check constraint/);
    await expect(attempt('preferred_stop_duration_minutes', 500)).rejects.toThrow(
      /check constraint/,
    );
    await expect(attempt('preferred_fuel_type', 'rocket')).rejects.toThrow(/check constraint/);
  });
});

describe('least-privilege database role (AR-15)', () => {
  it('the app role can read/write rows but cannot create or drop tables', async () => {
    await expect(pool.query('CREATE TABLE should_fail (id int)')).rejects.toThrow(
      /permission denied/,
    );
    await expect(pool.query('DROP TABLE trips')).rejects.toThrow(/must be owner/);
    await expect(pool.query('ALTER TABLE trips ADD COLUMN x int')).rejects.toThrow(/must be owner/);
  });
});
