/** Stop categories the app understands (ARCHITECTURE §4.2). */
export const STOP_CATEGORIES = [
  'coffee',
  'gas_station',
  'ev_charging',
  'pharmacy',
  'grocery',
  'fast_food',
  'restaurant',
  'atm',
  'other',
] as const;
export type StopCategory = (typeof STOP_CATEGORIES)[number];

/** Estimated minutes spent at a stop when the user gives none (DEC-26). */
export const DEFAULT_STOP_MINUTES: Record<StopCategory, number> = {
  coffee: 10,
  gas_station: 10,
  ev_charging: 30,
  pharmacy: 10,
  grocery: 25,
  fast_food: 15,
  restaurant: 45,
  atm: 5,
  other: 15,
};

/** 'preference': the user's saved preferred stop time (Capability D). */
export type DurationSource = 'user' | 'estimated' | 'preference';

/** The user's own number always wins; otherwise the rules table (labelled an estimate). */
export function estimateStopDuration(
  category: StopCategory,
  userMinutes?: number,
): { minutes: number; source: DurationSource } {
  if (userMinutes !== undefined) return { minutes: userMinutes, source: 'user' };
  return { minutes: DEFAULT_STOP_MINUTES[category], source: 'estimated' };
}
