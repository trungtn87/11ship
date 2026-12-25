import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';

const SQL = `
  SELECT shop_id AS id, name, contact_phone_normalized AS phone
    FROM app.shops
   WHERE shop_id = ANY($1::uuid[])`;

@Injectable()
export class ShopInvoiceBuyerReader {
  async invoiceBuyers(context: TransactionContext, ids: readonly string[]): Promise<{ readonly id: string; readonly name: string; readonly phone: string }[]> {
    return (await context.query<{ id: string; name: string; phone: string }>(SQL, [ids])).rows;
  }
}
