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
  /** AI planning runs (new requests, answers and retries all start a model run). */
  aiPlanPerIpHour: number;
  aiPlanPerGuestDay: number;
  aiPlanPerUserDay: number;
  /** Sign-in attempts (slows down password guessing). */
  loginPerIpHour: number;
  registerPerIpHour: number;
}

export const DEFAULT_RATE_LIMITS: RateLimitConfig = {
  autocompletePerSessionHour: 300,
  autocompletePerIpHour: 600,
  routePlanPerSessionHour: 60,
  routePlanPerIpHour: 120,
  aiPlanPerIpHour: 30,
  aiPlanPerGuestDay: 20,
  aiPlanPerUserDay: 60,
  loginPerIpHour: 30,
  registerPerIpHour: 10,
};
const DAY = 24 * HOUR;

const bySession = (req: Request) =>
  req.currentSession ? `s:${req.currentSession.id}` : `ip:${ipKeyGenerator(req.ip ?? '')}`;

/** Signed-in users are counted per account (all their devices), guests per session. */
const byAccount = (req: Request) =>
  req.currentSession?.userId ? `u:${req.currentSession.userId}` : bySession(req);

function limiter(
  name: string,
  windowMs: number,
  limit: number | ((req: Request) => number),
  key: 'ip' | 'session' | 'account' | boolean,
): RequestHandler {
  const perKey = key === true ? 'session' : key === false ? 'ip' : key;
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    ...(perKey === 'session' ? { keyGenerator: bySession } : {}),
    ...(perKey === 'account' ? { keyGenerator: byAccount } : {}),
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
    login: [limiter('login_ip', HOUR, config.loginPerIpHour, 'ip')],
    register: [limiter('register_ip', HOUR, config.registerPerIpHour, 'ip')],
    autocomplete: [
      limiter('autocomplete_ip', HOUR, config.autocompletePerIpHour, false),
      limiter('autocomplete_session', HOUR, config.autocompletePerSessionHour, true),
    ],
    routePlan: [
      limiter('route_plan_ip', HOUR, config.routePlanPerIpHour, false),
      limiter('route_plan_session', HOUR, config.routePlanPerSessionHour, true),
    ],
    aiPlan: [
      limiter('ai_plan_ip', HOUR, config.aiPlanPerIpHour, 'ip'),
      limiter(
        'ai_plan_daily',
        DAY,
        (req) => (req.currentSession?.userId ? config.aiPlanPerUserDay : config.aiPlanPerGuestDay),
        'account',
      ),
    ],
  };
}
export type RateLimiters = ReturnType<typeof createRateLimiters>;
