import { WalletService } from '../../finance/wallet/wallet-service';
import { cancellationAudit } from '../order-timeouts/cancellation-audit';
import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { JsonObject } from '../../platform/idempotency/idempotency-executor';
import { OutboxWriter } from '../../platform/outbox/outbox-writer';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { ActorType, DELIVERY_EVENT_SCHEMA, DELIVERY_RESOURCE } from './delivery-constants';
import { DeliveryRepository, DeliveryRow } from './delivery-repository';

export interface Change {
  readonly delivery: DeliveryRow;
  readonly type: string;
  readonly actorType: ActorType;
  readonly actorId: string | null;
  readonly assignmentId?: string | null;
  readonly driverId?: string | null;
  readonly note?: string | null;
  readonly operation: string;
  readonly requestId: string;
  readonly metadata?: JsonObject;
}

export const OUTBOX_DELIVERY_CHANGED = 'delivery.changed.v1';

@Injectable()
export class DeliveryRecorder {
  constructor(
    private readonly deliveries: DeliveryRepository,
    private readonly audit: AuditWriter,
    private readonly outbox: OutboxWriter,
    private readonly wallets: WalletService,
  ) {}

  async record(context: TransactionContext, change: Change): Promise<void> {
    const d = change.delivery;
    const isCancellation = /cancel|release|search_stopped/.test(change.type);
    const cancellation = isCancellation ? await cancellationAudit(context, 'deliveries', d.deliveryId, d.version, change.assignmentId) : {};
    if (isCancellation && change.assignmentId) {
      cancellation.commission_hold_status = await this.wallets.commissionHoldStatus(context, change.assignmentId);
    }
    const commissionVnd = isCancellation && change.assignmentId ? ((await this.deliveries.findAssignment(context, change.assignmentId))?.commissionVnd ?? 0n) : null;
    await this.deliveries.appendEvent(context, {
      eventId: randomUUID(),
      deliveryId: d.deliveryId,
      type: `delivery.${change.type}`,
      actorType: change.actorType,
      actorId: change.actorId,
      assignmentId: change.assignmentId ?? null,
      note: change.note ?? null,
    });
    await this.audit.append(context, {
      requestId: change.requestId,
      actorType: change.actorType === 'SHOP' || change.actorType === 'SHIPPER' || change.actorType === 'CUSTOMER' ? 'USER' : change.actorType,
      actorId: change.actorId,
      action: change.operation,
      resourceType: DELIVERY_RESOURCE,
      resourceId: d.deliveryId,
      resourceVersion: d.version,
      outcome: 'SUCCESS',
      metadata: { change: change.type, state: d.state, reason:change.note??null,actor_type:change.actorType,...cancellation,...change.metadata },
    });
    await this.outbox.append(context, {
      eventType: OUTBOX_DELIVERY_CHANGED,
      eventSchemaVersion: DELIVERY_EVENT_SCHEMA,
      resourceType: DELIVERY_RESOURCE,
      resourceId: d.deliveryId,
      resourceVersion: d.version,
      payload: {
        delivery_id: d.deliveryId,
        code: d.displayCode ?? d.code,
        shop_id: d.shopId,
        order_id: d.orderId,
        change: change.type,
        state: d.state,
        version: d.version,
        assignment_id: change.assignmentId ?? null,
        driver_id: change.driverId ?? null,
        commission_vnd: commissionVnd === null ? null : Number(commissionVnd),
        fee_payer: d.feePayer,
        source: d.source,
        agreement_status: typeof change.metadata?.agreement_status === 'string' ? change.metadata.agreement_status : null,
      },
    });
  }
}
