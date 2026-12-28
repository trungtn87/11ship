import { Injectable } from '@nestjs/common';
import { AppError } from '../../platform/common/app-errors';
import { TransactionContext as Tx } from '../../platform/transaction/transaction-context';
import { DeliveryCancel } from '../delivery/delivery-cancel';
import { OPERATIONS } from '../delivery/delivery-constants';
import { DeliveryRecorder } from '../delivery/delivery-recorder';
import { DeliveryRepository } from '../delivery/delivery-repository';
import { shopMayCancel } from '../delivery/delivery-rules';
import { MarketAlerts } from './market-alerts';

@Injectable()
export class MarketFulfillment {
  constructor(
    private readonly deliveries: DeliveryRepository,
    private readonly cancelling: DeliveryCancel,
    private readonly recorder: DeliveryRecorder,
    private readonly alerts: MarketAlerts,
  ) {}

  private async trip(tx: Tx, id: string) {
    const delivery = await this.deliveries.lockById(tx, id);
    if (!delivery?.market) throw new AppError('DELIVERY_STATE_CONFLICT');
    return delivery;
  }

  async cancel(tx: Tx, id: string, userId: string, afterPickup: boolean, requestId: string) {
    const trip = await this.trip(tx, id);
    const actor = { type: 'CUSTOMER' as const, userId };
    const reason = 'Người mua đã hủy đơn Chợ.';
    if (afterPickup) await this.cancelling.cancelAfterPickup(tx, actor, trip, reason, requestId);
    else await this.cancelling.cancel(tx, actor, trip, reason, requestId, false);
  }

  async block(tx: Tx, listing: string, requestId: string) {
    const reason = 'Tin bị quản trị viên gỡ. Đơn Chợ đã hủy.';
    const orders = await tx.query<{ id: string; buyer: string; seller: string; version: number }>(
      `SELECT id,buyer,seller,version FROM app.market_orders WHERE listing_id=$1 AND state<>'cancelled'
       ORDER BY id FOR UPDATE`,
      [listing],
    );
    for (const row of orders.rows) {
      const state = await tx.query<{ delivery_id: string | null; stage: string }>(
        'SELECT delivery_id,stage FROM app.market_order_state WHERE id=$1',
        [row.id],
      );
      const current = state.rows[0]!;
      if (['expired', 'completed', 'incident', 'cancelled'].includes(current.stage)) continue;
      if (current.delivery_id) {
        const trip = await this.trip(tx, current.delivery_id);
        if (trip.pickedUpAtMs === null && shopMayCancel(trip.state)) {
          await this.cancelling.cancel(tx, { type: 'SYSTEM', userId: null }, trip, reason, requestId, false);
        }
      } else {
        await tx.query(`UPDATE app.market_orders SET state='cancelled',reason=$2,version=version+1 WHERE id=$1`, [row.id, reason]);
        await tx.query(
          `INSERT INTO app.market_events(order_id,version,action,fee,fee_payer)
          SELECT id,version,'blocked',fee,fee_payer FROM app.market_orders WHERE id=$1`,
          [row.id],
        );
        await this.alerts.notify(tx, row.buyer, 'buy', row.id, row.version + 1, reason);
        await this.alerts.notify(tx, row.seller, 'sell', row.id, row.version + 1, reason);
      }
    }
  }

  async returned(tx: Tx, id: string, userId: string, requestId: string) {
    const trip = await this.trip(tx, id);
    const incident = await this.deliveries.lockIncident(tx, id);
    if (incident?.status !== 'OPEN' || incident.custody !== 'SHIPPER') throw new AppError('DELIVERY_STATE_CONFLICT');
    if (!(await this.deliveries.closeIncident(tx, incident.incidentId, incident.version, 'SHOP', userId, null)))
      throw new AppError('VERSION_CONFLICT');
    const delivery = await this.deliveries.update(tx, id, trip.version, {});
    if (!delivery) throw new AppError('VERSION_CONFLICT');
    await this.recorder.record(tx, {
      delivery,
      type: 'goods_returned',
      actorType: 'CUSTOMER',
      actorId: userId,
      assignmentId: incident.assignmentId,
      driverId: incident.driverId,
      operation: OPERATIONS.custody,
      requestId,
      metadata: { custody: 'SHOP' },
    });
  }
}
