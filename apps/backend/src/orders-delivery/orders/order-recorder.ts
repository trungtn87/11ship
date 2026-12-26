import { cancellationAudit } from '../order-timeouts/cancellation-audit';
import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { JsonObject } from '../../platform/idempotency/idempotency-executor';
import { OutboxWriter } from '../../platform/outbox/outbox-writer';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { ORDER_EVENT_SCHEMA, ORDER_RESOURCE, OrderActor, OUTBOX_ORDER_CHANGED } from './order-constants';
import { OrderRepository, OrderRow } from './order-repository';

export interface OrderChange {
  readonly order: OrderRow;
  readonly type: string;
  readonly actorType: OrderActor;
  readonly actorId: string | null;
  readonly note?: string | null;
  readonly details?: JsonObject | null;
  readonly operation: string;
  readonly requestId: string;
  readonly metadata?: JsonObject;
  readonly notify?: boolean;
  readonly priceChanged?: boolean;
  readonly cancelUnshipped?: boolean;
}

@Injectable()
export class OrderRecorder {
  constructor(
    private readonly orders: OrderRepository,
    private readonly audit: AuditWriter,
    private readonly outbox: OutboxWriter,
  ) {}

  async record(context: TransactionContext, change: OrderChange): Promise<void> {
    const o = change.order;
    const cancellation=/cancel|timeout|reject/.test(change.type)?await cancellationAudit(context,'orders',o.orderId,o.version):{};
    const details={...cancellation,...(change.details??{}),actor_type:change.actorType,actor_id:change.actorId,request_id:change.requestId,reason:change.note??null};
    await this.orders.appendEvent(context, {
      eventId: randomUUID(),
      orderId: o.orderId,
      type: `order.${change.type}`,
      actorType: change.actorType,
      actorId: change.actorId,
      note: change.note ?? null,
      details,
    });
    await this.audit.append(context, {
      requestId: change.requestId,
      actorType: change.actorType === 'CUSTOMER' || change.actorType === 'SHOP' ? 'USER' : change.actorType,
      actorId: change.actorId,
      action: change.operation,
      resourceType: ORDER_RESOURCE,
      resourceId: o.orderId,
      resourceVersion: o.version,
      outcome: 'SUCCESS',
      metadata: { change: change.type, status: o.status, ...details, ...change.metadata },
    });
    if (change.notify !== false) {
      await this.outbox.append(context, {
        eventType: OUTBOX_ORDER_CHANGED,
        eventSchemaVersion: ORDER_EVENT_SCHEMA,
        resourceType: ORDER_RESOURCE,
        resourceId: o.orderId,
        resourceVersion: o.version,
        payload: { order_id: o.orderId, code: o.displayCode ?? o.code, shop_id: o.shopId, customer_user_id: o.customerUserId, change: change.type, status: o.status, version: o.version, ...(change.priceChanged === true ? { price_changed: true } : {}), ...(change.cancelUnshipped === true ? { unshipped: true } : {}), ...(change.details?.target_actor === 'SHIPPER' || change.details?.target_actor === 'SHOP' ? { target_actor: change.details.target_actor } : {}), ...(change.details?.fee_unpriced === true ? { fee_unpriced: true } : {}), ...(typeof change.details?.change_request_id === 'string' ? { change_request_id: change.details.change_request_id } : {}) },
      });
    }
  }
}
