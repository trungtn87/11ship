import { Injectable } from '@nestjs/common';
import { BatchOrder } from '../shipping-policy/shipping-batching';
import { DeliveryOffer, DeliveryOfferPort, ShipperOpenWork, ShipperWorkPort } from '../shipping-policy/shipping-ports';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { CommissionPolicyRepository } from '../../finance/wallet/commission-policy-repository';
import { ShipperFreeWindow } from '../../platform/config/shipper-free-window';
import { DeliveryRepository } from './delivery-repository';

@Injectable()
export class DeliveryOfferReader implements DeliveryOfferPort {
  constructor(
    private readonly deliveries: DeliveryRepository,
    private readonly policies: CommissionPolicyRepository,
    private readonly free: ShipperFreeWindow,
  ) {}

  async offer(context: TransactionContext, deliveryId: string, nowMs: number): Promise<DeliveryOffer | undefined> {
    const delivery = await this.deliveries.findById(context, deliveryId);
    if (delivery === undefined) {
      return undefined;
    }
    const taken = (await this.deliveries.findActiveAssignment(context, deliveryId)) !== undefined;
    return {
      deliveryId: delivery.deliveryId,
      searching: delivery.state === 'waiting_driver',
      hasShipper: taken,
      searchExpiresAtMs: delivery.searchExpiresAtMs,
      shop: delivery.pickupLat === null || delivery.pickupLng === null ? null : { lat: delivery.pickupLat, lng: delivery.pickupLng },
      locationOptional: delivery.source === 'CUSTOMER',
      dropoff: delivery.dropoffLat === null || delivery.dropoffLng === null ? null : { lat: delivery.dropoffLat, lng: delivery.dropoffLng },
      requiredHoldVnd: this.free.isFreeAt(nowMs) ? 0n : (await this.policies.current(context)).amountVnd,
    };
  }
}

@Injectable()
export class ShipperWorkReader implements ShipperWorkPort {
  constructor(private readonly deliveries: DeliveryRepository) {}

  async openWork(context: TransactionContext, driverId: string): Promise<ShipperOpenWork> {
    const assignments = await this.deliveries.listActiveOfDriver(context, driverId);
    const orders: BatchOrder[] = [];
    for (const assignment of assignments) {
      const delivery = await this.deliveries.findById(context, assignment.deliveryId);
      if (delivery === undefined) {
        continue;
      }
      orders.push({
        orderId: delivery.deliveryId,
        originalEtaMs: assignment.originalEtaAtMs,
        pickedUp: assignment.pickedUpAtMs !== null,
        pickup: delivery.pickupLat === null || delivery.pickupLng === null ? null : { lat: delivery.pickupLat, lng: delivery.pickupLng },
        dropoff: delivery.dropoffLat === null || delivery.dropoffLng === null ? null : { lat: delivery.dropoffLat, lng: delivery.dropoffLng },
      });
    }
    return { activeCount: assignments.length, orders };
  }
}
