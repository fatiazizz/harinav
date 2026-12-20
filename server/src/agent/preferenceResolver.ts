import { estimateStopDuration, type StopCategory } from '../domain/stopDurations.js';
import type { AppliedPreference } from './finalise.js';
import type { SaveTripArgs } from './schemas.js';

/**
 * Merges this request with the user's saved preferences (Capability D,
 * FR-26 to FR-28). Deterministic; the model never does this merge.
 *
 * Priority: what this request says → relevant saved preferences → defaults.
 * Relevance:
 * - route options (tolls, highways) always apply;
 * - a preferred stop time applies only to stops without minutes from the user;
 * - a fuel type applies only when the trip has a fuel or charging stop.
 * Every applied preference is listed, with any it overrode for this trip only.
 */
export interface UnusedPreference {
  key: AppliedPreference['key'];
  value: boolean | number | string;
  /** no_fuel_stop: the trip has no fuel or charging stop; no_stops: no stops at all;
   * your_times: the request gave a time for every stop. */
  reason: 'no_fuel_stop' | 'no_stops' | 'your_times';
}

export function resolvePreferences(proposal: SaveTripArgs, saved: AppliedPreference[]) {
  const applied: AppliedPreference[] = [];
  const notes: string[] = [];
  const find = (key: AppliedPreference['key']) => saved.find((p) => p.key === key);

  const route = (key: 'avoid_tolls' | 'avoid_highways', requested: boolean | null): boolean => {
    const stored = find(key);
    if (requested !== null) {
      applied.push({
        key,
        value: requested,
        source: 'request',
        ...(stored && stored.value !== requested ? { overrides: stored.value } : {}),
      });
      return requested;
    }
    if (stored) {
      applied.push({ key, value: stored.value, source: 'saved' });
      return stored.value as boolean;
    }
    return false;
  };
  const avoidTolls = route('avoid_tolls', proposal.avoid_tolls);
  const avoidHighways = route('avoid_highways', proposal.avoid_highways);

  const preferredMinutes = find('preferred_stop_duration_minutes');
  let usedPreferredMinutes = false;
  const durations = proposal.stops.map((s) => {
    if (s.user_minutes === null && preferredMinutes) {
      usedPreferredMinutes = true;
      return { minutes: preferredMinutes.value as number, source: 'preference' as const };
    }
    return estimateStopDuration(s.category as StopCategory, s.user_minutes ?? undefined);
  });
  if (usedPreferredMinutes) {
    applied.push({
      key: 'preferred_stop_duration_minutes',
      value: preferredMinutes!.value,
      source: 'saved',
    });
  }

  const fuel = find('preferred_fuel_type');
  const fuelStops = proposal.stops.filter(
    (s) => s.category === 'gas_station' || s.category === 'ev_charging',
  );
  // Saved preferences that did not shape this trip are listed too, with the reason (R05).
  const unused: UnusedPreference[] = [];
  if (fuel && fuelStops.length > 0) {
    const wantsGas = fuelStops.some((s) => s.category === 'gas_station');
    const wantsCharge = fuelStops.some((s) => s.category === 'ev_charging');
    const savedElectric = fuel.value === 'electric';
    if ((savedElectric && wantsGas) || (!savedElectric && wantsCharge)) {
      // The request asked for a different kind of fuel stop: it wins, for this trip only.
      applied.push({
        key: 'preferred_fuel_type',
        value: savedElectric ? 'gasoline' : 'electric',
        source: 'request',
        overrides: fuel.value,
      });
    } else {
      applied.push({ key: 'preferred_fuel_type', value: fuel.value, source: 'saved' });
    }
  } else if (fuel) {
    unused.push({ key: 'preferred_fuel_type', value: fuel.value, reason: 'no_fuel_stop' });
  }
  if (preferredMinutes && !usedPreferredMinutes) {
    unused.push({
      key: 'preferred_stop_duration_minutes',
      value: preferredMinutes.value,
      reason: proposal.stops.length === 0 ? 'no_stops' : 'your_times',
    });
  }

  return { avoidTolls, avoidHighways, durations, applied, unused, notes };
}
