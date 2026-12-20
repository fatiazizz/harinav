// Session lifetimes (DEC-15, DEC-16).
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export const SESSION_COOKIE = 'harinav_sid';
export const GUEST_IDLE_MS = 24 * HOUR_MS; // expires after 24 h without activity
export const GUEST_ABSOLUTE_MS = 7 * DAY_MS; // and never lives longer than 7 days
export const AUTH_IDLE_MS = 7 * DAY_MS; // registered: 7-day rolling window
/** Avoid a database write on every request: refresh activity at most once a minute. */
export const ACTIVITY_REFRESH_MS = 60 * 1000;

export type SessionType = 'guest' | 'authenticated';

export interface SessionTimes {
  expiresAt: Date;
  absoluteExpiresAt: Date | null;
}

export function initialTimes(type: SessionType, now: Date): SessionTimes {
  if (type === 'guest') {
    return {
      expiresAt: new Date(now.getTime() + GUEST_IDLE_MS),
      absoluteExpiresAt: new Date(now.getTime() + GUEST_ABSOLUTE_MS),
    };
  }
  return { expiresAt: new Date(now.getTime() + AUTH_IDLE_MS), absoluteExpiresAt: null };
}

/** New idle expiry after activity; a guest session never extends past its absolute limit. */
export function refreshedExpiry(type: SessionType, absolute: Date | null, now: Date): Date {
  const idle = new Date(now.getTime() + (type === 'guest' ? GUEST_IDLE_MS : AUTH_IDLE_MS));
  return absolute && absolute < idle ? absolute : idle;
}

export function isExpired(expiresAt: Date, absolute: Date | null, now: Date): boolean {
  return expiresAt <= now || (absolute !== null && absolute <= now);
}
