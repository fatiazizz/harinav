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

function setCookie(res: Response, token: string, expires: Date): void {
  res.cookie(SESSION_COOKIE, token, {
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
