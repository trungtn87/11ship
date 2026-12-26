import { Injectable } from '@nestjs/common';
import { TechnicalError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';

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
    if (result.rows[0] === undefined) {
      return undefined;
    }
    await context.query(
      `INSERT INTO app.shop_bank_rejections (shop_id, bank_code, account_number) VALUES ($1::uuid, $2, $3) ON CONFLICT DO NOTHING`,
      [shopId, result.rows[0].bank_code, result.rows[0].account_number],
    );
    return toBank(result.rows[0]);
  }

  async rememberRejected(context: TransactionContext, shopId: string, bankCode: string, accountNumber: string): Promise<void> {
    await context.query(
      `INSERT INTO app.shop_bank_rejections (shop_id, bank_code, account_number) VALUES ($1::uuid, $2, $3) ON CONFLICT DO NOTHING`,
      [shopId, bankCode, accountNumber],
    );
  }

  async wasRejected(context: TransactionContext, shopId: string, bankCode: string, accountNumber: string): Promise<boolean> {
    const result = await context.query(
      `SELECT 1 FROM app.shop_bank_rejections WHERE shop_id = $1::uuid AND bank_code = $2 AND account_number = $3`,
      [shopId, bankCode, accountNumber],
    );
    return result.rows.length > 0;
  }

  async listUnverified(context: TransactionContext, limit: number): Promise<ShopBankRow[]> {
    const result = await context.query<Raw>(`SELECT ${COLUMNS} FROM app.shop_bank_accounts WHERE verification_state = 'UNVERIFIED' ORDER BY updated_at, shop_id LIMIT $1::int`, [limit]);
    return result.rows.map(toBank);
  }
}
