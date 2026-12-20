/**
 * Shared time budgets for one planning request (DEC-20): at most 10 s of
 * cumulative AI model time and about 15 s overall. Every model call, provider
 * call and retry gets only what is left, minus a small reserve for the
 * deterministic finalisation (route, totals, feasibility).
 */
export class BudgetExhausted extends Error {
  constructor(public readonly which: 'ai' | 'total') {
    super(`planning budget exhausted (${which})`);
  }
}

export interface BudgetLimits {
  aiMs: number;
  totalMs: number;
  /** Kept back for finalisation after the last model turn. */
  reserveMs: number;
  /** Do not start a call with less time than this. */
  minCallMs: number;
}

export const DEFAULT_BUDGET: BudgetLimits = {
  aiMs: 10_000,
  totalMs: 15_000,
  reserveMs: 1_500,
  minCallMs: 500,
};

export class PlanningBudget {
  private readonly startedAt: number;
  private aiUsedMs = 0;

  constructor(
    private readonly limits: BudgetLimits = DEFAULT_BUDGET,
    private readonly clock: () => number = () => performance.now(),
  ) {
    this.startedAt = clock();
  }

  get elapsedMs(): number {
    return this.clock() - this.startedAt;
  }
  get aiMsUsed(): number {
    return this.aiUsedMs;
  }
  private get totalLeft(): number {
    return this.limits.totalMs - this.elapsedMs;
  }

  /** Timeout for the next model call; throws if there is not enough time. */
  modelTimeoutMs(): number {
    const aiLeft = this.limits.aiMs - this.aiUsedMs;
    if (aiLeft < this.limits.minCallMs) throw new BudgetExhausted('ai');
    const t = Math.min(aiLeft, this.totalLeft - this.limits.reserveMs);
    if (t < this.limits.minCallMs) throw new BudgetExhausted('total');
    return Math.floor(t);
  }

  /** Timeout for a provider (Google) call, capped per call. */
  providerTimeoutMs(capMs = 5_000): number {
    const t = Math.min(capMs, this.totalLeft - this.limits.reserveMs);
    if (t < this.limits.minCallMs) throw new BudgetExhausted('total');
    return Math.floor(t);
  }

  /** Time left for finalisation (uses the reserve too). */
  finalisationTimeoutMs(capMs = 5_000): number {
    const t = Math.min(capMs, this.totalLeft);
    if (t < this.limits.minCallMs) throw new BudgetExhausted('total');
    return Math.floor(t);
  }

  recordModelTime(ms: number): void {
    this.aiUsedMs += ms;
  }
}
