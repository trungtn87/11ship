import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';

const SQL = `
  SELECT name, contact_phone_normalized AS phone
    FROM app.shops
   WHERE shop_id = $1`;

@Injectable()
export class ShopInvoiceBuyerReader {
  async invoiceBuyer(context: TransactionContext, id: string): Promise<{ readonly name: string; readonly phone: string } | null> {
    const result = await context.query<{ name: string; phone: string }>(SQL, [id]);
    return result.rows[0] ?? null;
  }
}
