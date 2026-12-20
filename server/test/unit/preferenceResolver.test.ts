import { describe, expect, it } from 'vitest';
import { resolvePreferences } from '../../src/agent/preferenceResolver.js';
import type { AppliedPreference } from '../../src/agent/finalise.js';
import { PREFERENCE_VALUES, isPreferenceKey } from '../../src/domain/preferences.js';
import { proposal } from '../helpers/scriptedModel.js';
import type { SaveTripArgs } from '../../src/agent/schemas.js';

const P = (over: Record<string, unknown> = {}) => proposal(over) as unknown as SaveTripArgs;
const stop = (category: string, user_minutes: number | null = null) => ({
  ref: 'place:2',
  label: category,
  category,
  user_minutes,
});
const saved = (key: AppliedPreference['key'], value: AppliedPreference['value']) => ({
  key,
  value,
  source: 'saved' as const,
});

describe('preference resolver (FR-26 to FR-28)', () => {
  it('uses defaults and records nothing when there are no preferences', () => {
    const r = resolvePreferences(P(), []);
    expect(r).toMatchObject({ avoidTolls: false, avoidHighways: false, applied: [], notes: [] });
  });

  it('applies saved route options', () => {
    const r = resolvePreferences(P(), [saved('avoid_tolls', true), saved('avoid_highways', true)]);
    expect(r.avoidTolls).toBe(true);
    expect(r.avoidHighways).toBe(true);
    expect(r.applied.map((a) => a.source)).toEqual(['saved', 'saved']);
  });

  it('this request wins over a saved value and records what it replaced', () => {
    const r = resolvePreferences(P({ avoid_highways: false }), [saved('avoid_highways', true)]);
    expect(r.avoidHighways).toBe(false);
    expect(r.applied).toContainEqual({
      key: 'avoid_highways',
      value: false,
      source: 'request',
      overrides: true,
    });
  });

  it('a saved stop time fills only stops without the user’s own minutes', () => {
    const r = resolvePreferences(P({ stops: [stop('coffee'), stop('pharmacy', 20)] }), [
      saved('preferred_stop_duration_minutes', 25),
    ]);
    expect(r.durations).toEqual([
      { minutes: 25, source: 'preference' },
      expect.objectContaining({ minutes: 20, source: 'user' }),
    ]);
    expect(r.applied).toContainEqual(saved('preferred_stop_duration_minutes', 25));
  });

  it('records no stop-time preference when every stop has the user’s minutes', () => {
    const r = resolvePreferences(P({ stops: [stop('coffee', 10)] }), [
      saved('preferred_stop_duration_minutes', 25),
    ]);
    expect(r.applied).toEqual([]);
  });

  it('a fuel type applies only to a trip with a fuel or charging stop', () => {
    const fuel = [saved('preferred_fuel_type', 'diesel')];
    expect(resolvePreferences(P({ stops: [stop('coffee')] }), fuel).applied).toEqual([]);
    expect(resolvePreferences(P({ stops: [stop('gas_station')] }), fuel).applied).toEqual(fuel);
  });

  it('an explicit request for a different fuel is shown as an override, not as the saved value (R05)', () => {
    const ev = resolvePreferences(P({ stops: [stop('gas_station')] }), [
      saved('preferred_fuel_type', 'electric'),
    ]);
    expect(ev.applied).toEqual([
      { key: 'preferred_fuel_type', value: 'gasoline', source: 'request', overrides: 'electric' },
    ]);
    const gas = resolvePreferences(P({ stops: [stop('ev_charging')] }), [
      saved('preferred_fuel_type', 'regular'),
    ]);
    expect(gas.applied).toEqual([
      { key: 'preferred_fuel_type', value: 'electric', source: 'request', overrides: 'regular' },
    ]);
  });

  it('a matching fuel stop applies the saved value', () => {
    const r = resolvePreferences(P({ stops: [stop('ev_charging')] }), [
      saved('preferred_fuel_type', 'electric'),
    ]);
    expect(r.applied).toEqual([{ key: 'preferred_fuel_type', value: 'electric', source: 'saved' }]);
  });

  it('lists saved preferences that were not used, with the reason (R05)', () => {
    const r = resolvePreferences(P({ stops: [{ ...stop('coffee'), user_minutes: 7 }] }), [
      saved('preferred_fuel_type', 'electric'),
      saved('preferred_stop_duration_minutes', 20),
    ]);
    expect(r.applied).toEqual([]);
    expect(r.unused).toEqual([
      { key: 'preferred_fuel_type', value: 'electric', reason: 'no_fuel_stop' },
      { key: 'preferred_stop_duration_minutes', value: 20, reason: 'your_times' },
    ]);
  });
});

describe('preference allowlist (DL-05)', () => {
  it('knows only the four approved keys', () => {
    expect(Object.keys(PREFERENCE_VALUES).sort()).toEqual([
      'avoid_highways',
      'avoid_tolls',
      'preferred_fuel_type',
      'preferred_stop_duration_minutes',
    ]);
    expect(isPreferenceKey('home_address')).toBe(false);
  });

  it('rejects values outside each field’s range', () => {
    expect(PREFERENCE_VALUES.avoid_tolls.safeParse('yes').success).toBe(false);
    expect(PREFERENCE_VALUES.preferred_stop_duration_minutes.safeParse(4).success).toBe(false);
    expect(PREFERENCE_VALUES.preferred_stop_duration_minutes.safeParse(121).success).toBe(false);
    expect(PREFERENCE_VALUES.preferred_stop_duration_minutes.safeParse(30.5).success).toBe(false);
    expect(PREFERENCE_VALUES.preferred_fuel_type.safeParse('hydrogen').success).toBe(false);
    expect(PREFERENCE_VALUES.preferred_fuel_type.safeParse('electric').success).toBe(true);
  });
});
