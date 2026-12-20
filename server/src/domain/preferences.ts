import { z } from 'zod';

/**
 * The only long-term preferences HariNav keeps (DEC-35): structured values,
 * no free text, nothing inferred. The database enforces the same rules
 * (migration 001 CHECK on user_preferences).
 */
export const PREFERENCE_VALUES = {
  avoid_tolls: z.boolean(),
  avoid_highways: z.boolean(),
  preferred_stop_duration_minutes: z.number().int().min(5).max(120),
  preferred_fuel_type: z.enum(['regular', 'premium', 'diesel', 'electric']),
} as const;

export type PreferenceKey = keyof typeof PREFERENCE_VALUES;
export const PREFERENCE_KEYS = Object.keys(PREFERENCE_VALUES) as PreferenceKey[];

export function isPreferenceKey(k: string): k is PreferenceKey {
  return (PREFERENCE_KEYS as string[]).includes(k);
}
