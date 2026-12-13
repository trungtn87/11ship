import { Injectable } from '@nestjs/common';
import { MenuReadinessReader } from '../menu/menu-readiness-reader';
import { ShopSnapshot } from '../shop/shop-availability-reader';
import { ShopAvailability } from '../shop/shop-types';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { effectiveAvailability, evaluateSetup, factsOf, isPublicReason, SetupEvaluation } from './shop-setup-rules';

export interface ShopGateResult {
  readonly setup: SetupEvaluation;
  readonly availability: ShopAvailability;
  readonly publicVisible: boolean;
  readonly acceptsOrders: boolean;
}

@Injectable()
export class ShopSetupGate {
  constructor(private readonly menu: MenuReadinessReader) {}

  async evaluate(context: TransactionContext, snapshot: ShopSnapshot): Promise<ShopGateResult> {
    const hasSellableItem = await this.menu.hasSellableItem(context, snapshot.shopId);
    return gateOf(snapshot, hasSellableItem);
  }
}

export function gateOf(snapshot: ShopSnapshot, hasSellableItem: boolean): ShopGateResult {
  const setup = evaluateSetup(factsOf(snapshot, hasSellableItem));
  const availability = effectiveAvailability(snapshot.availability, hasSellableItem);
  const publicVisible = setup.publicVisible && isPublicReason(availability.reason);
  return { setup, availability, publicVisible, acceptsOrders: publicVisible && availability.online };
}
