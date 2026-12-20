import { describe, expect, it } from 'vitest';
import { formatClock, resolveTime } from '../../src/domain/deadline.js';
import { instantFromWallClock, isValidTimeZone } from '../../src/domain/timeZone.js';

const NL = 'America/St_Johns'; // UTC−3:30 in winter, −2:30 in summer
const now = new Date('2026-12-20T16:00:00Z'); // 12:30 local in St. John's

describe('resolveTime (DEC-25: user time zone, relative and clock times)', () => {
  it('resolves a relative time from now', () => {
    expect(resolveTime({ kind: 'relative', minutes: 40 }, now, NL)).toEqual({
      ok: true,
      at: new Date('2026-12-20T16:40:00Z'),
    });
  });

  it('reads a clock time in the user’s own time zone, including half-hour offsets', () => {
    const r = resolveTime({ kind: 'clock', time: '17:30', day: 'today' }, now, NL);
    expect(r).toEqual({ ok: true, at: new Date('2026-12-20T21:00:00Z') });
    expect(formatClock(new Date('2026-12-20T21:00:00Z'), NL)).toBe('5:30 PM');
  });

  it('handles "tomorrow" and other zones', () => {
    expect(resolveTime({ kind: 'clock', time: '08:00', day: 'tomorrow' }, now, NL)).toEqual({
      ok: true,
      at: new Date('2026-12-21T11:30:00Z'),
    });
    // In Tokyo it is already 01:00 on 21 Dec, so "17:30 today" is 08:30 UTC on the 21st.
    expect(resolveTime({ kind: 'clock', time: '17:30', day: 'today' }, now, 'Asia/Tokyo')).toEqual({
      ok: true,
      at: new Date('2026-12-21T08:30:00Z'),
    });
  });

  it('does not silently move a past clock time to tomorrow', () => {
    expect(resolveTime({ kind: 'clock', time: '09:00', day: 'today' }, now, NL)).toEqual({
      ok: false,
      reason: 'in_the_past',
    });
  });

  it('rejects malformed values', () => {
    expect(resolveTime({ kind: 'clock', time: '25:00', day: 'today' }, now, NL).ok).toBe(false);
    expect(resolveTime({ kind: 'clock', time: '5pm', day: 'today' }, now, NL).ok).toBe(false);
    expect(resolveTime({ kind: 'relative', minutes: -5 }, now, NL).ok).toBe(false);
  });
});

describe('instantFromWallClock across daylight-saving changes', () => {
  it('moves a time inside the spring-forward gap forward', () => {
    // St. John's: 2026-03-08 02:00 NST jumps to 03:00 NDT; 02:30 does not exist.
    const at = instantFromWallClock({ year: 2026, month: 3, day: 8, hour: 2, minute: 30 }, NL);
    expect(at.toISOString()).toBe('2026-03-08T06:00:00.000Z'); // 03:30 NDT
  });

  it('uses the first occurrence of an ambiguous fall-back time', () => {
    // New York: 2026-11-01 01:30 happens twice (EDT then EST).
    const at = instantFromWallClock(
      { year: 2026, month: 11, day: 1, hour: 1, minute: 30 },
      'America/New_York',
    );
    expect(at.toISOString()).toBe('2026-11-01T05:30:00.000Z');
  });

  it('validates time-zone names', () => {
    expect(isValidTimeZone(NL)).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
  });
});
