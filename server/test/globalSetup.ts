// Runs once before all tests: rebuilds the TEST database from the migrations so
// every run starts from a clean, known schema. The dev database is never touched.
export default async function setup(): Promise<void> {
  process.env.NODE_ENV = 'test';
  const { resetTestDatabase, runMigrations } = await import('../src/db/migrate.js');
  const { env } = await import('../src/config/env.js');
  await resetTestDatabase();
  await runMigrations(env.DB_TEST_NAME, () => {});
}
