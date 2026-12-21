import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

// Load server/.env (git-ignored). Variables already set in the environment win,
// which is how tests and CI point the app at the test database.
dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)), quiet: true });

/** A daily cap; empty or unset means "use the default for this NODE_ENV". */
const cap = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z.coerce.number().int().min(0).optional(),
);

const optionalSecret = z
  .string()
  .trim()
  .transform((v) => (v === '' ? undefined : v))
  .optional();

export const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    APP_ORIGIN: z.url().default('http://localhost:5173'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),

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
    OPENAI_DAILY_CAP_REQUESTS: cap,

    // Cost control: the most paid Google Maps calls the server makes per UTC day,
    // per billing category (docs/API.md "Cost controls"). 0 disables that category.
    // When unset, the defaults below depend on NODE_ENV (CAP_DEFAULTS).
    MAPS_DAILY_CAP_AUTOCOMPLETE: cap,
    MAPS_DAILY_CAP_PLACE_DETAILS: cap,
    MAPS_DAILY_CAP_TEXT_SEARCH: cap,
    MAPS_DAILY_CAP_ROUTES: cap,

    // Test/demo fault fixture (AR-10): make one agent tool fail, e.g. "compute_route:once"
    // (first call of each workflow fails) or "compute_route:always". Refused in production.
    FAULT_INJECT: z
      .string()
      .trim()
      .transform((v) => (v === '' ? undefined : v))
      .pipe(
        z
          .string()
          .regex(
            /^(geocode_place|search_nearby_places|compute_route|estimate_stop_duration):(once|always)$/,
            'use <tool>:once or <tool>:always',
          )
          .optional(),
      )
      .optional(),
  })
  .refine((e) => !(e.NODE_ENV === 'production' && e.FAULT_INJECT), {
    path: ['FAULT_INJECT'],
    message: 'fault injection is not allowed in production',
  });

type Caps = {
  OPENAI_DAILY_CAP_REQUESTS: number;
  MAPS_DAILY_CAP_AUTOCOMPLETE: number;
  MAPS_DAILY_CAP_PLACE_DETAILS: number;
  MAPS_DAILY_CAP_TEXT_SEARCH: number;
  MAPS_DAILY_CAP_ROUTES: number;
};
export type Env = Omit<z.infer<typeof EnvSchema>, keyof Caps> & Caps;

/**
 * Daily caps when not set in the environment (UTC days). Production stays conservative.
 * Local development uses the owner's approved testing values (CP8, 2026-12-21): these
 * are HariNav's own ceilings, not Google Cloud quotas or billing settings.
 */
export const CAP_DEFAULTS: Record<'production' | 'development', Caps> = {
  production: {
    OPENAI_DAILY_CAP_REQUESTS: 300,
    MAPS_DAILY_CAP_AUTOCOMPLETE: 400,
    MAPS_DAILY_CAP_PLACE_DETAILS: 150,
    MAPS_DAILY_CAP_TEXT_SEARCH: 60,
    MAPS_DAILY_CAP_ROUTES: 150,
  },
  development: {
    OPENAI_DAILY_CAP_REQUESTS: 600,
    MAPS_DAILY_CAP_AUTOCOMPLETE: 2000,
    MAPS_DAILY_CAP_PLACE_DETAILS: 1000,
    MAPS_DAILY_CAP_TEXT_SEARCH: 1000,
    MAPS_DAILY_CAP_ROUTES: 1000,
  },
};

function loadEnv(): Env {
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    // Print only variable names and problems, never values.
    const problems = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new Error(
      `Invalid server configuration (see server/.env.example):\n${problems.join('\n')}`,
    );
  }
  const e = parsed.data;
  const defaults = CAP_DEFAULTS[e.NODE_ENV === 'development' ? 'development' : 'production'];
  return {
    ...e,
    OPENAI_DAILY_CAP_REQUESTS: e.OPENAI_DAILY_CAP_REQUESTS ?? defaults.OPENAI_DAILY_CAP_REQUESTS,
    MAPS_DAILY_CAP_AUTOCOMPLETE:
      e.MAPS_DAILY_CAP_AUTOCOMPLETE ?? defaults.MAPS_DAILY_CAP_AUTOCOMPLETE,
    MAPS_DAILY_CAP_PLACE_DETAILS:
      e.MAPS_DAILY_CAP_PLACE_DETAILS ?? defaults.MAPS_DAILY_CAP_PLACE_DETAILS,
    MAPS_DAILY_CAP_TEXT_SEARCH: e.MAPS_DAILY_CAP_TEXT_SEARCH ?? defaults.MAPS_DAILY_CAP_TEXT_SEARCH,
    MAPS_DAILY_CAP_ROUTES: e.MAPS_DAILY_CAP_ROUTES ?? defaults.MAPS_DAILY_CAP_ROUTES,
  };
}

export const env = loadEnv();

/** Database name the app should use: the test database when running tests. */
export const databaseName = env.NODE_ENV === 'test' ? env.DB_TEST_NAME : env.DB_NAME;
