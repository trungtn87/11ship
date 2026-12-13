import { ReviewRepository } from '../../orders-delivery/feedback/review-repository';
import { Injectable } from '@nestjs/common';
import { OrderSalesReader } from '../../orders-delivery/orders/order-sales-reader';
import { foldVietnamese, likeContains } from '../../platform/shared/fold-vietnamese';
import { toSafeInteger } from '../shop/shop-db';
import { DiscoverableShop, ShopDiscoveryReader } from '../shop/shop-discovery-reader';
import { ServiceAreaRepository } from '../shop/service-area-repository';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { MenuReadinessReader } from './menu-readiness-reader';
import { MenuRepository } from './menu-repository';
import { DiscoveryQuery, RankingQuery } from './discovery-validation';
import { RANKING_ENABLED } from '../../admin/system-settings/system-settings-constants';
import { SystemSettingsReader } from '../../admin/system-settings/system-settings-reader';
import { rankSoldToday, vietnamDayWindow } from './discovery-rankings';

type Reason = 'ONLINE' | 'OUTSIDE_BUSINESS_HOURS' | 'NO_BUSINESS_HOURS';

function availabilityOf(shop: DiscoverableShop): { online: boolean; reason: Reason } {
  if (!shop.hasHours) {
    return { online: false, reason: 'NO_BUSINESS_HOURS' };
  }
  return shop.inHours ? { online: true, reason: 'ONLINE' } : { online: false, reason: 'OUTSIDE_BUSINESS_HOURS' };
}

function byOpenThenName(a: DiscoverableShop & { folded: string }, b: DiscoverableShop & { folded: string }): number {
  const openA = a.hasHours && a.inHours ? 0 : 1;
  const openB = b.hasHours && b.inHours ? 0 : 1;
  if (openA !== openB) {
    return openA - openB;
  }
  if (a.folded !== b.folded) {
    return a.folded < b.folded ? -1 : 1;
  }
  return a.shopId < b.shopId ? -1 : a.shopId > b.shopId ? 1 : 0;
}

