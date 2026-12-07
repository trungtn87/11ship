import { Injectable } from '@nestjs/common';
import { TechnicalError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';

// SQL of app.shop_bank_accounts (Owner decision 2026-12-07): the one bank account a shop is paid out to, same shape and states as the Shipper's
// (UNVERIFIED -> VERIFIED by the holder matching the owner's name or by an Administrator; REJECTED by an Administrator). Any write of the data leaves it UNVERIFIED:
// a verification belongs to one exact set of data. The caller holds the owning shop row locked; nothing here locks on its own.

export type ShopBankState = 'UNVERIFIED' | 'VERIFIED' | 'REJECTED';

export interface ShopBankRow {
  readonly shopId: string;
  readonly bankCode: string;
  readonly bankName: string;
  readonly accountNumber: string;
  readonly accountHolder: string;
  readonly verificationState: ShopBankState;
  readonly verifiedBy: string | null;
  readonly verifiedAtMs: number | null;
  readonly rejectionReason: string | null;
  readonly updatedAtMs: number;
}

export interface ShopBankFields {
  readonly bankCode: string;
  readonly bankName: string;
  readonly accountNumber: string;
  readonly accountHolder: string;
}

interface Raw {
  shop_id: string;
  bank_code: string;
  bank_name: string;
  account_number: string;
  account_holder: string;
  verification_state: ShopBankState;
  verified_by: string | null;
  verified_ms: string | null;
  rejection_reason: string | null;
  updated_ms: string;
}

const CLOCK = `date_trunc('milliseconds', clock_timestamp())`;
const COLUMNS = `shop_id::text AS shop_id, bank_code, bank_name, account_number, account_holder, verification_state, verified_by::text AS verified_by,
  (extract(epoch FROM verified_at) * 1000)::bigint::text AS verified_ms, rejection_reason, (extract(epoch FROM updated_at) * 1000)::bigint::text AS updated_ms`;

function ms(raw: string): number {
  const value = /^[0-9]{1,16}$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(value)) {
    throw new TechnicalError('internal', 'Database returned an unexpected number');
  }
  return value;
}

function toBank(row: Raw): ShopBankRow {
  return {
    shopId: row.shop_id,
    bankCode: row.bank_code,
    bankName: row.bank_name,
    accountNumber: row.account_number,
    accountHolder: row.account_holder,
    verificationState: row.verification_state,
    verifiedBy: row.verified_by,
    verifiedAtMs: row.verified_ms === null ? null : ms(row.verified_ms),
    rejectionReason: row.rejection_reason,
    updatedAtMs: ms(row.updated_ms),
  };
}

@Injectable()
export class ShopBankRepository {
  async find(context: TransactionContext, shopId: string): Promise<ShopBankRow | undefined> {
    const result = await context.query<Raw>(`SELECT ${COLUMNS} FROM app.shop_bank_accounts WHERE shop_id = $1::uuid`, [shopId]);
    return result.rows[0] === undefined ? undefined : toBank(result.rows[0]);
  }

  /** Locks the row of a shop (an Administrator decides on one exact version of it). */
  async lock(context: TransactionContext, shopId: string): Promise<ShopBankRow | undefined> {
    const result = await context.query<Raw>(`SELECT ${COLUMNS} FROM app.shop_bank_accounts WHERE shop_id = $1::uuid FOR UPDATE`, [shopId]);
    return result.rows[0] === undefined ? undefined : toBank(result.rows[0]);
  }

  async upsertUnverified(context: TransactionContext, shopId: string, fields: ShopBankFields): Promise<ShopBankRow> {
    const result = await context.query<Raw>(
      `INSERT INTO app.shop_bank_accounts (shop_id, bank_code, bank_name, account_number, account_holder, verification_state, created_at, updated_at)
       VALUES ($1::uuid, $2, $3, $4, $5, 'UNVERIFIED', ${CLOCK}, ${CLOCK})
       ON CONFLICT (shop_id) DO UPDATE
          SET bank_code = EXCLUDED.bank_code, bank_name = EXCLUDED.bank_name, account_number = EXCLUDED.account_number, account_holder = EXCLUDED.account_holder,
              verification_state = 'UNVERIFIED', verified_by = NULL, verified_at = NULL, rejection_reason = NULL, updated_at = EXCLUDED.updated_at
       RETURNING ${COLUMNS}`,
      [shopId, fields.bankCode, fields.bankName, fields.accountNumber, fields.accountHolder],
    );
    return toBank(result.rows[0] as Raw);
  }

  async markVerified(context: TransactionContext, shopId: string, verifierUserId: string): Promise<ShopBankRow | undefined> {
    const result = await context.query<Raw>(
      `UPDATE app.shop_bank_accounts SET verification_state = 'VERIFIED', verified_by = $2::uuid, verified_at = ${CLOCK}, rejection_reason = NULL, updated_at = ${CLOCK}
        WHERE shop_id = $1::uuid RETURNING ${COLUMNS}`,
      [shopId, verifierUserId],
    );
    return result.rows[0] === undefined ? undefined : toBank(result.rows[0]);
  }

  async markRejected(context: TransactionContext, shopId: string, reason: string): Promise<ShopBankRow | undefined> {
    const result = await context.query<Raw>(
      `UPDATE app.shop_bank_accounts SET verification_state = 'REJECTED', verified_by = NULL, verified_at = NULL, rejection_reason = $2, updated_at = ${CLOCK}
        WHERE shop_id = $1::uuid RETURNING ${COLUMNS}`,
      [shopId, reason],
    );
    return result.rows[0] === undefined ? undefined : toBank(result.rows[0]);
  }

  /** The Administrator queue: accounts waiting for a decision, oldest first. */
  async listUnverified(context: TransactionContext, limit: number): Promise<ShopBankRow[]> {
    const result = await context.query<Raw>(`SELECT ${COLUMNS} FROM app.shop_bank_accounts WHERE verification_state = 'UNVERIFIED' ORDER BY updated_at, shop_id LIMIT $1::int`, [limit]);
    return result.rows.map(toBank);
  }
}
