// Display formatting. Distances in kilometres, times in the user's own time zone (DEC-25).

export function formatKm(meters: number): string {
  const km = meters / 1000;
  return `${km < 10 ? km.toFixed(1) : Math.round(km)} km`;
}

export function formatDuration(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

export function formatClock(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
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
