import { env } from '../../config/env.js';
import { pool } from '../../db/pool.js';
import { AppError } from '../../lib/errors.js';
import { GoogleMapsProvider } from './googleMapsProvider.js';
import type { MapsProvider } from './types.js';
import { DbUsageGuard, MemoryUsageGuard, type UsageLimits } from './usageGuard.js';

export type { MapsProvider } from './types.js';

export const mapsLimits: UsageLimits = {
  places_autocomplete: env.MAPS_DAILY_CAP_AUTOCOMPLETE,
  places_details: env.MAPS_DAILY_CAP_PLACE_DETAILS,
  places_text_search: env.MAPS_DAILY_CAP_TEXT_SEARCH,
  routes_compute: env.MAPS_DAILY_CAP_ROUTES,
};

let provider: MapsProvider | null = null;

/**
 * True if every listed Google category still has allowance today (read-only;
 * nothing is counted). Used to decide whether to offer the manual planner.
 */
export async function mapsAllowanceLeft(skus: (keyof typeof mapsLimits)[]): Promise<boolean> {
  const { rows } = await pool.query<{ sku: string; call_count: number }>(
    `SELECT sku, call_count FROM provider_usage_daily
      WHERE usage_day = (now() AT TIME ZONE 'utc')::date AND sku = ANY($1)`,
    [skus],
  );
  return skus.every((sku) => {
    const cap = mapsLimits[sku] ?? 0;
    const used = rows.find((r) => r.sku === sku)?.call_count ?? 0;
    return cap > 0 && used < cap;
  });
}

/** The configured maps provider. Throws a clear 503 if the server key is missing. */
export function getMapsProvider(): MapsProvider {
  if (provider) return provider;
  // Safety: ordinary test runs must never call (and pay for) the real API.
  const liveTest = env.NODE_ENV === 'test' && process.env.HARINAV_LIVE_TESTS === '1';
  if (env.NODE_ENV === 'test' && !liveTest) {
    throw new Error('Real maps provider requested in a test; use setMapsProvider() with a fake.');
  }
  if (!env.GOOGLE_MAPS_SERVER_KEY) {
    throw new AppError(503, 'maps_not_configured', 'Maps are not configured on the server.');
  }
  // Live tests count in memory so they never write to a database.
  const guard = liveTest
    ? new MemoryUsageGuard('google_maps', mapsLimits)
    : new DbUsageGuard('google_maps', mapsLimits, (sql, params) => pool.query(sql, params));
  provider = new GoogleMapsProvider(env.GOOGLE_MAPS_SERVER_KEY, guard);
  return provider;
}

/** Tests replace the real provider with a fake (never calls Google). */
export function setMapsProvider(p: MapsProvider | null): void {
  provider = p;
}
