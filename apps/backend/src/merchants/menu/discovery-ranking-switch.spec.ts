import { describe, expect, it } from '@jest/globals';
import { SystemSettingsReader } from '../../admin/system-settings/system-settings-reader';
import { SystemSettingsRepository } from '../../admin/system-settings/system-settings-repository';
import { DiscoveryService } from './discovery-service';

const AREA = '11111111-1111-4111-8111-111111111111';

function build(stored: boolean | undefined) {
  const calls: string[] = [];
  const context = {
    query: async (sql: string, values: unknown[]) => {
      expect(sql).toContain('app.system_settings');
      expect(values).toEqual(['ranking_enabled']);
      return { rows: stored === undefined ? [] : [{ bool_value: stored }] };
    },
  };
  const transactions = { withTransaction: <T>(work: (c: unknown) => Promise<T>) => work(context) };
  const record = <T>(name: string, value: T) => async (): Promise<T> => {
    calls.push(name);
    return value;
  };
  const shop = { shopId: 's1', name: 'Ốc 11', addressText: 'x', hasHours: true, inHours: true };
  const service = new DiscoveryService(
    transactions as never,
    { nextRefreshMs: record('refresh', 1000), eligibleShopsOfArea: record('shops', [shop]) } as never,
    {} as never,
    { clockNowMs: record('clock', 0), visiblePublicItemsOf: record('items', [{ itemId: 'd1', name: 'Ốc', priceVnd: 1000, imageId: null, shopId: 's1', folded: 'oc' }]) } as never,
    { quantitiesCompletedBetween: record('sales', new Map([['d1', 2]])) } as never,
    { shopSummaries: record('reviews', new Map()) } as never,
    { shopIdsWithSellableItem: record('sellable', new Set(['s1'])) } as never,
    new SystemSettingsReader(transactions as never, new SystemSettingsRepository()),
  );
  return { service, calls };
}

describe('công tắc BXH', () => {
  it.each([undefined, false])('is off (stored value %s): no dish and no query beyond the switch itself', async (stored) => {
    const { service, calls } = build(stored);
    await expect(service.rankings({ areaId: AREA, limit: 5 })).resolves.toEqual({ enabled: false, dishes: [], next_refresh_ms: null });
    expect(calls).toEqual([]);
  });

  it('on: returns the dishes of the day', async () => {
    const { service, calls } = build(true);
    const result = (await service.rankings({ areaId: AREA, limit: 5 })) as { enabled: boolean; dishes: { item_id: string; sold_today: number }[] };
    expect(result.enabled).toBe(true);
    expect(result.dishes.map((dish) => [dish.item_id, dish.sold_today])).toEqual([['d1', 2]]);
    expect(calls).toContain('sales');
  });
});
