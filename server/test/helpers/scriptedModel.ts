import type {
  ModelAdapter,
  ModelMessage,
  ModelToolCall,
  ModelTurn,
} from '../../src/agent/modelAdapter.js';

/**
 * A fake language model for tests. Each step of the script returns one turn;
 * it can look at the messages so far (for example, at tool results). Never
 * contacts OpenAI.
 */
export type ScriptStep =
  ModelTurn | ((messages: ModelMessage[]) => ModelTurn | Promise<ModelTurn>) | Error;

const usage = { inputTokens: 1000, cachedInputTokens: 0, outputTokens: 50 };

export class ScriptedModel implements ModelAdapter {
  readonly model = 'scripted-test-model';
  /** A copy of the messages the model received on each turn. */
  seen: ModelMessage[][] = [];
  private i = 0;

  constructor(private readonly script: ScriptStep[]) {}

  get turnsUsed(): number {
    return this.i;
  }

  async runTurn(input: { messages: ModelMessage[] }): Promise<ModelTurn> {
    this.seen.push(structuredClone(input.messages));
    const step = this.script[this.i++];
    if (step === undefined) throw new Error(`script exhausted at turn ${this.i}`);
    if (step instanceof Error) throw step;
    return typeof step === 'function' ? step(input.messages) : step;
  }
}

let callId = 0;
/** A tool call as the model would send it. */
export const call = (name: string, args: unknown): ModelToolCall => ({
  id: `call_${++callId}`,
  type: 'function',
  function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) },
});

export const tools = (...calls: ModelToolCall[]): ModelTurn => ({
  kind: 'tool_calls',
  calls,
  usage,
  latencyMs: 100,
  model: 'scripted-test-model',
});

export const final = (content: unknown, latencyMs = 100): ModelTurn => ({
  kind: 'final',
  content: typeof content === 'string' ? content : JSON.stringify(content),
  usage,
  latencyMs,
  model: 'scripted-test-model',
});

export const withLatency = (turn: ModelTurn, latencyMs: number): ModelTurn => ({
  ...turn,
  latencyMs,
});

/** Parses the tool result the backend sent back for a given call. */
export function toolResult(messages: ModelMessage[], id: string): unknown {
  const m = messages.find((x) => x.role === 'tool' && x.tool_call_id === id);
  return m && m.role === 'tool' ? JSON.parse(m.content) : undefined;
}

/** A complete save_trip proposal with sensible defaults. */
export const proposal = (over: Record<string, unknown> = {}) => ({
  origin: { ref: 'CURRENT_LOCATION', label: 'Current location' },
  stops: [],
  destination: { ref: 'place:1', label: 'Avalon Mall' },
  avoid_tolls: null,
  avoid_highways: null,
  deadline: null,
  departure: null,
  assumptions: [],
  ...over,
});
