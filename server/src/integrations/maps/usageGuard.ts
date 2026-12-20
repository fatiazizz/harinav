import { ProviderError } from './providerErrors.js';

/**
 * Daily caps on paid provider calls, per billing category (cost control, AR-16).
 * Google Cloud budgets only send alerts and the Maps quotas could not be lowered,
 * so the app enforces its own ceiling. Retries count as calls. Days are UTC.
 */
export type UsageSku =
  | 'places_autocomplete'
  | 'places_details'
  | 'places_text_search'
  | 'routes_compute'
  | 'openai_requests';

/** A category without a limit is disabled (cap 0). */
export type UsageLimits = Partial<Record<UsageSku, number>>;

export interface UsageGuard {
  /** Records one call, or throws ProviderError('quota') if today's cap is reached. */
  consume(sku: UsageSku): Promise<void>;
}

type Provider = 'google_maps' | 'openai';
type Query = (sql: string, params: unknown[]) => Promise<{ rows: { call_count: number }[] }>;

/**
 * The real guard: counters live in PostgreSQL (`provider_usage_daily`), so they
 * survive restarts. One atomic statement increments the counter only while it is
 * below the cap; the row lock makes concurrent requests queue, so they cannot
 * overshoot.
 */
export class DbUsageGuard implements UsageGuard {
  constructor(
    private readonly provider: Provider,
    private readonly limits: UsageLimits,
    private readonly query: Query,
  ) {}

  async consume(sku: UsageSku): Promise<void> {
    const limit = this.limits[sku] ?? 0;
    if (limit <= 0) throw new ProviderError(this.provider, 'quota', `DAILY_CAP_${sku}`);
    let rows: { call_count: number }[];
    try {
      ({ rows } = await this.query(
        `INSERT INTO provider_usage_daily (sku, usage_day, call_count)
         VALUES ($1, (now() AT TIME ZONE 'utc')::date, 1)
         ON CONFLICT (sku, usage_day) DO UPDATE
           SET call_count = provider_usage_daily.call_count + 1, updated_at = now()
           WHERE provider_usage_daily.call_count < $2
         RETURNING call_count`,
        [sku, limit],
      ));
    } catch {
      // Fail closed: if usage cannot be recorded, do not make the paid call.
      throw new ProviderError(this.provider, 'unavailable', 'USAGE_COUNTER');
    }
    if (rows.length === 0) throw new ProviderError(this.provider, 'quota', `DAILY_CAP_${sku}`);
  }
}

/** In-memory guard for unit tests and opt-in live tests (no database writes). */
export class MemoryUsageGuard implements UsageGuard {
  private day = '';
  private counts = new Map<UsageSku, number>();

  constructor(
    private readonly provider: Provider,
    private readonly limits: UsageLimits,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async consume(sku: UsageSku): Promise<void> {
    const today = this.now().toISOString().slice(0, 10);
    if (today !== this.day) {
      this.day = today;
      this.counts.clear();
    }
    const used = this.counts.get(sku) ?? 0;
    if (used >= (this.limits[sku] ?? 0))
      throw new ProviderError(this.provider, 'quota', `DAILY_CAP_${sku}`);
    this.counts.set(sku, used + 1);
  }

  get total(): number {
    return [...this.counts.values()].reduce((a, b) => a + b, 0);
  }
}
