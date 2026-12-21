// Display formatting. Distances in kilometres, times in the user's own time zone (DEC-25).

/**
 * One decimal below 100 km everywhere (summaries, alternatives, progress, navigation),
 * so the same distance never reads "10.4 km" in one place and "10 km" in another
 * (CP8-UAT-06). Whole kilometres only for long trips.
 */
export function formatKm(meters: number): string {
  const km = meters / 1000;
  return `${km < 100 ? km.toFixed(1) : Math.round(km)} km`;
}

export function formatDuration(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/**
 * A time in the user's own time zone; with the date when it is not today (a trip that
 * crosses midnight or lasts several days, CP8-UAT-06).
 */
export function formatClock(iso: string, now: Date = new Date()): string {
  const t = new Date(iso);
  const time = t.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (t.toDateString() === now.toDateString()) return time;
  const day = t.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  return `${time} (${day})`;
}

/**
 * How a planned arrival compares with the deadline, from unrounded values: the backend's
 * spare minutes are whole minutes rounded down, so 0 means "less than a minute".
 */
export function spareText(spareMinutes: number): string {
  if (spareMinutes <= 0) return 'right at your deadline, with less than a minute to spare';
  return `${spareMinutes} min before your deadline`;
}

export const CATEGORY_LABELS: Record<string, string> = {
  coffee: 'Coffee',
  gas_station: 'Gas station',
  ev_charging: 'EV charging',
  pharmacy: 'Pharmacy',
  grocery: 'Grocery',
  fast_food: 'Fast food',
  restaurant: 'Restaurant',
  atm: 'ATM',
  other: 'Other',
};
