import { describe, expect, it } from 'vitest';
import { DEFAULT_STOP_MINUTES, estimateStopDuration } from '../../src/domain/stopDurations.js';
import { computeTotals } from '../../src/domain/tripTotals.js';

describe('estimateStopDuration (DEC-26)', () => {
  it('uses the rules table, labelled as an estimate', () => {
    expect(estimateStopDuration('coffee')).toEqual({ minutes: 10, source: 'estimated' });
    expect(estimateStopDuration('restaurant')).toEqual({ minutes: 45, source: 'estimated' });
    expect(DEFAULT_STOP_MINUTES.ev_charging).toBe(30);
  });

  it("lets the user's own number win", () => {
    expect(estimateStopDuration('restaurant', 20)).toEqual({ minutes: 20, source: 'user' });
  });
});

describe('computeTotals (FR-09)', () => {
  const departure = new Date('2026-12-21T14:00:00Z');

  it('sums legs and stop time and derives the ETA', () => {
    const t = computeTotals({
      legs: [
        { distanceMeters: 4000, durationSeconds: 600 },
        { distanceMeters: 6000, durationSeconds: 900 },
        { distanceMeters: 2500, durationSeconds: 300 },
      ],
      stopMinutes: [10, 25],
      departureTime: departure,
    });
    expect(t.distanceMeters).toBe(12500);
    expect(t.drivingSeconds).toBe(1800);
    expect(t.stopMinutes).toBe(35);
    expect(t.totalSeconds).toBe(1800 + 35 * 60);
    expect(t.eta).toBe('2026-12-21T15:05:00.000Z');
  });

  it('works with no stops', () => {
    const t = computeTotals({
      legs: [{ distanceMeters: 5529, durationSeconds: 660 }],
      stopMinutes: [],
      departureTime: departure,
    });
    expect(t.eta).toBe('2026-12-21T14:11:00.000Z');
  });

  it('refuses legs that do not match the stops', () => {
    expect(() =>
      computeTotals({
        legs: [{ distanceMeters: 1, durationSeconds: 1 }],
        stopMinutes: [10],
        departureTime: departure,
      }),
    ).toThrow();
  });
});
