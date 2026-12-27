import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';

export interface TopupFact {
  readonly topupId: string;
  readonly requestId: string | null;
  readonly ownerId: string;
}

export interface UnqueuedTopup {
  readonly topupId: string;
  readonly ownerId: string;
  readonly amountVnd: number;
  readonly paidAtIso: string;
}

const SQL = `
  SELECT t.topup_id, w.driver_id AS owner_id, t.actual_amount_vnd, t.received_at
    FROM app.wallet_topups t
    JOIN app.driver_wallets w ON w.wallet_id = t.wallet_id
   WHERE t.created_at >= $1 AND NOT EXISTS (SELECT 1 FROM app.einvoice_jobs j WHERE j.environment = $3 AND j.topup_id = t.topup_id)
   ORDER BY t.created_at
   LIMIT $2`;

const FACTS_SQL = `
  SELECT t.topup_id, t.request_id, w.driver_id AS owner_id
    FROM app.wallet_topups t
    JOIN app.driver_wallets w ON w.wallet_id = t.wallet_id
   WHERE t.topup_id = ANY($1::uuid[])`;

const AMOUNT_SQL = 'SELECT actual_amount_vnd, received_at FROM app.wallet_topups WHERE topup_id = $1::uuid';

const REQUEST_SQL = 'SELECT request_id FROM app.wallet_topups WHERE topup_id = $1::uuid';

@Injectable()
export class WalletInvoiceSourceReader {
  async requestIdOf(context: TransactionContext, topupId: string): Promise<string | undefined> {
    return (await context.query<{ request_id: string | null }>(REQUEST_SQL, [topupId])).rows[0]?.request_id ?? undefined;
  }

  async amountOf(context: TransactionContext, topupId: string): Promise<{ readonly amountVnd: number; readonly paidAtIso: string } | undefined> {
    const row = (await context.query<{ actual_amount_vnd: string; received_at: Date }>(AMOUNT_SQL, [topupId])).rows[0];
    return row === undefined ? undefined : { amountVnd: Number(row.actual_amount_vnd), paidAtIso: row.received_at.toISOString() };
  }

  async factsOf(context: TransactionContext, topupIds: readonly string[]): Promise<TopupFact[]> {
    const result = await context.query<{ topup_id: string; request_id: string | null; owner_id: string }>(FACTS_SQL, [topupIds]);
    return result.rows.map((row) => ({ topupId: row.topup_id, requestId: row.request_id, ownerId: row.owner_id }));
  }

  async unqueuedTopups(context: TransactionContext, environment: string, sinceIso: string, limit: number): Promise<UnqueuedTopup[]> {
    const result = await context.query<{ topup_id: string; owner_id: string; actual_amount_vnd: string; received_at: Date }>(SQL, [sinceIso, limit, environment]);
    return result.rows.map((row) => ({ topupId: row.topup_id, ownerId: row.owner_id, amountVnd: Number(row.actual_amount_vnd), paidAtIso: row.received_at.toISOString() }));
  }
}
