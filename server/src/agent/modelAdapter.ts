/**
 * ModelAdapter (ARCHITECTURE §4.3): the only way the agent talks to a
 * language model. The OpenAI implementation is used in the app; tests use a
 * scripted fake, so ordinary test runs never call (or pay for) a model.
 */

export type ModelMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ModelToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

export interface ModelToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface ToolSpec {
  name: string;
  description: string;
  parameters: object;
}

export interface ModelUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

export type ModelTurn = (
  | { kind: 'tool_calls'; calls: ModelToolCall[] }
  | { kind: 'final'; content: string }
  | { kind: 'refusal'; content: string }
) & { usage: ModelUsage; latencyMs: number; model: string };

export interface ModelAdapter {
  readonly model: string;
  runTurn(input: {
    messages: ModelMessage[];
    tools: ToolSpec[];
    finalSchema: { name: string; schema: object };
    timeoutMs: number;
  }): Promise<ModelTurn>;
}
