import { addDays, instantFromWallClock, wallClockAt } from './timeZone.js';

/**
 * A time the user stated, as extracted by the AI model. The model only
 * reports what was said ("in 40 minutes", "by 5:30 pm"); the backend turns it
 * into an exact instant in the user's time zone (FR-20, DEC-25).
 */
export type TimeSpec =
  | { kind: 'relative'; minutes: number }
  | { kind: 'clock'; time: string; day: 'today' | 'tomorrow' };

export type ResolvedTime =
  { ok: true; at: Date } | { ok: false; reason: 'in_the_past' | 'invalid_time' };

const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function resolveTime(spec: TimeSpec, now: Date, timeZone: string): ResolvedTime {
  if (spec.kind === 'relative') {
    if (!Number.isInteger(spec.minutes) || spec.minutes < 0 || spec.minutes > 7 * 24 * 60) {
      return { ok: false, reason: 'invalid_time' };
    }
    return { ok: true, at: new Date(now.getTime() + spec.minutes * 60_000) };
  }
  const match = CLOCK.exec(spec.time);
  if (!match) return { ok: false, reason: 'invalid_time' };
  const today = wallClockAt(now, timeZone);
  const date = spec.day === 'tomorrow' ? addDays(today, 1) : today;
  const at = instantFromWallClock(
    { ...date, hour: Number(match[1]), minute: Number(match[2]) },
    timeZone,
  );
  // "by 5 pm" said at 6 pm is not silently moved to tomorrow: ask instead.
  if (at.getTime() <= now.getTime()) return { ok: false, reason: 'in_the_past' };
  return { ok: true, at };
}

/** "5:30 PM" in the user's time zone, for messages. */
export function formatClock(at: Date, timeZone: string): string {
  return at.toLocaleTimeString('en-US', { timeZone, hour: 'numeric', minute: '2-digit' });
}
