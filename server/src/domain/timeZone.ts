/**
 * Time-zone arithmetic with the built-in Intl API (no date library).
 * Times are read in the user's own time zone (DEC-25); the browser sends its
 * IANA zone name, e.g. "America/St_Johns".
 */

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

interface WallClock {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
}

/** The wall-clock reading in `tz` at `instant`. */
export function wallClockAt(instant: Date, tz: string): WallClock {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
  };
}

/** Offset of `tz` from UTC at `instant`, in milliseconds (local − UTC). */
function offsetMs(instant: Date, tz: string): number {
  const w = wallClockAt(instant, tz);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute);
  const truncated = instant.getTime() - (instant.getTime() % 60_000);
  return asUtc - truncated;
}

/**
 * The instant at which the clock in `tz` shows the given wall-clock time.
 * Handles daylight-saving changes: a time skipped by a spring-forward gap is
 * moved forward by the gap; an ambiguous fall-back time uses the first one.
 */
export function instantFromWallClock(w: WallClock, tz: string): Date {
  const guess = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute);
  // Two candidates, using the offset before and after any transition nearby.
  const a = guess - offsetMs(new Date(guess), tz);
  const b = guess - offsetMs(new Date(a), tz);
  const shows = (t: number) => {
    const c = wallClockAt(new Date(t), tz);
    return (
      c.year === w.year &&
      c.month === w.month &&
      c.day === w.day &&
      c.hour === w.hour &&
      c.minute === w.minute
    );
  };
  const valid = [a, b].filter(shows);
  // Normal or ambiguous (fall back): the earliest matching instant.
  // In a spring-forward gap no instant matches: use the later one (moved forward).
  return new Date(valid.length > 0 ? Math.min(...valid) : Math.max(a, b));
}

/** Adds whole days to a calendar date (no time-zone effects). */
export function addDays(w: WallClock, days: number): WallClock {
  const d = new Date(Date.UTC(w.year, w.month - 1, w.day + days));
  return { ...w, year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}
