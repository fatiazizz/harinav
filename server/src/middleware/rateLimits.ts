import type { Request, RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';

const HOUR = 60 * 60 * 1000;

/**
 * Request limits (AR-16, ARCHITECTURE §8). They protect the paid Google and
 * OpenAI quotas and slow down abuse. Values can be lowered in tests.
 */
export interface RateLimitConfig {
  autocompletePerSessionHour: number;
  autocompletePerIpHour: number;
  routePlanPerSessionHour: number;
  routePlanPerIpHour: number;
}

export const DEFAULT_RATE_LIMITS: RateLimitConfig = {
  autocompletePerSessionHour: 300,
  autocompletePerIpHour: 600,
  routePlanPerSessionHour: 60,
  routePlanPerIpHour: 120,
};

const bySession = (req: Request) =>
  req.currentSession ? `s:${req.currentSession.id}` : `ip:${ipKeyGenerator(req.ip ?? '')}`;

function limiter(
  name: string,
  windowMs: number,
  limit: number,
  perSession: boolean,
): RequestHandler {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    ...(perSession ? { keyGenerator: bySession } : {}),
    handler: (_req, res) => {
      res.status(429).json({
        error: {
          code: 'rate_limited',
          message: 'Too many requests. Please wait a little and try again.',
          limit: name,
        },
      });
    },
  });
}

export function createRateLimiters(config: RateLimitConfig) {
  return {
    autocomplete: [
      limiter('autocomplete_ip', HOUR, config.autocompletePerIpHour, false),
      limiter('autocomplete_session', HOUR, config.autocompletePerSessionHour, true),
    ],
    routePlan: [
      limiter('route_plan_ip', HOUR, config.routePlanPerIpHour, false),
      limiter('route_plan_session', HOUR, config.routePlanPerSessionHour, true),
    ],
  };
}
export type RateLimiters = ReturnType<typeof createRateLimiters>;
