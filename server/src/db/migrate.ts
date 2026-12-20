import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { env } from '../config/env.js';

// Minimal migration runner: applies server/src/db/migrations/*.sql in name order,
// each in its own transaction, and records applied files in schema_migrations.
// It connects as the migrator role, which owns the tables.

const migrationsDir = fileURLToPath(new URL('./migrations/', import.meta.url));

export async function runMigrations(database: string, log = console.log): Promise<string[]> {
  const client = new pg.Client({
    host: env.DB_HOST,
    port: env.DB_PORT,
    database,
    user: env.DB_MIGRATOR_USER,
    password: env.DB_MIGRATOR_PASSWORD,
  });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    const done = new Set(
      (await client.query<{ version: string }>('SELECT version FROM schema_migrations')).rows.map(
        (r) => r.version,
      ),
    );
    const files = (await readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await readFile(migrationsDir + file, 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} failed: ${(error as Error).message}`);
      }
      applied.push(file);
      log(`applied ${file}`);
    }
    if (applied.length === 0) log(`database "${database}" is up to date`);
    return applied;
  } finally {
    await client.end();
  }
}

/** Drops every table in the public schema. Only ever used on the test database. */
export async function resetTestDatabase(): Promise<void> {
  if (env.DB_TEST_NAME === env.DB_NAME) throw new Error('Refusing to reset: test DB equals dev DB');
  const client = new pg.Client({
    host: env.DB_HOST,
    port: env.DB_PORT,
    database: env.DB_TEST_NAME,
    user: env.DB_MIGRATOR_USER,
    password: env.DB_MIGRATOR_PASSWORD,
  });
  await client.connect();
  try {
    await client.query(`DO $$ DECLARE t record; BEGIN
      FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
        EXECUTE format('DROP TABLE IF EXISTS public.%I CASCADE', t.tablename);
      END LOOP;
      -- Trigger functions created by migrations (owned by the migrator).
      FOR t IN SELECT p.oid::regprocedure AS sig FROM pg_proc p
                 JOIN pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname = 'public' AND pg_get_userbyid(p.proowner) = current_user LOOP
        EXECUTE format('DROP FUNCTION IF EXISTS %s CASCADE', t.sig);
      END LOOP; END $$;`);
  } finally {
    await client.end();
  }
}

// Run directly: `npm run db:migrate` (dev DB) or `npm run db:migrate:test`.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const target = process.argv.includes('--test') ? env.DB_TEST_NAME : env.DB_NAME;
  runMigrations(target).catch((error: unknown) => {
    console.error((error as Error).message);
    process.exitCode = 1;
  });
}
