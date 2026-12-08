import { Injectable } from '@nestjs/common';
import { toSafeInteger } from '../../merchants/shop/shop-db';
import { TransactionContext } from '../../platform/transaction/transaction-context';

/** Public, lifetime quantities only. No customer/order details leave the Orders module. */
@Injectable()
export class OrderSalesReader {
  async quantitiesOfItems(context: TransactionContext, itemIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
    if (itemIds.length === 0) return new Map();
    const result = await context.query<{ item_id: string; sold_count: string }>(
      `SELECT i.menu_item_id AS item_id, sum(i.quantity)::text AS sold_count
         FROM app.order_items i
         JOIN app.orders o ON o.order_id = i.order_id
        WHERE i.menu_item_id = ANY($1::uuid[]) AND i.removed_at IS NULL AND i.superseded_at IS NULL AND o.status = 'COMPLETED'
        GROUP BY i.menu_item_id`,
      [[...itemIds]],
    );
    return new Map(result.rows.map((row) => [row.item_id, toSafeInteger(row.sold_count)]));
  }

  /**
   * Quantities of the dishes whose COMPLETED order ended in [fromMs, toMs) (the completion instant is `orders.ended_at`: the schema ties it to
   * the COMPLETED status). Only dishes sold at least once come back; the Menu module decides which of them may be shown.
   */
  async quantitiesCompletedBetween(context: TransactionContext, fromMs: number, toMs: number): Promise<ReadonlyMap<string, number>> {
    const result = await context.query<{ item_id: string; sold_count: string }>(
      `SELECT i.menu_item_id AS item_id, sum(i.quantity)::text AS sold_count
         FROM app.order_items i
         JOIN app.orders o ON o.order_id = i.order_id
        WHERE i.removed_at IS NULL AND i.superseded_at IS NULL AND o.status = 'COMPLETED'
          AND o.ended_at >= to_timestamp($1::double precision / 1000) AND o.ended_at < to_timestamp($2::double precision / 1000)
        GROUP BY i.menu_item_id
       HAVING sum(i.quantity) > 0`,
      [fromMs, toMs],
    );
    return new Map(result.rows.map((row) => [row.item_id, toSafeInteger(row.sold_count)]));
  }
}
