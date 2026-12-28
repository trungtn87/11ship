import { AppError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { DeliveryRow } from '../delivery/delivery-repository';
import { MarketAlerts } from './market-alerts';

export async function lockMarketTrip(tx: TransactionContext, delivery: DeliveryRow) {
  if (!delivery.market) return delivery.deliveryId;
  const locked = await tx.query<{ id: string }>(
    `SELECT o.id FROM app.market_orders o JOIN app.market_delivery_links x ON x.order_id=o.id
     WHERE x.delivery_id=$1 AND o.buyer=$2 FOR UPDATE OF o`,
    [delivery.deliveryId, delivery.requestedBy],
  );
  if (!locked.rowCount) throw new AppError('DELIVERY_NOT_FOUND');
  const current = await tx.query<{ delivery_id: string | null }>('SELECT delivery_id FROM app.market_order_state WHERE id=$1', [
    locked.rows[0]!.id,
  ]);
  const latest = current.rows[0]?.delivery_id;
  if (!latest) throw new AppError('DELIVERY_STATE_CONFLICT');
  return latest;
}

export async function recordMarketCancellation(
  tx: TransactionContext,
  delivery: DeliveryRow,
  actor: string | null,
  reason: string,
  alerts?: MarketAlerts,
) {
  const afterPickup = delivery.pickedUpAtMs !== null;
  const updated = await tx.query<{ id: string; version: number; seller: string; buyer: string }>(
    `UPDATE app.market_orders o SET state=CASE WHEN $2 THEN 'dispatched' ELSE 'cancelled' END,
       fee=coalesce(s.actual_fee,o.fee),reason=$3,version=o.version+1,alerted_stage=CASE WHEN $2 THEN 'incident' ELSE 'cancelled' END
     FROM app.market_order_state s WHERE o.id=s.id AND s.delivery_id=$1 RETURNING o.id,o.version,o.seller,o.buyer`,
    [delivery.deliveryId, afterPickup, reason],
  );
  const row = updated.rows[0];
  if (!row) throw new AppError('DELIVERY_STATE_CONFLICT');
  await tx.query(
    `INSERT INTO app.market_events(order_id,version,actor,action,fee,fee_payer)
     SELECT id,version,$2,$3,coalesce($4,fee),fee_payer FROM app.market_orders WHERE id=$1`,
    [row.id, actor, actor === null ? 'blocked' : 'cancel', delivery.feeVnd],
  );
  const message = afterPickup ? 'Người mua đã hủy sau khi lấy hàng. Liên hệ shipper để nhận lại hàng.' : reason;
  await alerts?.notify(tx, row.seller, 'sell', row.id, row.version, message);
  if (actor === null) await alerts?.notify(tx, row.buyer, 'buy', row.id, row.version, message);
}
