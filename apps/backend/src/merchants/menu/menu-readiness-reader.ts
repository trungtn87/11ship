import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';

@Injectable()
export class MenuReadinessReader {
  async hasSellableItem(context: TransactionContext, shopId: string): Promise<boolean> {
    const result = await context.query<{ ok: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM app.menu_items si
          WHERE si.shop_id = $1::uuid AND si.status = 'VISIBLE' AND si.price_vnd > 0
       ) AS ok`,
      [shopId],
    );
    return result.rows[0]?.ok === true;
  }

  async shopIdsWithSellableItem(context: TransactionContext, shopIds: readonly string[]): Promise<Set<string>> {
    if (shopIds.length === 0) {
      return new Set();
    }
    const result = await context.query<{ shop_id: string }>(
      `SELECT DISTINCT si.shop_id
         FROM app.menu_items si
        WHERE si.shop_id = ANY($1::uuid[]) AND si.status = 'VISIBLE' AND si.price_vnd > 0`,
      [shopIds],
    );
    return new Set(result.rows.map((row) => row.shop_id));
  }
}
