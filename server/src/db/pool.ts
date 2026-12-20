import pg from 'pg';
import { databaseName, env } from '../config/env.js';

// The application connects as the least-privilege role (harinav_app): it can
// read and write rows but cannot create, alter or drop tables (AR-15).
export const pool = new pg.Pool({
  host: env.DB_HOST,
  port: env.DB_PORT,
  database: databaseName,
  user: env.DB_APP_USER,
  password: env.DB_APP_PASSWORD,
  max: 10,
  connectionTimeoutMillis: 5_000,
});

export async function checkDatabase(): Promise<boolean> {
  try {
    await pool.query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}
