import { describe, expect, it } from '@jest/globals';
import { codeOf } from '../../platform/shared/source-scan.fixture';

// Structural proof of the day ranking (M02 BXH): the sales count uses COMPLETED orders only, drops removed and superseded lines, and the
// dishes come from the eligible shops of the area and VISIBLE items only. Comments are removed before the check.

describe('Top món mua trong ngày: sales query and candidate filter', () => {
  it('counts quantities of COMPLETED orders by their completion instant, without removed or superseded lines', () => {
    const reader = codeOf('orders-delivery/orders/order-sales-reader.ts');
    const body = reader.slice(reader.indexOf('quantitiesCompletedBetween'));
    expect(body).toMatch(/sum\(i\.quantity\)/);
    expect(body).toMatch(/i\.removed_at IS NULL AND i\.superseded_at IS NULL AND o\.status = 'COMPLETED'/);
    expect(body).toMatch(/o\.ended_at >= to_timestamp\(\$1::double precision \/ 1000\) AND o\.ended_at < to_timestamp\(\$2::double precision \/ 1000\)/);
  });

  it('takes candidate dishes only from the eligible shops of the area and VISIBLE items', () => {
    const repo = codeOf('merchants/menu/menu-repository.ts');
    const body = repo.slice(repo.indexOf('visiblePublicItemsOf'));
    expect(body).toMatch(/item_id = ANY\(\$1::uuid\[\]\) AND shop_id = ANY\(\$2::uuid\[\]\) AND status = 'VISIBLE'/);
  });

  it('computes the ranking from the eligible shops (the same #eligible as the dish search) and the PostgreSQL clock', () => {
    const service = codeOf('merchants/menu/discovery-service.ts');
    const body = service.slice(service.indexOf('async rankings('), service.indexOf('async #eligible') > 0 ? service.indexOf('async #eligible') : undefined);
    expect(body).toMatch(/this\.#eligible\(context, query\.areaId, false\)/);
    expect(body).toMatch(/clockNowMs\(context\)/);
    expect(body).toMatch(/rankSoldToday\(candidates, soldToday, query\.limit\)/);
  });
});
