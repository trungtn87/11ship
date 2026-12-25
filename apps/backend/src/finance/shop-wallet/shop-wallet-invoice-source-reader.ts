import { Injectable } from '@nestjs/common';
import { UnqueuedTopup } from '../wallet/wallet-invoice-source-reader';
import { TransactionContext } from '../../platform/transaction/transaction-context';

const SQL = `
  SELECT t.topup_id, w.shop_id AS owner_id, t.actual_amount_vnd, t.received_at
    FROM app.shop_wallet_topups t
    JOIN app.shop_wallets w ON w.wallet_id = t.wallet_id
   WHERE t.created_at >= $1 AND NOT EXISTS (SELECT 1 FROM app.einvoice_jobs j WHERE j.environment = $3 AND j.topup_id = t.topup_id)
   ORDER BY t.created_at
   LIMIT $2`;

@Injectable()
export class ShopWalletInvoiceSourceReader {
  async unqueuedTopups(context: TransactionContext, environment: string, sinceIso: string, limit: number): Promise<UnqueuedTopup[]> {
    const result = await context.query<{ topup_id: string; owner_id: string; actual_amount_vnd: string; received_at: Date }>(SQL, [sinceIso, limit, environment]);
    return result.rows.map((row) => ({ topupId: row.topup_id, ownerId: row.owner_id, amountVnd: Number(row.actual_amount_vnd), paidAtIso: row.received_at.toISOString() }));
  }
}