@Injectable()
export class DiscoveryService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly shopReader: ShopDiscoveryReader,
    private readonly areas: ServiceAreaRepository,
    private readonly menu: MenuRepository,
    private readonly sales: OrderSalesReader,
    private readonly reviews: ReviewRepository,
    private readonly readiness: MenuReadinessReader,
    private readonly settings: SystemSettingsReader,
  ) {}

  async serviceAreas(): Promise<Record<string, unknown>[]> {
    return this.transactions.withTransaction(async (context) => {
      const rows = await this.areas.listActive(context);
      return rows.map((row) => ({ service_area_id: row.serviceAreaId, name: row.name }));
    });
  }

  async resolveArea(latitude: number, longitude: number): Promise<Record<string, unknown> | null> {
    return this.transactions.withTransaction(async (context) => {
      const row = await this.areas.resolve(context, latitude, longitude);
      return row === undefined ? null : { service_area_id: row.serviceAreaId, name: row.name };
    });
  }

  async categories(): Promise<Record<string, unknown>[]> {
    return this.transactions.withTransaction(async (context) => {
      const rows = await this.menu.listCategories(context);
      return rows.filter((row) => row.status === 'ACTIVE').map((row) => ({ category_id: row.categoryId, name: row.name }));
    });
  }

  async shops(query: DiscoveryQuery): Promise<Record<string, unknown>> {
    return this.transactions.withTransaction(async (context) => {
      const nextRefreshMs = await this.shopReader.nextRefreshMs(context, query.areaId);
      const eligible = await this.#eligible(context, query);
      const withDish = await this.menu.shopIdsWithPublicItem(context, eligible.map((s) => s.shopId), query.categoryId);
      const matching = eligible
        .filter((shop) => withDish.has(shop.shopId))
        .map((shop) => ({ ...shop, folded: foldVietnamese(shop.name) }))
        .filter((shop) => query.term === '' || shop.folded.includes(query.term))
        .sort(byOpenThenName);
      const page = matching.slice(query.offset, query.offset + query.limit);
      const summaries = await this.reviews.shopSummaries(context, page.map((shop) => shop.shopId));
      return {
        shops: page.map((shop) => ({ shop_id: shop.shopId, ...(shop.hasLogo ? { logo_url: '/v1/shops/' + shop.shopId + '/logo?v=' + (shop.logoVersion ?? '1') } : {}), name: shop.name, address_text: shop.addressText, pickup_lat: shop.pickupLat ?? null, pickup_lng: shop.pickupLng ?? null, created_at: shop.createdAt ?? null, rating: summaries.get(shop.shopId) ?? { count: 0, average: null }, availability: availabilityOf(shop) })),
        next_refresh_ms: nextRefreshMs,
        has_more: matching.length > query.offset + query.limit,
      };
    });
  }

  async dishes(query: DiscoveryQuery): Promise<Record<string, unknown>> {
    return this.transactions.withTransaction(async (context) => {
      const nextRefreshMs = await this.shopReader.nextRefreshMs(context, query.areaId);
      const eligible = (await this.#eligible(context, query)).map((shop) => ({ ...shop, folded: foldVietnamese(shop.name) })).sort(byOpenThenName);
      const byId = new Map(eligible.map((shop) => [shop.shopId, shop]));
      const found = await this.menu.searchPublicItems(
        context,
        eligible.map((shop) => shop.shopId),
        query.categoryId,
        query.term === '' ? null : likeContains(query.term),
        query.limit + 1,
        query.offset,
      );
      const page = found.slice(0, query.limit);
      const summaries = await this.reviews.shopSummaries(context, [...new Set(page.map((item) => item.shopId))]);
      const sold = await this.sales.quantitiesOfItems(context, page.map((item) => item.itemId));
      return {
        dishes: page.flatMap((item) => {
          const shop = byId.get(item.shopId);
          return shop === undefined
            ? []
            : [
                {
                  item_id: item.itemId,
                  name: item.name,
                  price_vnd: toSafeInteger(item.priceVnd),
                  sold_count: sold.get(item.itemId) ?? 0,
                  image_id: item.imageId,
                  shop: { shop_id: shop.shopId, ...(shop.hasLogo ? { logo_url: '/v1/shops/' + shop.shopId + '/logo?v=' + (shop.logoVersion ?? '1') } : {}), name: shop.name, address_text: shop.addressText, pickup_lat: shop.pickupLat ?? null, pickup_lng: shop.pickupLng ?? null, rating: summaries.get(shop.shopId) ?? { count: 0, average: null }, availability: availabilityOf(shop) },
                },
              ];
        }),
        next_refresh_ms: nextRefreshMs,
        has_more: found.length > query.limit,
      };
    });
  }

  async rankings(query: RankingQuery): Promise<Record<string, unknown>> {
    return this.transactions.withTransaction(async (context) => {
      if (!(await this.settings.isEnabledIn(context, RANKING_ENABLED))) {
        return { enabled: false, dishes: [], next_refresh_ms: null };
      }
      const nextRefreshMs = await this.shopReader.nextRefreshMs(context, query.areaId);
      const eligible = (await this.#eligible(context, { areaId: query.areaId, openOnly: false })).map((shop) => ({ ...shop, folded: foldVietnamese(shop.name) })).sort(byOpenThenName);
      const byId = new Map(eligible.map((shop) => [shop.shopId, shop]));
      const day = vietnamDayWindow(await this.menu.clockNowMs(context));
      const soldToday = await this.sales.quantitiesCompletedBetween(context, day.fromMs, day.toMs);
      const candidates = await this.menu.visiblePublicItemsOf(context, [...soldToday.keys()], [...byId.keys()]);
      const ranked = rankSoldToday(candidates, soldToday, query.limit);
      const summaries = await this.reviews.shopSummaries(context, [...new Set(ranked.map((item) => item.shopId))]);
      return {
        enabled: true,
        dishes: ranked.flatMap((item) => {
          const shop = byId.get(item.shopId);
          return shop === undefined
            ? []
            : [
                {
                  item_id: item.itemId,
                  name: item.name,
                  price_vnd: toSafeInteger(item.priceVnd),
                  image_id: item.imageId,
                  sold_today: item.soldToday,
                  shop: { shop_id: shop.shopId, ...(shop.hasLogo ? { logo_url: '/v1/shops/' + shop.shopId + '/logo?v=' + (shop.logoVersion ?? '1') } : {}), name: shop.name, address_text: shop.addressText, pickup_lat: shop.pickupLat ?? null, pickup_lng: shop.pickupLng ?? null, rating: summaries.get(shop.shopId) ?? { count: 0, average: null }, availability: availabilityOf(shop) },
                },
              ];
        }),
        next_refresh_ms: nextRefreshMs,
      };
    });
  }

  async #eligible(context: Parameters<ShopDiscoveryReader['eligibleShopsOfArea']>[0], query: Pick<DiscoveryQuery, 'areaId' | 'openOnly'>): Promise<DiscoverableShop[]> {
    const all = await this.shopReader.eligibleShopsOfArea(context, query.areaId);
    const sellable = await this.readiness.shopIdsWithSellableItem(context, all.map((shop) => shop.shopId));
    const setUp = all.filter((shop) => sellable.has(shop.shopId));
    return query.openOnly ? setUp.filter((shop) => shop.hasHours && shop.inHours) : setUp;
  }
}
