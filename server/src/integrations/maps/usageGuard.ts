import { ProviderError } from './providerErrors.js';

/**
 * A simple daily cap on paid provider calls (cost control, AR-16). Google Cloud
 * budgets only send alerts and the Maps quota could not be lowered, so the app
 * enforces its own ceiling. In-memory: it resets when the server restarts or
 * the UTC day changes. Retries count as calls.
 */
export class DailyUsageGuard {
  private day = '';
  private count = 0;

  constructor(
    private readonly provider: 'google_maps' | 'openai',
    private readonly limit: number,
    private readonly now: () => Date = () => new Date(),
  ) {}

  consume(): void {
    const today = this.now().toISOString().slice(0, 10);
    if (today !== this.day) {
      this.day = today;
      this.count = 0;
    }
    if (this.count >= this.limit) throw new ProviderError(this.provider, 'quota', 'DAILY_CAP');
    this.count += 1;
  }

  get used(): number {
    return this.count;
  }
}
