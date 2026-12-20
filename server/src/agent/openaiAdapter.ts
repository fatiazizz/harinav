import OpenAI from 'openai';
import { ProviderError } from '../integrations/maps/providerErrors.js';
import type { UsageGuard } from '../integrations/maps/usageGuard.js';
import type { ModelAdapter, ModelTurn, ModelMessage, ToolSpec } from './modelAdapter.js';

export interface OpenAIAdapterOptions {
  apiKey: string;
  model: string;
  /** Only sent to non-reasoning models. */
  temperature?: number;
  maxOutputTokens?: number;
  guard: UsageGuard;
  /** Tests only: a fake fetch so no request leaves the machine. */
  fetch?: typeof fetch;
}

const isReasoningFamily = (model: string) => /^(gpt-5|o\d)/.test(model);

/**
 * OpenAI Chat Completions with strict function tools and a strict JSON
 * response format. One call = one agent turn. No automatic retries here: the
 * orchestrator decides whether the remaining budget allows another try.
 */
export class OpenAIAdapter implements ModelAdapter {
  private readonly client: OpenAI;
  readonly model: string;

  constructor(private readonly opts: OpenAIAdapterOptions) {
    this.client = new OpenAI({
      apiKey: opts.apiKey,
      maxRetries: 0,
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
    });
    this.model = opts.model;
  }

  async runTurn(input: {
    messages: ModelMessage[];
    tools: ToolSpec[];
    finalSchema: { name: string; schema: object };
    timeoutMs: number;
  }): Promise<ModelTurn> {
    await this.opts.guard.consume('openai_requests');
    const reasoning = isReasoningFamily(this.model);
    const started = performance.now();
    let completion: OpenAI.Chat.Completions.ChatCompletion;
    try {
      completion = await this.client.chat.completions.create(
        {
          model: this.model,
          messages: input.messages as OpenAI.Chat.Completions.ChatCompletionMessageParam[],
          tools: input.tools.map((t) => ({
            type: 'function' as const,
            function: {
              name: t.name,
              description: t.description,
              parameters: t.parameters as Record<string, unknown>,
              strict: true,
            },
          })),
          parallel_tool_calls: true,
          response_format: {
            type: 'json_schema',
            json_schema: {
              name: input.finalSchema.name,
              schema: input.finalSchema.schema as Record<string, unknown>,
              strict: true,
            },
          },
          max_completion_tokens: this.opts.maxOutputTokens ?? 1200,
          // Chat Completions rejects function tools combined with any reasoning
          // effort other than 'none' for gpt-5.4 models (HTTP 400, checked
          // 2026-12-20), so the agent always runs with 'none'.
          ...(reasoning ? { reasoning_effort: 'none' as const } : {}),
          ...(!reasoning ? { temperature: this.opts.temperature ?? 0 } : {}),
        },
        { timeout: input.timeoutMs, maxRetries: 0 },
      );
    } catch (err) {
      throw toProviderError(err);
    }
    const latencyMs = Math.round(performance.now() - started);
    const usage = {
      inputTokens: completion.usage?.prompt_tokens ?? 0,
      cachedInputTokens: completion.usage?.prompt_tokens_details?.cached_tokens ?? 0,
      outputTokens: completion.usage?.completion_tokens ?? 0,
    };
    const base = { usage, latencyMs, model: completion.model };
    const message = completion.choices[0]?.message;
    if (!message) throw new ProviderError('openai', 'unavailable', 'NO_CHOICE');
    if (message.refusal) return { kind: 'refusal', content: message.refusal, ...base };
    const calls = (message.tool_calls ?? []).flatMap((c) =>
      c.type === 'function'
        ? [
            {
              id: c.id,
              type: 'function' as const,
              function: { name: c.function.name, arguments: c.function.arguments },
            },
          ]
        : [],
    );
    if (calls.length > 0) return { kind: 'tool_calls', calls, ...base };
    return { kind: 'final', content: message.content ?? '', ...base };
  }
}

/** Maps SDK errors to safe, classified errors (never includes the key or payloads). */
function toProviderError(err: unknown): ProviderError {
  if (err instanceof OpenAI.APIConnectionTimeoutError)
    return new ProviderError('openai', 'timeout');
  if (err instanceof OpenAI.APIUserAbortError) return new ProviderError('openai', 'timeout');
  if (err instanceof OpenAI.APIConnectionError) return new ProviderError('openai', 'unavailable');
  if (err instanceof OpenAI.APIError) {
    const status = err.status ?? 0;
    const code = typeof err.code === 'string' ? err.code : `HTTP_${status}`;
    if (status === 429) return new ProviderError('openai', 'quota', code);
    if (status === 401 || status === 403) return new ProviderError('openai', 'configuration', code);
    if (status >= 500) return new ProviderError('openai', 'unavailable', code);
    return new ProviderError('openai', 'invalid_request', code);
  }
  return new ProviderError('openai', 'unavailable');
}
