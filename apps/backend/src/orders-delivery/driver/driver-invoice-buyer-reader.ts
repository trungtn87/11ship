import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';

const SQL = `
  SELECT d.full_name AS name, u.phone_normalized AS phone
    FROM app.drivers d
    JOIN app.users u ON u.user_id = d.user_id
   WHERE d.driver_id = $1`;

@Injectable()
export class DriverInvoiceBuyerReader {
  async invoiceBuyer(context: TransactionContext, id: string): Promise<{ readonly name: string; readonly phone: string } | null> {
    const result = await context.query<{ name: string; phone: string }>(SQL, [id]);
    return result.rows[0] ?? null;
  }
}
