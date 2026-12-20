import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env.js';
import { AppError } from '../lib/errors.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF protection for cookie-based sessions (ARCHITECTURE §8): every request
 * that changes data must come from the app's own origin and, if it has a body,
 * must be JSON. Browsers always send `Origin` on such requests and other sites
 * cannot forge it.
 */
export function requireSameOrigin(req: Request, _res: Response, next: NextFunction): void {
  if (SAFE_METHODS.has(req.method)) return next();
  if (req.get('origin') !== env.APP_ORIGIN) {
    return next(new AppError(403, 'forbidden_origin', 'Request origin not allowed.'));
  }
  const hasBody = Number(req.get('content-length') ?? 0) > 0 || req.get('transfer-encoding');
  if (hasBody && !req.is('application/json')) {
    return next(new AppError(415, 'unsupported_media_type', 'Requests must be JSON.'));
  }
  next();
}
