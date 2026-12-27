import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';

@Injectable()
export class DriverNameReader {
  async namesOf(context: TransactionContext, ids: readonly string[]): Promise<Map<string, string>> {
    const rows = (await context.query<{ id: string; name: string }>('SELECT driver_id AS id, full_name AS name FROM app.drivers WHERE driver_id = ANY($1::uuid[])', [ids])).rows;
    return new Map(rows.map((row) => [row.id, row.name]));
  }
}
