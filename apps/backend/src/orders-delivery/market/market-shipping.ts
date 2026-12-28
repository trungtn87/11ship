import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AppError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { ShippingFeeAgreementService } from '../shipping-policy/shipping-fee-agreement-service';
import { DeliveryRepository } from '../delivery/delivery-repository';
import { DeliveryRecorder } from '../delivery/delivery-recorder';
import { dropoffAreaOf, newDeliveryCode } from '../delivery/delivery-rules';
import { M14RouteClient } from '../delivery/m14-route-client';

export interface Stop {
  lat: number;
  lng: number;
  name: string;
  phone: string;
  address: string;
  version: number;
}

export interface MarketOrder {
  id: string;
  buyer: string;
  seller: string;
  quantity: number;
  subtotal: number;
  fee: number;
  fee_payer: 'SHOP' | 'CUSTOMER';
  blocked: boolean;
  delivery_id: string | null;
  listing_version: number;
  distance_m: number;
  destination: Stop;
  pickup: Stop;
  title: string;
  unit: string;
  stage: string;
  version: number;
  attempt: number | null;
  last_delivery_id: string | null;
  retry_until: Date | null;
  usable: boolean;
}

@Injectable()
export class MarketShipping {
  constructor(
    private readonly routes: M14RouteClient,
    private readonly fees: ShippingFeeAgreementService,
    private readonly deliveries: DeliveryRepository,
    private readonly recorder: DeliveryRecorder,
  ) {}

  async distance(pickup: Stop, destination: Stop) {
    const route = await this.routes.route({ lat: pickup.lat, lng: pickup.lng }, { lat: destination.lat, lng: destination.lng });
    if (!route) throw new AppError('ROUTE_UNAVAILABLE');
    return route.distanceM;
  }

  async price(tx: TransactionContext, distance: number) {
    const q = await this.fees.estimate(tx, distance);
    if (q.status !== 'PRICED')
      throw new AppError(
        q.reason === 'POLICY_NOT_CONFIGURED'
          ? 'POLICY_NOT_CONFIGURED'
          : q.reason === 'OUT_OF_PRICE_RANGE'
            ? 'OUT_OF_PRICE_RANGE'
            : 'ROUTE_UNAVAILABLE',
      );
    return q.feeVnd;
  }

  async dispatch(tx: TransactionContext, order: MarketOrder, requestId: string) {
    const { pickup, destination, buyer, subtotal, fee } = order;
    const payer = order.fee_payer === 'SHOP' ? 'SENDER' : 'RECIPIENT';
    const deliveryId = randomUUID();
    let inserted = false;
    for (let i = 0; i < 6 && !inserted; i++) {
      inserted = await this.deliveries.insert(tx, {
        deliveryId,
        code: newDeliveryCode(),
        source: 'MARKET',
        orderId: null,
        shopId: null,
        previousDeliveryId: order.last_delivery_id,
        requestedBy: buyer,
        shopName: 'Người bán trên Chợ',
        shopPhone: pickup.phone,
        pickupAddressText: pickup.address,
        pickupLat: pickup.lat,
        pickupLng: pickup.lng,
        recipientName: destination.name,
        recipientPhone: destination.phone,
        dropoffAddressText: destination.address,
        dropoffAreaText: dropoffAreaOf(destination.address),
        dropoffLat: destination.lat,
        dropoffLng: destination.lng,
        goodsDescription: `Chợ · ${order.quantity} ${order.unit} ${order.title}`,
        goodsValueVnd: subtotal,
        paidVnd: 0,
        codVnd: subtotal,
        note: null,
        dropoffNote: null,
        feeMode: 'STANDARD',
        feePayer: payer,
        feeVnd: fee,
        routeDistanceM: order.distance_m,
      });
    }
    const delivery = inserted ? await this.deliveries.findById(tx, deliveryId) : undefined;
    if (!delivery) throw new AppError('DELIVERY_STATE_CONFLICT');
    await tx.query('INSERT INTO app.market_delivery_links (order_id,delivery_id,attempt) VALUES ($1,$2,$3)', [
      order.id,
      deliveryId,
      (order.attempt ?? 0) + 1,
    ]);
    const agreement = await this.fees.createStandard(tx, {
      deliveryId,
      payer,
      distanceM: order.distance_m,
      createdBy: order.seller,
      expiresAtMs: delivery.searchExpiresAtMs,
      requestId,
      nowMs: delivery.createdAtMs,
    });
    if (agreement.kind !== 'ok' || agreement.agreement.finalFeeVnd !== fee) throw new AppError('VERSION_CONFLICT');
    await this.recorder.record(tx, {
      delivery,
      type: 'created',
      actorType: 'CUSTOMER',
      actorId: order.seller,
      operation: 'market.dispatch.v1',
      requestId,
      metadata: { market_order: order.id },
    });
    return deliveryId;
  }
}
