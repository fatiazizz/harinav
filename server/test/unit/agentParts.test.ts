import { describe, expect, it } from 'vitest';
import { BudgetExhausted, PlanningBudget } from '../../src/agent/budget.js';
import { userLabel } from '../../src/agent/finalise.js';
import { OpenAIAdapter } from '../../src/agent/openaiAdapter.js';
import { estimateCostUsd } from '../../src/agent/pricing.js';
import { escapeText } from '../../src/agent/prompts/tripPlanner.v6.js';
import {
  FINAL_ANSWER_JSON,
  FinalAnswerSchema,
  TOOL_NAMES,
  TOOL_SPECS,
  ToolArgs,
} from '../../src/agent/schemas.js';
import { ProviderError } from '../../src/integrations/maps/providerErrors.js';
import { MemoryUsageGuard } from '../../src/integrations/maps/usageGuard.js';

describe('PlanningBudget (DEC-20)', () => {
  const limits = { aiMs: 10_000, totalMs: 15_000, reserveMs: 1_500, minCallMs: 500 };

  it('gives a model call the smaller of the AI and overall time left', () => {
    let t = 0;
    const b = new PlanningBudget(limits, () => t);
    expect(b.modelTimeoutMs()).toBe(10_000);
    b.recordModelTime(7_000);
    t = 7_000;
    expect(b.modelTimeoutMs()).toBe(3_000);
    t = 12_000; // overall: 3 000 left − 1 500 reserve
    expect(b.modelTimeoutMs()).toBe(1_500);
  });

  it('refuses to start a call with too little time', () => {
    let t = 0;
    const b = new PlanningBudget(limits, () => t);
    b.recordModelTime(9_700);
    expect(() => b.modelTimeoutMs()).toThrow(BudgetExhausted);
    const b2 = new PlanningBudget(limits, () => t);
    t = 13_200;
    expect(() => b2.modelTimeoutMs()).toThrow(BudgetExhausted);
    expect(() => b2.providerTimeoutMs()).toThrow(BudgetExhausted);
  });

  it('caps provider calls at 5 s; finalisation may use the reserve', () => {
    let t = 0;
    const b = new PlanningBudget(limits, () => t);
    expect(b.providerTimeoutMs()).toBe(5_000);
    t = 13_000; // exactly the minimum is still allowed
    expect(b.providerTimeoutMs()).toBe(500);
    t = 13_200;
    expect(() => b.providerTimeoutMs()).toThrow(BudgetExhausted);
    expect(b.finalisationTimeoutMs()).toBe(1_800);
  });
});

