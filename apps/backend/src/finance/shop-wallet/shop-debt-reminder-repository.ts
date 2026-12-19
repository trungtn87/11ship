import { Injectable } from '@nestjs/common';
import { TechnicalError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';

export interface ShopDebtReminderState {
  readonly lastLevel: number;
  readonly notifySeq: bigint;
}

@Injectable()
export class ShopDebtReminderRepository {
  async lock(context: TransactionContext, walletId: string): Promise<ShopDebtReminderState | undefined> {
    const result = await context.query<{ last_level: number; notify_seq: string }>('SELECT last_level, notify_seq::text AS notify_seq FROM app.shop_debt_reminder_state WHERE wallet_id = $1::uuid FOR UPDATE', [walletId]);
    const row = result.rows[0];
    if (row === undefined) {
      return undefined;
    }
    if (!Number.isInteger(row.last_level) || !/^[0-9]{1,16}$/.test(row.notify_seq)) {
      throw new TechnicalError('internal', 'Database returned an unexpected reminder state');
    }
    return { lastLevel: row.last_level, notifySeq: BigInt(row.notify_seq) };
  }

  async write(context: TransactionContext, walletId: string, state: ShopDebtReminderState, notified: boolean): Promise<void> {
    await context.query(
      `INSERT INTO app.shop_debt_reminder_state (wallet_id, last_level, notify_seq, last_notified_at, updated_at)
       VALUES ($1::uuid, $2::smallint, $3::bigint, CASE WHEN $4::boolean THEN date_trunc('milliseconds', clock_timestamp()) END, date_trunc('milliseconds', clock_timestamp()))
       ON CONFLICT (wallet_id) DO UPDATE SET last_level = EXCLUDED.last_level, notify_seq = EXCLUDED.notify_seq,
         last_notified_at = COALESCE(EXCLUDED.last_notified_at, app.shop_debt_reminder_state.last_notified_at), updated_at = EXCLUDED.updated_at`,
      [walletId, state.lastLevel, state.notifySeq.toString(), notified],
    );
  }
}
