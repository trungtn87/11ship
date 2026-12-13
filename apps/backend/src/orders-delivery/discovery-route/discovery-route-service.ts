import { Injectable } from '@nestjs/common';
import { M14RouteClient } from '../delivery/m14-route-client';
import { ShopSetupGate } from '../../merchants/shop-setup/shop-setup-gate';
import { ShopAvailabilityReader } from '../../merchants/shop/shop-availability-reader';
import { LatLng } from '../shipping-policy/shipping-eligibility';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { RouteDistancesInput } from './discovery-route-validation';

export type RouteDistanceStatus = 'ROUTE' | 'UNAVAILABLE';

export interface RouteDistanceEntry {
  readonly shop_id: string;
  readonly status: RouteDistanceStatus;
  readonly distance_m: number | null;
}

export const MAX_CONCURRENT_ROUTES = 4;
export const MAX_QUEUED_ROUTES = 60;

@Injectable()
export class DiscoveryRouteService {
  #inFlight = 0;
  readonly #waiting: (() => void)[] = [];

  constructor(
    private readonly transactions: TransactionManager,
    private readonly reader: ShopAvailabilityReader,
    private readonly gate: ShopSetupGate,
    private readonly routes: M14RouteClient,
  ) {}

  async distances(input: RouteDistancesInput): Promise<{ routing_available: boolean; distances: RouteDistanceEntry[] }> {
    const pickups = await this.transactions.withTransaction(async (context) => {
      const found = new Map<string, LatLng>();
      for (const shopId of input.shopIds) {
        const snapshot = await this.reader.snapshotOfShop(context, shopId);
        if (snapshot === undefined || snapshot.pickupLat === null || snapshot.pickupLng === null || !snapshot.hasPickupPoint) {
          continue;
        }
        if ((await this.gate.evaluate(context, snapshot)).publicVisible) {
          found.set(shopId, { lat: snapshot.pickupLat, lng: snapshot.pickupLng });
        }
      }
      return found;
    });
    const available = this.routes.available;
    const distances = await Promise.all(
      input.shopIds.map(async (shopId): Promise<RouteDistanceEntry> => {
        const pickup = pickups.get(shopId);
        if (!available || pickup === undefined) {
          return { shop_id: shopId, status: 'UNAVAILABLE', distance_m: null };
        }
        const leg = await this.#limited(() => this.routes.route(pickup, input.origin));
        return leg === undefined ? { shop_id: shopId, status: 'UNAVAILABLE', distance_m: null } : { shop_id: shopId, status: 'ROUTE', distance_m: leg.distanceM };
      }),
    );
    return { routing_available: available, distances };
  }

  async #limited<T>(work: () => Promise<T | undefined>): Promise<T | undefined> {
    if (this.#inFlight >= MAX_CONCURRENT_ROUTES) {
      if (this.#waiting.length >= MAX_QUEUED_ROUTES) {
        return undefined;
      }
      await new Promise<void>((resolve) => this.#waiting.push(resolve));
    } else {
      this.#inFlight += 1;
    }
    try {
      return await work();
    } finally {
      const next = this.#waiting.shift();
      if (next === undefined) {
        this.#inFlight -= 1;
      } else {
        next();
      }
    }
  }
}
