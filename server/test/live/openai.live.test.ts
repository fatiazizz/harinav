import { describe, expect, it } from 'vitest';
import { env } from '../../src/config/env.js';
import { OpenAIAdapter } from '../../src/agent/openaiAdapter.js';
import { runPlanning, type EvalEvent } from '../../src/agent/orchestrator.js';
import { emptyState } from '../../src/agent/tools.js';
import { MemoryUsageGuard } from '../../src/integrations/maps/usageGuard.js';
import { FixtureMaps } from '../../eval/fixtureMaps.js';

// LIVE test: one real agent run against OpenAI (OPENAI_MODEL), with FIXTURE
// maps, so there are no Google calls. About 4 model requests, under USD 0.01.
// The end-to-end run with real Google is done through the app at CP4.

describe.skipIf(!env.OPENAI_API_KEY)('OpenAI agent (live)', () => {
  it('plans a two-stop trip with the real model', async () => {
    const text = 'Drive me to Avalon Mall, and stop for gas and then coffee on the way.';
    const events: EvalEvent[] = [];
    const state = emptyState();
    const started = performance.now();
    const out = await runPlanning({
      mode: { kind: 'initial', text },
      userText: text,
      timeZone: 'America/St_Johns',
      currentLocation: { lat: 47.5734, lng: -52.7329 },
      state,
      model: new OpenAIAdapter({
        apiKey: env.OPENAI_API_KEY!,
        model: env.OPENAI_MODEL,
        guard: new MemoryUsageGuard('openai', { openai_requests: 8 }),
      }),
      maps: new FixtureMaps(),
      now: () => new Date('2026-12-20T16:00:00Z'),
      recordEvent: async (e) => {
        events.push(e);
      },
    });
    const llm = events.filter((e) => e.type === 'llm_call');
    const cost = llm.reduce((a, e) => a + (e.costUsd ?? 0), 0);
    console.log(
      `[live] ${env.OPENAI_MODEL}: ${out.status}, ${state.turns} turns, model ${state.aiMs} ms, ` +
        `total ${Math.round(performance.now() - started)} ms, est. USD ${cost.toFixed(4)}`,
    );
    expect(out.status).toBe('awaiting_confirmation');
    if (out.status !== 'awaiting_confirmation') return;
    expect(out.plan.agent.proposal.stops.map((s) => s.category)).toEqual(['gas_station', 'coffee']);
    expect(state.aiMs).toBeLessThan(10_000);
  });
});
