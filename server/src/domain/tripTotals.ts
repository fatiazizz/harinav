/**
 * Trip totals and ETA, calculated in the backend from the route legs and the
 * stop durations (FR-09). Never taken from the AI model.
 */
export interface TotalsInput {
  legs: { distanceMeters: number; durationSeconds: number }[];
  stopMinutes: number[];
  departureTime: Date;
}

export interface TripTotals {
  distanceMeters: number;
  drivingSeconds: number;
  stopMinutes: number;
  totalSeconds: number;
  departureTime: string;
  /** Estimated time of arrival at the destination (ISO 8601, UTC). */
  eta: string;
}

export function computeTotals({ legs, stopMinutes, departureTime }: TotalsInput): TripTotals {
  if (legs.length !== stopMinutes.length + 1) {
    throw new Error('A route with n stops must have n + 1 legs');
  }
  const distanceMeters = legs.reduce((sum, l) => sum + l.distanceMeters, 0);
  const drivingSeconds = legs.reduce((sum, l) => sum + l.durationSeconds, 0);
  const totalStopMinutes = stopMinutes.reduce((sum, m) => sum + m, 0);
  const totalSeconds = drivingSeconds + totalStopMinutes * 60;
  return {
    distanceMeters,
    drivingSeconds,
    stopMinutes: totalStopMinutes,
    totalSeconds,
    departureTime: departureTime.toISOString(),
    eta: new Date(departureTime.getTime() + totalSeconds * 1000).toISOString(),
  };
}
