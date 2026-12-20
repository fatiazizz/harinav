import type { PoolClient } from 'pg';
import { pool } from '../../db/pool.js';

export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  account_status: 'active' | 'pending_verification' | 'disabled';
}

export interface PrivacySettings {
  saveTripHistory: boolean;
  savePreferences: boolean;
}

/** Emails are compared without case; the address is kept as typed (trimmed). */
export async function findUserByEmail(email: string): Promise<UserRow | null> {
  const { rows } = await pool.query<UserRow>(
    `SELECT id, email, password_hash, account_status FROM users WHERE lower(email) = lower($1)`,
    [email],
  );
  return rows[0] ?? null;
}

export async function findUserById(id: string): Promise<{ id: string; email: string } | null> {
  const { rows } = await pool.query<{ id: string; email: string }>(
    'SELECT id, email FROM users WHERE id = $1',
    [id],
  );
  return rows[0] ?? null;
}

/** Creates the account and its privacy row together, with the user's own choices (DEC-32). */
export async function createUserWithPrivacy(
  client: PoolClient,
  input: { email: string; passwordHash: string; privacy: PrivacySettings },
): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO users (email, password_hash, account_status) VALUES ($1, $2, 'active') RETURNING id`,
    [input.email, input.passwordHash],
  );
  const id = rows[0]!.id;
  await client.query(
    `INSERT INTO privacy_settings (user_id, save_trip_history, save_preferences)
     VALUES ($1, $2, $3)`,
    [id, input.privacy.saveTripHistory, input.privacy.savePreferences],
  );
  return id;
}

export async function recordLogin(userId: string): Promise<void> {
  await pool.query('UPDATE users SET last_login_at = now() WHERE id = $1', [userId]);
}

export async function getPrivacy(userId: string): Promise<PrivacySettings> {
  const { rows } = await pool.query<{ save_trip_history: boolean; save_preferences: boolean }>(
    'SELECT save_trip_history, save_preferences FROM privacy_settings WHERE user_id = $1',
    [userId],
  );
  // No row means the privacy-preserving defaults (both off).
  return {
    saveTripHistory: rows[0]?.save_trip_history ?? false,
    savePreferences: rows[0]?.save_preferences ?? false,
  };
}

export async function updatePrivacy(
  userId: string,
  patch: Partial<PrivacySettings>,
): Promise<PrivacySettings> {
  const { rows } = await pool.query<{ save_trip_history: boolean; save_preferences: boolean }>(
    `INSERT INTO privacy_settings (user_id, save_trip_history, save_preferences)
     VALUES ($1, coalesce($2, false), coalesce($3, false))
     ON CONFLICT (user_id) DO UPDATE SET
       save_trip_history = coalesce($2, privacy_settings.save_trip_history),
       save_preferences  = coalesce($3, privacy_settings.save_preferences),
       updated_at = now()
     RETURNING save_trip_history, save_preferences`,
    [userId, patch.saveTripHistory ?? null, patch.savePreferences ?? null],
  );
  return {
    saveTripHistory: rows[0]!.save_trip_history,
    savePreferences: rows[0]!.save_preferences,
  };
}
