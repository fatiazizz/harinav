import { getMapsProvider } from '../../integrations/maps/index.js';
import type { MapsProvider } from '../../integrations/maps/types.js';

/**
 * Google's current names for stored place IDs (CP8-UAT-09, DEC-46 revised). Saved plans
 * and history keep only place IDs and the user's own labels; a name is fetched when it
 * is shown and lives only in the response. At most `max` places per request (cost
 * control); a place that cannot be looked up (removed by Google, limit reached, no
 * maps configured) simply has no name, and the user's label is shown instead.
 */
export const FRESH_NAMES_MAX = 12;

export async function freshNames(
  placeIds: (string | null | undefined)[],
  maps: MapsProvider | null = defaultMaps(),
  max = FRESH_NAMES_MAX,
): Promise<Map<string, { name: string; address: string }>> {
  const out = new Map<string, { name: string; address: string }>();
  if (!maps) return out;
  const ids = [...new Set(placeIds.filter((x): x is string => !!x))].slice(0, max);
  await Promise.all(
    ids.map(async (placeId) => {
      try {
        const found = await maps.placeName({ placeId }, { timeoutMs: 4000 });
        if (found.name) out.set(placeId, found);
      } catch {
        // Unavailable or outdated place ID: fall back to the user's label.
      }
    }),
  );
  return out;
}

function defaultMaps(): MapsProvider | null {
  try {
    return getMapsProvider();
  } catch {
    return null;
  }
}
