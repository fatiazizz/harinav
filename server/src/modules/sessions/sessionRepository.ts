import { pool } from '../../db/pool.js';
import type { SessionType } from './sessionPolicy.js';

export interface SessionRow {
  id: string;
  user_id: string | null;
  session_type: SessionType;
  last_activity_at: Date;
  expires_at: Date;
  absolute_expires_at: Date | null;
}

const COLUMNS = 'id, user_id, session_type, last_activity_at, expires_at, absolute_expires_at';

export async function findSessionByTokenHash(tokenHash: string): Promise<SessionRow | null> {
  const result = await pool.query<SessionRow>(
    `SELECT ${COLUMNS} FROM sessions WHERE token_hash = $1`,
    [tokenHash],
  );
  return result.rows[0] ?? null;
}

export async function createSession(input: {
  tokenHash: string;
  type: SessionType;
  userId: string | null;
  expiresAt: Date;
  absoluteExpiresAt: Date | null;
}): Promise<SessionRow> {
  const result = await pool.query<SessionRow>(
    `INSERT INTO sessions (token_hash, session_type, user_id, expires_at, absolute_expires_at)
     VALUES ($1, $2, $3, $4, $5) RETURNING ${COLUMNS}`,
    [input.tokenHash, input.type, input.userId, input.expiresAt, input.absoluteExpiresAt],
  );
  return result.rows[0]!;
}

export async function touchSession(id: string, now: Date, expiresAt: Date): Promise<void> {
  await pool.query('UPDATE sessions SET last_activity_at = $2, expires_at = $3 WHERE id = $1', [
    id,
    now,
    expiresAt,
  ]);
}

/** Deleting a session also deletes everything it owns (guest trips, workflows) by cascade. */
export async function deleteSession(id: string): Promise<void> {
  await pool.query('DELETE FROM sessions WHERE id = $1', [id]);
}
