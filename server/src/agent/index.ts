import { env } from '../config/env.js';
import { pool } from '../db/pool.js';
import { AppError } from '../lib/errors.js';
import { DbUsageGuard, MemoryUsageGuard } from '../integrations/maps/usageGuard.js';
import type { ModelAdapter } from './modelAdapter.js';
import { OpenAIAdapter } from './openaiAdapter.js';

let adapter: ModelAdapter | null = null;

/** The configured language model. Throws a clear 503 if the OpenAI key is missing. */
export function getModelAdapter(): ModelAdapter {
  if (adapter) return adapter;
  // Safety: ordinary test runs must never call (and pay for) the real model.
  const liveTest = env.NODE_ENV === 'test' && process.env.HARINAV_LIVE_TESTS === '1';
  if (env.NODE_ENV === 'test' && !liveTest) {
    throw new Error('Real model requested in a test; use setModelAdapter() with a fake.');
  }
  if (!env.OPENAI_API_KEY) {
    throw new AppError(503, 'ai_not_configured', 'AI planning is not configured on the server.');
  }
  const limits = { openai_requests: env.OPENAI_DAILY_CAP_REQUESTS };
  const guard = liveTest
    ? new MemoryUsageGuard('openai', limits)
    : new DbUsageGuard('openai', limits, (sql, params) => pool.query(sql, params));
  adapter = new OpenAIAdapter({ apiKey: env.OPENAI_API_KEY, model: env.OPENAI_MODEL, guard });
  return adapter;
}

/** Tests replace the real model with a scripted fake (never calls OpenAI). */
export function setModelAdapter(a: ModelAdapter | null): void {
  adapter = a;
}

export type FaultFixture = { tool: string; mode: 'once' | 'always' } | null;
let faultOverride: FaultFixture | undefined;

/** The fault fixture from FAULT_INJECT (test and development only, AR-10). */
export function faultFixture(): FaultFixture {
  if (env.NODE_ENV === 'production') return null;
  if (faultOverride !== undefined) return faultOverride;
  if (!env.FAULT_INJECT) return null;
  const [tool, mode] = env.FAULT_INJECT.split(':') as [string, 'once' | 'always'];
  return { tool, mode };
}

/** Tests set the fault fixture directly; `undefined` goes back to FAULT_INJECT. */
export function setFaultFixture(f: FaultFixture | undefined): void {
  faultOverride = f;
}
