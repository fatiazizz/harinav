import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../../src/db/pool.js';
import { ProviderError } from '../../src/integrations/maps/providerErrors.js';
import { DbUsageGuard, type UsageLimits } from '../../src/integrations/maps/usageGuard.js';
import { clearAllTables } from '../helpers/db.js';

// The persistent daily cap (PostgreSQL). No external calls.

beforeEach(clearAllTables);
afterAll(() => pool.end());

const limits: UsageLimits = {
  places_autocomplete: 5,
  places_details: 0,
  places_text_search: 5,
  routes_compute: 3,
};
const guard = () =>
  new DbUsageGuard('google_maps', limits, (sql, params) => pool.query(sql, params));

describe('DbUsageGuard (persistent daily caps)', () => {
  it('never lets concurrent requests exceed the cap', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () => guard().consume('routes_compute')),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(rejected).toHaveLength(17);
    expect(rejected[0]!.reason).toBeInstanceOf(ProviderError);
    expect(rejected[0]!.reason).toMatchObject({ kind: 'quota' });
    const { rows } = await pool.query(
      `SELECT call_count FROM provider_usage_daily WHERE sku = 'routes_compute'`,
    );
    expect(rows).toEqual([{ call_count: 3 }]);
  });

  it('keeps counting across new guard instances (survives a restart)', async () => {
    await guard().consume('routes_compute');
    await guard().consume('routes_compute');
    await guard().consume('routes_compute');
    await expect(guard().consume('routes_compute')).rejects.toMatchObject({ kind: 'quota' });
    // Other categories have their own counters.
    await expect(guard().consume('places_autocomplete')).resolves.toBeUndefined();
  });

  it('treats a cap of 0 as "disabled" and stores nothing', async () => {
    await expect(guard().consume('places_details')).rejects.toMatchObject({ kind: 'quota' });
    const { rows } = await pool.query(`SELECT count(*)::int n FROM provider_usage_daily`);
    expect(rows[0].n).toBe(0);
  });

  it('fails closed (no paid call) if the counter cannot be written', async () => {
    const broken = new DbUsageGuard('google_maps', limits, async () => {
      throw new Error('db down');
    });
    await expect(broken.consume('routes_compute')).rejects.toMatchObject({ kind: 'unavailable' });
  });
});
