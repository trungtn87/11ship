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
import { rankSoldToday, vietnamDayWindow } from './discovery-rankings';

type Reason = 'ONLINE' | 'OUTSIDE_BUSINESS_HOURS' | 'NO_BUSINESS_HOURS';

function availabilityOf(shop: DiscoverableShop): { online: boolean; reason: Reason } {
  if (!shop.hasHours) {
    return { online: false, reason: 'NO_BUSINESS_HOURS' };
  }
  return shop.inHours ? { online: true, reason: 'ONLINE' } : { online: false, reason: 'OUTSIDE_BUSINESS_HOURS' };
}

/** Open now first, then the folded name, then the id: a stable order that does not depend on the database collation. */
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

/**
 * Public discovery (M02, docs/current/M02-discovery-UI-LOCKED-20261016.md): the service areas and groups a customer may choose, the
 * shops of an area and the dishes, with the search over names. Read only, no session, nothing personal.
 *
 * The Shop module says which shops of the area may be shown and whether each is open at one PostgreSQL instant (it never reads a menu
 * table); the Menu module says which of them have a VISIBLE dish and finds dishes (it never reads a shop table). This coordinator joins
 * the two in ONE read transaction. A shop appears only while it is publicly visible (ACTIVE shop in an ACTIVE area with a VISIBLE
 * dish); a group that was switched off is not a reason to hide its dishes. The whole matching set is searched, not a loaded page; one
 * more row than asked is read to tell `has_more` without a count.
 */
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
      // Capture the alarm before reading state: crossing a boundary between two queries
      // must cause an early refresh, never defer stale state until the following boundary.
      const nextRefreshMs = await this.shopReader.nextRefreshMs(context, query.areaId);
      const eligible = await this.#eligible(context, query.areaId, query.openOnly);
      // A group filter keeps the shops with a VISIBLE dish in that group; the shop itself must already be set up (a sellable dish somewhere).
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
      const eligible = (await this.#eligible(context, query.areaId, query.openOnly)).map((shop) => ({ ...shop, folded: foldVietnamese(shop.name) })).sort(byOpenThenName);
      const byId = new Map(eligible.map((shop) => [shop.shopId, shop]));
      // The database pages the whole matching set in the order of the shops as shown: one more row than asked tells `has_more`.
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

  /**
   * "Top món mua trong ngày" (M02 BXH): the dishes of the area's eligible shops bought most today (Vietnam day, 00:00 to 24:00, COMPLETED
   * orders only). The order and the cut are the same whatever the shop list order; a dish with no sale today is not shown, so an empty
   * list is a normal answer. Same dish shape as the dish search, plus `sold_today`.
   */
  async rankings(query: RankingQuery): Promise<Record<string, unknown>> {
    return this.transactions.withTransaction(async (context) => {
      const nextRefreshMs = await this.shopReader.nextRefreshMs(context, query.areaId);
      const eligible = (await this.#eligible(context, query.areaId, false)).map((shop) => ({ ...shop, folded: foldVietnamese(shop.name) })).sort(byOpenThenName);
      const byId = new Map(eligible.map((shop) => [shop.shopId, shop]));
      const day = vietnamDayWindow(await this.menu.clockNowMs(context));
      const soldToday = await this.sales.quantitiesCompletedBetween(context, day.fromMs, day.toMs);
      const candidates = await this.menu.visiblePublicItemsOf(context, [...soldToday.keys()], [...byId.keys()]);
      const ranked = rankSoldToday(candidates, soldToday, query.limit);
      const summaries = await this.reviews.shopSummaries(context, [...new Set(ranked.map((item) => item.shopId))]);
      return {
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

  /**
   * The shops of the area that may be shown (open-only already applied). Issue #190: the shop reader has already dropped what is locked or has no
   * schedule or no pickup point; the Menu fact (a sellable dish: on sale, price > 0, a picture) is joined here, so a shop that is not set up never
   * reaches the shop list, the dish search or the group lists. A closed shop that IS set up stays.
   */
  async #eligible(context: Parameters<ShopDiscoveryReader['eligibleShopsOfArea']>[0], areaId: string, openOnly: boolean): Promise<DiscoverableShop[]> {
    const all = await this.shopReader.eligibleShopsOfArea(context, areaId);
    const sellable = await this.readiness.shopIdsWithSellableItem(context, all.map((shop) => shop.shopId));
    const setUp = all.filter((shop) => sellable.has(shop.shopId));
    return openOnly ? setUp.filter((shop) => shop.hasHours && shop.inHours) : setUp;
  }
}
