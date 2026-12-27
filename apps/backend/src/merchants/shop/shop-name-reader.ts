import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';

@Injectable()
export class ShopNameReader {
  async namesOf(context: TransactionContext, ids: readonly string[]): Promise<Map<string, string>> {
    const rows = (await context.query<{ id: string; name: string }>('SELECT shop_id AS id, name FROM app.shops WHERE shop_id = ANY($1::uuid[])', [ids])).rows;
    return new Map(rows.map((row) => [row.id, row.name]));
  }
}
