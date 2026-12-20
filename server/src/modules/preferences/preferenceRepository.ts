import type { AppliedPreference } from '../../agent/finalise.js';
import { pool } from '../../db/pool.js';
import type { PreferenceKey } from '../../domain/preferences.js';

export interface StoredPreference {
  key: PreferenceKey;
  value: boolean | number | string;
  isActive: boolean;
  updatedAt: string;
}

interface Row {
  preference_key: PreferenceKey;
  preference_value: boolean | number | string;
  is_active: boolean;
  updated_at: Date;
}

const toDto = (r: Row): StoredPreference => ({
  key: r.preference_key,
  value: r.preference_value,
  isActive: r.is_active,
  updatedAt: r.updated_at.toISOString(),
});

export async function listPreferences(userId: string): Promise<StoredPreference[]> {
  const { rows } = await pool.query<Row>(
    `SELECT preference_key, preference_value, is_active, updated_at
       FROM user_preferences WHERE user_id = $1 ORDER BY preference_key`,
    [userId],
  );
  return rows.map(toDto);
}

/** Saves one preference the user entered or confirmed (it becomes active). */
export async function savePreference(
  userId: string,
  key: PreferenceKey,
  value: boolean | number | string,
): Promise<StoredPreference> {
  const { rows } = await pool.query<Row>(
    `INSERT INTO user_preferences (user_id, preference_key, preference_value, is_active)
     VALUES ($1, $2, $3, true)
     ON CONFLICT (user_id, preference_key) DO UPDATE
       SET preference_value = EXCLUDED.preference_value, is_active = true, updated_at = now()
     RETURNING preference_key, preference_value, is_active, updated_at`,
    [userId, key, JSON.stringify(value)],
  );
  return toDto(rows[0]!);
}

export async function setPreferenceActive(
  userId: string,
  key: PreferenceKey,
  isActive: boolean,
): Promise<StoredPreference | null> {
  const { rows } = await pool.query<Row>(
    `UPDATE user_preferences SET is_active = $3, updated_at = now()
      WHERE user_id = $1 AND preference_key = $2
      RETURNING preference_key, preference_value, is_active, updated_at`,
    [userId, key, isActive],
  );
  return rows[0] ? toDto(rows[0]) : null;
}

/** Hard delete (FR-29). */
export async function deletePreference(userId: string, key: PreferenceKey): Promise<boolean> {
  const { rowCount } = await pool.query(
    'DELETE FROM user_preferences WHERE user_id = $1 AND preference_key = $2',
    [userId, key],
  );
  return (rowCount ?? 0) > 0;
}

/**
 * The preferences planning may use (FR-26, DEC-34): only for a signed-in user
 * whose memory switch is ON, and only active ones. Everyone else gets none.
 */
export async function preferencesForPlanning(userId: string | null): Promise<AppliedPreference[]> {
  if (!userId) return [];
  const { rows } = await pool.query<Row>(
    `SELECT p.preference_key, p.preference_value, p.is_active, p.updated_at
       FROM user_preferences p
       JOIN privacy_settings s ON s.user_id = p.user_id AND s.save_preferences
      WHERE p.user_id = $1 AND p.is_active`,
    [userId],
  );
  return rows.map((r) => ({ key: r.preference_key, value: r.preference_value, source: 'saved' }));
}