describe('tool schemas (FR-19)', () => {
  it('the allowlist is exactly the five approved tools', () => {
    expect([...TOOL_NAMES].sort()).toEqual([
      'compute_route',
      'estimate_stop_duration',
      'geocode_place',
      'save_trip',
      'search_nearby_places',
    ]);
    expect(TOOL_SPECS.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
  });

  /** OpenAI strict mode: every object lists all its fields as required and allows no others. */
  function checkStrict(node: unknown, path: string): void {
    if (!node || typeof node !== 'object') return;
    const n = node as Record<string, unknown>;
    if (n.type === 'object') {
      expect(n.additionalProperties, path).toBe(false);
      expect([...(n.required as string[])].sort(), path).toEqual(
        Object.keys(n.properties as object).sort(),
      );
    }
    for (const [k, v] of Object.entries(n)) {
      if (Array.isArray(v)) v.forEach((x, i) => checkStrict(x, `${path}.${k}[${i}]`));
      else checkStrict(v, `${path}.${k}`);
    }
  }

  it('every JSON schema is valid for OpenAI strict mode', () => {
    for (const t of TOOL_SPECS) checkStrict(t.parameters, t.name);
    checkStrict(FINAL_ANSWER_JSON.schema, 'planner_reply');
  });

  it('accepts a correct save_trip and rejects bad ones', () => {
    const ok = {
      origin: { ref: 'CURRENT_LOCATION', label: 'here' },
      stops: [{ ref: 'place:2', label: 'coffee', category: 'coffee', user_minutes: null }],
      destination: { ref: 'place:1', label: 'Avalon Mall' },
      avoid_tolls: null,
      avoid_highways: true,
      deadline: { kind: 'clock', time: '17:30', day: 'today', minutes: null },
      departure: null,
      assumptions: [],
    };
    expect(ToolArgs.save_trip.safeParse(ok).success).toBe(true);
    const bad = (over: Record<string, unknown>) =>
      ToolArgs.save_trip.safeParse({ ...ok, ...over }).success;
    expect(bad({ destination: { ref: 'CURRENT_LOCATION', label: 'x' } })).toBe(false);
    expect(bad({ destination: { ref: 'place:1', label: '' } })).toBe(false);
    expect(bad({ stops: Array(6).fill(ok.stops[0]) })).toBe(false);
    expect(bad({ deadline: { kind: 'clock', time: '25:00', day: 'today', minutes: null } })).toBe(
      false,
    );
    expect(bad({ deadline: { kind: 'relative', minutes: null, time: null, day: null } })).toBe(
      false,
    );
    expect(bad({ extra: 1 })).toBe(false);
  });

  it('the final answer must be exactly a clarification or cannot_plan', () => {
    expect(
      FinalAnswerSchema.safeParse({ kind: 'clarification', message: 'Which?', candidate_refs: [] })
        .success,
    ).toBe(true);
    expect(
      FinalAnswerSchema.safeParse({ kind: 'plan', message: 'ok', candidate_refs: [] }).success,
    ).toBe(false);
    expect(
      FinalAnswerSchema.safeParse({
        kind: 'clarification',
        message: 'x',
        candidate_refs: ['ChIJabc'],
      }).success,
    ).toBe(false);
  });
});

describe('labels and escaping', () => {
  it('keeps a label only if the user wrote it', () => {
    expect(userLabel('Avalon Mall', 'take me to avalon mall please', 'Destination')).toBe(
      'Avalon Mall',
    );
    expect(userLabel('coffee', 'stop for Coffee!', 'Coffee stop')).toBe('coffee');
    expect(userLabel('Tim Hortons', 'stop for coffee', 'Coffee stop')).toBe('Coffee stop');
    expect(userLabel('!!!', 'anything', 'Stop')).toBe('Stop');
  });

  it('escapes angle brackets', () => {
    expect(escapeText('<b>x</b>')).toBe('‹b›x‹/b›');
  });
});

describe('estimateCostUsd', () => {
  it('uses list prices, cached input and snapshot names', () => {
    const u = { inputTokens: 1_000_000, cachedInputTokens: 0, outputTokens: 1_000_000 };
    expect(estimateCostUsd('gpt-5.4-mini', u)).toBeCloseTo(5.25);
    expect(estimateCostUsd('gpt-5.4-mini-2026-03-17', u)).toBeCloseTo(5.25);
    expect(
      estimateCostUsd('gpt-5.4-mini', {
        inputTokens: 1_000_000,
        cachedInputTokens: 1_000_000,
        outputTokens: 0,
      }),
    ).toBeCloseTo(0.075);
    expect(estimateCostUsd('unknown-model', u)).toBeUndefined();
  });
});

describe('OpenAIAdapter (fake fetch, no network)', () => {
  const okBody = (message: Record<string, unknown>) => ({
    id: 'chatcmpl-test',
    object: 'chat.completion',
    created: 0,
    model: 'gpt-5.4-mini-2026-03-17',
    choices: [
      {
        index: 0,
        finish_reason: 'stop',
        message: { role: 'assistant', content: null, ...message },
      },
    ],
    usage: {
      prompt_tokens: 120,
      completion_tokens: 30,
      prompt_tokens_details: { cached_tokens: 100 },
    },
  });

  function fakeFetch(status: number, body: unknown) {
    const requests: Record<string, unknown>[] = [];
    const fn = (async (_url: unknown, init?: { body?: unknown }) => {
      requests.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;
    return { fn, requests };
  }

  const input = {
    messages: [{ role: 'user' as const, content: 'hi' }],
    tools: TOOL_SPECS,
    finalSchema: FINAL_ANSWER_JSON,
    timeoutMs: 5000,
  };
  const guard = (n = 5) => new MemoryUsageGuard('openai', { openai_requests: n });

  it('sends strict tools, a strict reply format and reasoning effort none for gpt-5.x', async () => {
    const f = fakeFetch(
      200,
      okBody({ content: '{"kind":"clarification","message":"Which?","candidate_refs":[]}' }),
    );
    const a = new OpenAIAdapter({
      apiKey: 'test-key',
      model: 'gpt-5.4-mini',
      guard: guard(),
      fetch: f.fn,
    });
    const turn = await a.runTurn(input);
    const req = f.requests[0]!;
    expect(req.model).toBe('gpt-5.4-mini');
    expect(req.reasoning_effort).toBe('none');
    expect(req.temperature).toBeUndefined();
    expect(req.parallel_tool_calls).toBe(true);
    expect((req.tools as { function: { strict: boolean } }[]).every((t) => t.function.strict)).toBe(
      true,
    );
    expect(req.response_format).toMatchObject({
      type: 'json_schema',
      json_schema: { strict: true, name: 'planner_reply' },
    });
    expect(turn).toMatchObject({
      kind: 'final',
      usage: { inputTokens: 120, cachedInputTokens: 100, outputTokens: 30 },
    });
  });

  it('sends temperature 0 and no reasoning effort to non-reasoning models', async () => {
    const f = fakeFetch(200, okBody({ content: '{}' }));
    const a = new OpenAIAdapter({
      apiKey: 'k',
      model: 'gpt-4.1-mini',
      guard: guard(),
      fetch: f.fn,
    });
    await a.runTurn(input);
    expect(f.requests[0]!.temperature).toBe(0);
    expect(f.requests[0]!.reasoning_effort).toBeUndefined();
  });

  it('returns tool calls and refusals', async () => {
    const calls = [
      { id: 'c1', type: 'function', function: { name: 'geocode_place', arguments: '{}' } },
    ];
    const a1 = new OpenAIAdapter({
      apiKey: 'k',
      model: 'gpt-5.4-mini',
      guard: guard(),
      fetch: fakeFetch(200, okBody({ tool_calls: calls })).fn,
    });
    expect(await a1.runTurn(input)).toMatchObject({ kind: 'tool_calls', calls: [{ id: 'c1' }] });
    const a2 = new OpenAIAdapter({
      apiKey: 'k',
      model: 'gpt-5.4-mini',
      guard: guard(),
      fetch: fakeFetch(200, okBody({ refusal: 'no' })).fn,
    });
    expect(await a2.runTurn(input)).toMatchObject({ kind: 'refusal' });
  });

  it.each([
    [400, 'invalid_request'],
    [401, 'configuration'],
    [429, 'quota'],
    [500, 'unavailable'],
  ] as const)('maps HTTP %i to %s', async (status, kind) => {
    const f = fakeFetch(status, { error: { message: 'x', type: 'x', code: 'x' } });
    const a = new OpenAIAdapter({
      apiKey: 'k',
      model: 'gpt-5.4-mini',
      guard: guard(),
      fetch: f.fn,
    });
    await expect(a.runTurn(input)).rejects.toMatchObject({ kind });
  });

  it('stops at the daily cap before sending anything', async () => {
    const f = fakeFetch(200, okBody({ content: '{}' }));
    const a = new OpenAIAdapter({
      apiKey: 'k',
      model: 'gpt-5.4-mini',
      guard: guard(1),
      fetch: f.fn,
    });
    await a.runTurn(input);
    const err = await a.runTurn(input).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ kind: 'quota' });
    expect(f.requests).toHaveLength(1);
  });
});

describe('map errors shown to the user', () => {
  it('tells HariNav’s daily cap apart from Google throttling', async () => {
    const { toAppError } = await import('../../src/integrations/maps/providerErrors.js');
    const cap = toAppError(new ProviderError('google_maps', 'quota', 'DAILY_CAP_routes_compute'));
    expect(cap).toMatchObject({ status: 503, code: 'maps_daily_limit' });
    const busy = toAppError(new ProviderError('google_maps', 'quota', 'RESOURCE_EXHAUSTED'));
    expect(busy).toMatchObject({ status: 503, code: 'maps_busy' });
    expect(busy.message).toMatch(/wait a minute/);
  });
});
