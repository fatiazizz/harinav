import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env.js';
import { generateToken, hashToken } from '../lib/tokens.js';
import {
  ACTIVITY_REFRESH_MS,
  SESSION_COOKIE,
  initialTimes,
  isExpired,
  refreshedExpiry,
  type SessionType,
} from '../modules/sessions/sessionPolicy.js';
import {
  createSession,
  deleteSession,
  findSessionByTokenHash,
  touchSession,
} from '../modules/sessions/sessionRepository.js';

export interface CurrentSession {
  id: string;
  userId: string | null;
  type: SessionType;
  expiresAt: Date;
}

declare module 'express-serve-static-core' {
  interface Request {
    currentSession?: CurrentSession;
  }
}

/**
 * After sign-in, the guest session the browser had (if it holds trips) stays
 * reachable through this second cookie, only so the user can choose which of
 * its trips to move to the account (DEC-18). It is never used as a login.
 */
export const GUEST_COOKIE = 'harinav_guest';

function setCookie(res: Response, token: string, expires: Date, name = SESSION_COOKIE): void {
  res.cookie(name, token, {
    httpOnly: true, // JavaScript in the page cannot read it
    sameSite: 'lax', // not sent on cross-site POSTs (CSRF protection, with the Origin check)
    secure: env.NODE_ENV === 'production',
    path: '/',
    expires,
  });
}

/**
 * Reads the session cookie, if any. A valid session is attached to the request
 * and its idle expiry is extended. An expired session is deleted (with all
 * guest data it owns) and treated as absent.
 */
export async function loadSession(req: Request, res: Response, next: NextFunction): Promise<void> {
  const token: unknown = req.cookies?.[SESSION_COOKIE];
  if (typeof token !== 'string' || token.length === 0 || token.length > 100) return next();

  const row = await findSessionByTokenHash(hashToken(token));
  if (!row) {
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    return next();
  }

  const now = new Date();
  if (isExpired(row.expires_at, row.absolute_expires_at, now)) {
    await deleteSession(row.id);
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    return next();
  }

  let expiresAt = row.expires_at;
  if (now.getTime() - row.last_activity_at.getTime() >= ACTIVITY_REFRESH_MS) {
    expiresAt = refreshedExpiry(row.session_type, row.absolute_expires_at, now);
    await touchSession(row.id, now, expiresAt);
    setCookie(res, token, row.absolute_expires_at ?? expiresAt);
  }

  req.currentSession = { id: row.id, userId: row.user_id, type: row.session_type, expiresAt };
  next();
}

/** Makes sure the request has a session, creating a guest session if needed. */
export async function ensureSession(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (req.currentSession) return next();
  const now = new Date();
  const token = generateToken();
  const times = initialTimes('guest', now);
  const row = await createSession({
    tokenHash: hashToken(token),
    type: 'guest',
    userId: null,
    expiresAt: times.expiresAt,
    absoluteExpiresAt: times.absoluteExpiresAt,
  });
  setCookie(res, token, times.absoluteExpiresAt ?? times.expiresAt);
  req.currentSession = { id: row.id, userId: null, type: 'guest', expiresAt: row.expires_at };
  next();
}

/**
 * Signs the browser in as `userId` with a brand-new session and cookie, so a
 * token known before sign-in is never valid afterwards (session fixation).
 * A previous signed-in session is revoked. A previous guest session that holds
 * trips is kept, only for the consent step; an empty one is deleted.
 */
export async function startAuthenticatedSession(
  req: Request,
  res: Response,
  userId: string,
  guestHasTrips: (sessionId: string) => Promise<boolean>,
): Promise<CurrentSession> {
  const previous = req.currentSession;
  const previousToken: unknown = req.cookies?.[SESSION_COOKIE];
  if (previous?.type === 'authenticated') await deleteSession(previous.id);
  if (previous?.type === 'guest') {
    if (typeof previousToken === 'string' && (await guestHasTrips(previous.id))) {
      setCookie(res, previousToken, previous.expiresAt, GUEST_COOKIE);
    } else {
      await deleteSession(previous.id);
    }
  }
  const now = new Date();
  const token = generateToken();
  const times = initialTimes('authenticated', now);
  const row = await createSession({
    tokenHash: hashToken(token),
    type: 'authenticated',
    userId,
    expiresAt: times.expiresAt,
    absoluteExpiresAt: null,
  });
  setCookie(res, token, times.expiresAt);
  req.currentSession = { id: row.id, userId, type: 'authenticated', expiresAt: row.expires_at };
  return req.currentSession;
}

/** Logout: the session row is deleted (with its history-OFF trips and workflows). */
export async function endSession(req: Request, res: Response): Promise<void> {
  if (req.currentSession) await deleteSession(req.currentSession.id);
  req.currentSession = undefined;
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  res.clearCookie(GUEST_COOKIE, { path: '/' });
}

/** The guest session kept for the consent step, if it is still valid. */
export async function pendingGuestSession(req: Request, res: Response): Promise<string | null> {
  const token: unknown = req.cookies?.[GUEST_COOKIE];
  if (typeof token !== 'string' || token.length === 0 || token.length > 100) return null;
  const row = await findSessionByTokenHash(hashToken(token));
  if (!row || row.session_type !== 'guest') {
    res.clearCookie(GUEST_COOKIE, { path: '/' });
    return null;
  }
  if (isExpired(row.expires_at, row.absolute_expires_at, new Date())) {
    await deleteSession(row.id);
    res.clearCookie(GUEST_COOKIE, { path: '/' });
    return null;
  }
  return row.id;
}

export function forgetGuestSession(res: Response): void {
  res.clearCookie(GUEST_COOKIE, { path: '/' });
}
