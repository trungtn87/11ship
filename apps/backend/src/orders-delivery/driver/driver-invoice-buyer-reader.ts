import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';

const SQL = `
  SELECT d.driver_id AS id, d.full_name AS name, u.phone_normalized AS phone
    FROM app.drivers d
    JOIN app.users u ON u.user_id = d.user_id
   WHERE d.driver_id = ANY($1::uuid[])`;

@Injectable()
export class DriverInvoiceBuyerReader {
  async invoiceBuyers(context: TransactionContext, ids: readonly string[]): Promise<{ readonly id: string; readonly name: string; readonly phone: string }[]> {
    return (await context.query<{ id: string; name: string; phone: string }>(SQL, [ids])).rows;
  }
}
