import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { WalletService } from '../../finance/wallet/wallet-service';
import { WalletDriverPort } from '../../finance/wallet/wallet-driver-port';
import { BatchOrder } from './shipping-batching';
import { LatLng } from './shipping-eligibility';

export interface DeliveryOffer {
  readonly deliveryId: string;
  readonly searching: boolean;
  readonly hasShipper: boolean;
  readonly searchExpiresAtMs: number;
  readonly shop: LatLng | null;
  readonly dropoff: LatLng | null;
  readonly requiredHoldVnd: bigint | null;
  readonly locationOptional?: boolean;
}

export interface DeliveryOfferPort {
  offer(context: TransactionContext, deliveryId: string, nowMs: number): Promise<DeliveryOffer | undefined>;
}
export const DELIVERY_OFFER_PORT = Symbol('DELIVERY_OFFER_PORT');

export interface ShipperOpenWork {
  readonly activeCount: number;
  readonly orders: readonly BatchOrder[];
}

export interface ShipperWorkPort {
  openWork(context: TransactionContext, driverId: string): Promise<ShipperOpenWork | undefined>;
}
export const SHIPPER_WORK_PORT = Symbol('SHIPPER_WORK_PORT');

export interface ShipperLocation {
  readonly point: LatLng;
  readonly recordedAtMs: number;
  readonly fresh: boolean;
  readonly valid: boolean;
}

export interface ShipperLocationPort {
  current(context: TransactionContext, driverId: string): Promise<ShipperLocation | undefined>;
}
export const SHIPPER_LOCATION_PORT = Symbol('SHIPPER_LOCATION_PORT');

export type RouteMatrixResult = { readonly kind: 'ok'; readonly seconds: readonly (readonly (number | null)[])[]; readonly routeVersion: string } | { readonly kind: 'unavailable' };

export interface RouteMatrixPort {
  durations(points: readonly LatLng[]): Promise<RouteMatrixResult>;
}
export const ROUTE_MATRIX_PORT = Symbol('ROUTE_MATRIX_PORT');

export interface AvailableBalancePort {
  availableVnd(context: TransactionContext, driverId: string): Promise<bigint | undefined>;
  initialFundingMet(context: TransactionContext, driverId: string, nowMs: number): Promise<boolean>;
}
export const AVAILABLE_BALANCE_PORT = Symbol('AVAILABLE_BALANCE_PORT');

@Injectable()
export class NotIntegratedDeliveryOfferPort implements DeliveryOfferPort {
  offer(): Promise<undefined> {
    return Promise.resolve(undefined);
  }
}

@Injectable()
export class NotIntegratedShipperWorkPort implements ShipperWorkPort {
  openWork(): Promise<undefined> {
    return Promise.resolve(undefined);
  }
}

@Injectable()
export class NotIntegratedShipperLocationPort implements ShipperLocationPort {
  current(): Promise<undefined> {
    return Promise.resolve(undefined);
  }
}

@Injectable()
export class NotIntegratedRouteMatrixPort implements RouteMatrixPort {
  durations(): Promise<RouteMatrixResult> {
    return Promise.resolve({ kind: 'unavailable' });
  }
}

@Injectable()
export class WalletAvailableBalancePort implements AvailableBalancePort {
  constructor(
    private readonly wallets: WalletService,
    private readonly funding: WalletDriverPort,
  ) {}

  async availableVnd(context: TransactionContext, driverId: string): Promise<bigint> {
    return (await this.wallets.readWallet(context, driverId)).availableVnd;
  }

  initialFundingMet(context: TransactionContext, driverId: string, nowMs: number): Promise<boolean> {
    return this.funding.initialFundingMet(context, driverId, nowMs);
  }
}
