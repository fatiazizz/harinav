import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

// Load server/.env (git-ignored). Variables already set in the environment win,
// which is how tests and CI point the app at the test database.
dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)), quiet: true });

const optionalSecret = z
  .string()
  .trim()
  .transform((v) => (v === '' ? undefined : v))
  .optional();

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  APP_ORIGIN: z.url().default('http://localhost:5173'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  DB_HOST: z.string().default('localhost'),
  DB_PORT: z.coerce.number().int().default(5432),
  DB_NAME: z.string().min(1),
  DB_TEST_NAME: z.string().min(1).default('harinav_test'),
  DB_APP_USER: z.string().min(1),
  DB_APP_PASSWORD: z.string().min(1),
  DB_MIGRATOR_USER: z.string().min(1),
  DB_MIGRATOR_PASSWORD: z.string().min(1),

  // External providers. Optional during Phase 0; features that need them report
  // "not configured" instead of crashing.
  GOOGLE_MAPS_SERVER_KEY: optionalSecret,
  OPENAI_API_KEY: optionalSecret,
  OPENAI_MODEL: z.string().default('gpt-5.4-mini'),
  // Cost control: the most OpenAI requests (agent turns) per UTC day.
  OPENAI_DAILY_CAP_REQUESTS: z.coerce.number().int().min(0).default(300),

  // Cost control: the most paid Google Maps calls the server makes per UTC day,
  // per billing category (docs/API.md "Cost controls"). 0 disables that category.
  MAPS_DAILY_CAP_AUTOCOMPLETE: z.coerce.number().int().min(0).default(400),
  MAPS_DAILY_CAP_PLACE_DETAILS: z.coerce.number().int().min(0).default(150),
  MAPS_DAILY_CAP_TEXT_SEARCH: z.coerce.number().int().min(0).default(60),
  MAPS_DAILY_CAP_ROUTES: z.coerce.number().int().min(0).default(150),
});

export type Env = z.infer<typeof EnvSchema>;

function loadEnv(): Env {
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    // Print only variable names and problems, never values.
    const problems = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new Error(
      `Invalid server configuration (see server/.env.example):\n${problems.join('\n')}`,
    );
  }
  return parsed.data;
}

export const env = loadEnv();

/** Database name the app should use: the test database when running tests. */
export const databaseName = env.NODE_ENV === 'test' ? env.DB_TEST_NAME : env.DB_NAME;
