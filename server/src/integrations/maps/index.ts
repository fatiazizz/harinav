import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { GoogleMapsProvider } from './googleMapsProvider.js';
import type { MapsProvider } from './types.js';
import { DailyUsageGuard } from './usageGuard.js';

export type { MapsProvider } from './types.js';

export const mapsUsage = new DailyUsageGuard('google_maps', env.MAPS_DAILY_CALL_CAP);

let provider: MapsProvider | null = null;

/** The configured maps provider. Throws a clear 503 if the server key is missing. */
export function getMapsProvider(): MapsProvider {
  if (provider) return provider;
  // Safety: ordinary test runs must never call (and pay for) the real API.
  if (env.NODE_ENV === 'test' && process.env.HARINAV_LIVE_TESTS !== '1') {
    throw new Error('Real maps provider requested in a test; use setMapsProvider() with a fake.');
  }
  if (!env.GOOGLE_MAPS_SERVER_KEY) {
    throw new AppError(503, 'maps_not_configured', 'Maps are not configured on the server.');
  }
  provider = new GoogleMapsProvider(env.GOOGLE_MAPS_SERVER_KEY, mapsUsage);
  return provider;
}

/** Tests replace the real provider with a fake (never calls Google). */
export function setMapsProvider(p: MapsProvider | null): void {
  provider = p;
}
