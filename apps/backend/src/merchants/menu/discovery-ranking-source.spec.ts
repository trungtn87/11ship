import { describe, expect, it } from '@jest/globals';
import { codeOf } from '../../platform/shared/source-scan.fixture';

describe('Top món mua trong ngày: sales query and candidate filter', () => {
  it('counts quantities of COMPLETED orders by their completion instant, without removed or superseded lines', () => {
    const repo = codeOf('merchants/menu/menu-repository.ts');
    const body = repo.slice(repo.indexOf('topSoldPublicItems'), repo.indexOf('searchPublicItems'));
    expect(body).toMatch(/sum\(i\.quantity\)/);
    expect(body).toMatch(/i\.removed_at IS NULL AND i\.superseded_at IS NULL AND o\.status = 'COMPLETED'/);
    expect(body).toMatch(/o\.ended_at >= to_timestamp\(\$2::double precision \/ 1000\) AND o\.ended_at < to_timestamp\(\$3::double precision \/ 1000\)/);
  });

  it('filters to the eligible shops and VISIBLE items before grouping, and ranks and cuts in SQL', () => {
    const repo = codeOf('merchants/menu/menu-repository.ts');
    const body = repo.slice(repo.indexOf('topSoldPublicItems'), repo.indexOf('searchPublicItems'));
    expect(body).toMatch(/o\.shop_id = ANY\(\$1::uuid\[\]\) AND m\.shop_id = ANY\(\$1::uuid\[\]\) AND m\.status = 'VISIBLE'/);
    expect(body).toMatch(/GROUP BY m\.item_id\s+ORDER BY sum\(i\.quantity\) DESC, app\.fold_vi\(m\.name\) COLLATE "C", m\.item_id\s+LIMIT \$4/);
  });

  it('computes the ranking from the eligible shops (the same #eligible as the dish search) and the PostgreSQL clock', () => {
    const service = codeOf('merchants/menu/discovery-service.ts');
    const body = service.slice(service.indexOf('async rankings('), service.indexOf('async #eligible') > 0 ? service.indexOf('async #eligible') : undefined);
    expect(body).toMatch(/this\.#eligible\(context, \{ areaId: query\.areaId, openOnly: false \}\)/);
    expect(body).toMatch(/clockNowMs\(context\)/);
    expect(body).toMatch(/topSoldPublicItems\(context, \[\.\.\.byId\.keys\(\)\], day\.fromMs, day\.toMs, query\.limit\)/);
  });
});
