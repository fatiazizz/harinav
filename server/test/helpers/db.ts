import pg from 'pg';
import { env } from '../../src/config/env.js';
import { pool } from '../../src/db/pool.js';

/**
 * Removes all rows between tests (keeps the schema). Runs as the migrator,
 * because the app role is deliberately not allowed to TRUNCATE.
 */
export async function clearAllTables(): Promise<void> {
  const client = migratorClient();
  await client.connect();
  try {
    await client.query(`TRUNCATE users, sessions, workflow_states, trips, trip_stops,
      active_trip_state, location_samples, user_preferences, privacy_settings,
      evaluation_events, provider_usage_daily, saved_places CASCADE`);
  } finally {
    await client.end();
  }
}

/** A connection as the migrator (table owner), used only to inspect privileges. */
export function migratorClient(): pg.Client {
  return new pg.Client({
    host: env.DB_HOST,
    port: env.DB_PORT,
    database: env.DB_TEST_NAME,
    user: env.DB_MIGRATOR_USER,
    password: env.DB_MIGRATOR_PASSWORD,
  });
}

export async function createGuestSession(): Promise<string> {
  const r = await pool.query<{ id: string }>(
    `INSERT INTO sessions (token_hash, session_type, expires_at, absolute_expires_at)
     VALUES (md5(random()::text), 'guest', now() + interval '1 day', now() + interval '7 days')
     RETURNING id`,
  );
  return r.rows[0]!.id;
}

export async function createUser(email = `user${Math.random()}@example.com`): Promise<string> {
  const r = await pool.query<{ id: string }>(
    `INSERT INTO users (email, password_hash) VALUES ($1, 'not-a-real-hash') RETURNING id`,
    [email],
  );
  return r.rows[0]!.id;
}
