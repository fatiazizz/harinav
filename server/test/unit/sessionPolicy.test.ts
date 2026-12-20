import { describe, expect, it } from 'vitest';
import {
  AUTH_IDLE_MS,
  GUEST_ABSOLUTE_MS,
  GUEST_IDLE_MS,
  initialTimes,
  isExpired,
  refreshedExpiry,
} from '../../src/modules/sessions/sessionPolicy.js';
import { generateToken, hashToken } from '../../src/lib/tokens.js';

const now = new Date('2026-12-20T12:00:00Z');

describe('session lifetimes (DEC-15, DEC-16)', () => {
  it('guest: 24 h idle expiry and 7-day absolute limit', () => {
    const t = initialTimes('guest', now);
    expect(t.expiresAt.getTime() - now.getTime()).toBe(GUEST_IDLE_MS);
    expect(t.absoluteExpiresAt!.getTime() - now.getTime()).toBe(GUEST_ABSOLUTE_MS);
  });

  it('registered: 7-day rolling expiry, no absolute limit', () => {
    const t = initialTimes('authenticated', now);
    expect(t.expiresAt.getTime() - now.getTime()).toBe(AUTH_IDLE_MS);
    expect(t.absoluteExpiresAt).toBeNull();
  });

  it('activity never extends a guest session past its absolute limit', () => {
    const absolute = new Date(now.getTime() + 60 * 60 * 1000); // 1 h left
    expect(refreshedExpiry('guest', absolute, now)).toEqual(absolute);
  });

  it('is expired when either the idle or the absolute limit has passed', () => {
    const past = new Date(now.getTime() - 1);
    const future = new Date(now.getTime() + 1000);
    expect(isExpired(past, null, now)).toBe(true);
    expect(isExpired(future, past, now)).toBe(true);
    expect(isExpired(future, future, now)).toBe(false);
  });
});

describe('session tokens', () => {
  it('are long, random and stored only as a hash', () => {
    const a = generateToken();
    const b = generateToken();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(43); // 32 bytes in base64url
    expect(hashToken(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(a)).toBe(hashToken(a));
    expect(hashToken(a)).not.toContain(a);
  });
});
