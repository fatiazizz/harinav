import type { ModelUsage } from './modelAdapter.js';

/**
 * OpenAI standard-tier list prices in USD per 1M tokens (read from OpenAI's
 * pricing page on 2026-12-20). Used only to *estimate* cost for evaluation
 * reports; OpenAI's own usage dashboard is the authority.
 */
const PRICES: Record<string, { input: number; cached: number; output: number }> = {
  'gpt-5.4-mini': { input: 0.75, cached: 0.075, output: 4.5 },
  'gpt-5.4-nano': { input: 0.2, cached: 0.02, output: 1.25 },
  'gpt-4.1-mini': { input: 0.4, cached: 0.1, output: 1.6 },
  'gpt-4o-mini': { input: 0.15, cached: 0.075, output: 0.6 },
};

/** Returns undefined for models without a known price. */
export function estimateCostUsd(model: string, usage: ModelUsage): number | undefined {
  // Snapshot names such as "gpt-5.4-mini-2026-03-17" use the base model's price.
  const key = Object.keys(PRICES).find((k) => model === k || model.startsWith(`${k}-2`));
  if (!key) return undefined;
  const p = PRICES[key]!;
  const uncached = Math.max(0, usage.inputTokens - usage.cachedInputTokens);
  return (
    (uncached * p.input + usage.cachedInputTokens * p.cached + usage.outputTokens * p.output) / 1e6
  );
}
