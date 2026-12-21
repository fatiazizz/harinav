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

/** Production (and test) defaults: conservative. */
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

/**
 * Local development (owner's CP8 decision, 2026-12-21): one tester on one machine runs
 * many planning sessions, so the per-hour and per-day request limits are higher. The
 * paid-call ceilings stay in force (daily provider caps, agent step and time budgets),
 * and sign-in limits stay as in production.
 */
export const DEVELOPMENT_RATE_LIMITS: RateLimitConfig = {
  ...DEFAULT_RATE_LIMITS,
  autocompletePerSessionHour: 1000,
  autocompletePerIpHour: 2000,
  routePlanPerSessionHour: 200,
  routePlanPerIpHour: 400,
  aiPlanPerIpHour: 120,
  aiPlanPerGuestDay: 150,
  aiPlanPerUserDay: 300,
  registerPerIpHour: 30,
};

export function defaultRateLimits(nodeEnv: string): RateLimitConfig {
  return nodeEnv === 'development' ? DEVELOPMENT_RATE_LIMITS : DEFAULT_RATE_LIMITS;
}

/** What the user is told for each limit: which allowance, in plain words. */
const LIMIT_WORDING: Record<string, string> = {
  login_ip: 'Too many sign-in attempts from this network.',
  register_ip: 'Too many new accounts from this network.',
  autocomplete_ip: 'Too many place searches from this network.',
  autocomplete_session: 'Too many place searches.',
  route_plan_ip: 'Too many route calculations from this network.',
  route_plan_session: 'Too many route calculations.',
  ai_plan_ip: "This network has used this hour's AI planning requests.",
  ai_plan_daily: "You have used today's AI planning requests.",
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
    // CP8-UAT-07: say which allowance ran out and when it is back. A temporary limit
    // (this one, in memory) is different from a daily provider cap (code daily_limit).
    handler: (req, res) => {
      const reset = (req as Request & { rateLimit?: { resetTime?: Date } }).rateLimit?.resetTime;
      const retryAfterSeconds = reset
        ? Math.max(1, Math.ceil((reset.getTime() - Date.now()) / 1000))
        : null;
      const wait = retryAfterSeconds
        ? retryAfterSeconds < 90
          ? 'in about a minute'
          : `in about ${Math.ceil(retryAfterSeconds / 60)} minutes`
        : 'a little later';
      res.status(429).json({
        error: {
          code: 'rate_limited',
          message: `${LIMIT_WORDING[name] ?? 'Too many requests.'} Please try again ${wait}.`,
          limit: name,
          retryAfterSeconds,
          resetAt: reset ? reset.toISOString() : null,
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
