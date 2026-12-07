import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { TechnicalError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { ShipperPromoService } from './shipper-promo-service';
import { WalletRepository } from './wallet-repository';
import { WalletHoldRow } from './wallet-types';

export type ReserveOutcome =
  | { readonly kind: 'reserved'; readonly hold: WalletHoldRow }
  | { readonly kind: 'insufficient' };

export type SettleOutcome =
  | { readonly kind: 'done'; readonly hold: WalletHoldRow }
  | { readonly kind: 'already'; readonly hold: WalletHoldRow }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'free' };

interface LockedWallet {
  wallet_id: string;
  driver_id: string;
  balance_vnd: string;
  held_vnd: string;
  version: string;
}

const CLOCK = `date_trunc('milliseconds', clock_timestamp())`;

function bigintOf(raw: unknown): bigint {
  if (typeof raw !== 'string' || !/^-?[0-9]{1,19}$/.test(raw)) {
    throw new TechnicalError('internal', 'Database returned an unexpected number');
  }
  return BigInt(raw);
}

@Injectable()
export class CommissionHoldService {
  constructor(
    private readonly wallets: WalletRepository,
    private readonly promos: ShipperPromoService,
  ) {}

  async reserveCommission(context: TransactionContext, input: { readonly driverId: string; readonly assignmentId: string; readonly amountVnd: bigint }): Promise<ReserveOutcome> {
    if (input.amountVnd <= 0n) {
      throw new TechnicalError('internal', 'A commission hold needs a positive amount');
    }
    const wallet = await this.#lockByDriver(context, input.driverId);
    if (wallet === undefined || bigintOf(wallet.balance_vnd) - bigintOf(wallet.held_vnd) < input.amountVnd) {
      return { kind: 'insufficient' };
    }
    const holdId = randomUUID();
    await context.query(
      `INSERT INTO app.wallet_holds (hold_id, wallet_id, purpose, amount_vnd, status, commission_assignment_id, withdrawal_id, version, created_at, updated_at, resolved_at)
       SELECT $1::uuid, $2::uuid, 'COMMISSION', $3::bigint, 'ACTIVE', $4::uuid, NULL, 1, ${CLOCK}, ${CLOCK}, NULL`,
      [holdId, wallet.wallet_id, input.amountVnd.toString(), input.assignmentId],
    );
    await this.#moveWallet(context, wallet, 0n, input.amountVnd);
    return { kind: 'reserved', hold: await this.#hold(context, input.assignmentId) };
  }

  async captureCommission(context: TransactionContext, assignmentId: string, nowMs: number): Promise<SettleOutcome> {
    const hold = await this.#lockHold(context, assignmentId);
    if (hold === undefined && (await this.#isCommissionFree(context, assignmentId))) {
      return { kind: 'free' };
    }
    if (hold === undefined || hold.status === 'RELEASED') {
      return { kind: 'conflict' };
    }
    if (hold.status === 'CAPTURED') {
      return { kind: 'already', hold };
    }
    const wallet = await this.#lockWallet(context, hold.walletId);
    const balance = bigintOf(wallet.balance_vnd);
    const held = bigintOf(wallet.held_vnd);
    if (held < hold.amountVnd || balance < hold.amountVnd) {
      throw new TechnicalError('internal', 'Commission hold exceeds the wallet');
    }
    await this.#resolve(context, hold, 'CAPTURED');
    const promo = await this.promos.useForCommission(context, { driverId: wallet.driver_id, assignmentId, amountVnd: hold.amountVnd, nowMs });
    const debit = hold.amountVnd - promo;
    if (debit > 0n) {
      await context.query(
        `INSERT INTO app.wallet_ledger_entries (entry_id, wallet_id, sequence_no, entry_kind, delta_vnd, balance_after_vnd, created_at, commission_assignment_id)
         SELECT $1::uuid, $2::uuid, COALESCE(MAX(l.sequence_no), 0) + 1, 'COMMISSION_DEBIT', -$3::bigint, $4::bigint, ${CLOCK}, $5::uuid
           FROM app.wallet_ledger_entries l WHERE l.wallet_id = $2::uuid`,
        [randomUUID(), hold.walletId, debit.toString(), (balance - debit).toString(), assignmentId],
      );
    }
    await this.#moveWallet(context, wallet, -debit, -hold.amountVnd);
    return { kind: 'done', hold: await this.#hold(context, assignmentId) };
  }

  async releaseCommission(context: TransactionContext, assignmentId: string): Promise<SettleOutcome> {
    const hold = await this.#lockHold(context, assignmentId);
    if (hold === undefined && (await this.#isCommissionFree(context, assignmentId))) {
      return { kind: 'free' };
    }
    if (hold === undefined || hold.status === 'CAPTURED') {
      return { kind: 'conflict' };
    }
    if (hold.status === 'RELEASED') {
      return { kind: 'already', hold };
    }
    const wallet = await this.#lockWallet(context, hold.walletId);
    if (bigintOf(wallet.held_vnd) < hold.amountVnd) {
      throw new TechnicalError('internal', 'Commission hold exceeds the held amount');
    }
    await this.#resolve(context, hold, 'RELEASED');
    await this.#moveWallet(context, wallet, 0n, -hold.amountVnd);
    return { kind: 'done', hold: await this.#hold(context, assignmentId) };
  }

  async holdOf(context: TransactionContext, assignmentId: string): Promise<WalletHoldRow | undefined> {
    const row = await this.wallets.findHoldBySource(context, assignmentId);
    return row;
  }

  async #hold(context: TransactionContext, assignmentId: string): Promise<WalletHoldRow> {
    const hold = await this.wallets.findHoldBySource(context, assignmentId);
    if (hold === undefined) {
      throw new TechnicalError('internal', 'Commission hold vanished');
    }
    return hold;
  }

  async #isCommissionFree(context: TransactionContext, assignmentId: string): Promise<boolean> {
    const result = await context.query<{ commission_vnd: string }>('SELECT commission_vnd::text AS commission_vnd FROM app.delivery_assignments WHERE assignment_id = $1::uuid', [assignmentId]);
    return result.rows[0]?.commission_vnd === '0';
  }

  async #lockHold(context: TransactionContext, assignmentId: string): Promise<WalletHoldRow | undefined> {
    await context.query('SELECT hold_id FROM app.wallet_holds WHERE commission_assignment_id = $1::uuid FOR UPDATE', [assignmentId]);
    return this.wallets.findHoldBySource(context, assignmentId);
  }

  async #lockByDriver(context: TransactionContext, driverId: string): Promise<LockedWallet | undefined> {
    const result = await context.query<LockedWallet>(
      `SELECT wallet_id::text AS wallet_id, driver_id::text AS driver_id, balance_vnd::text AS balance_vnd, held_vnd::text AS held_vnd, version::text AS version
         FROM app.driver_wallets WHERE driver_id = $1::uuid FOR UPDATE`,
      [driverId],
    );
    return result.rows[0];
  }

  async #lockWallet(context: TransactionContext, walletId: string): Promise<LockedWallet> {
    const result = await context.query<LockedWallet>(
      `SELECT wallet_id::text AS wallet_id, driver_id::text AS driver_id, balance_vnd::text AS balance_vnd, held_vnd::text AS held_vnd, version::text AS version
         FROM app.driver_wallets WHERE wallet_id = $1::uuid FOR UPDATE`,
      [walletId],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new TechnicalError('internal', 'Wallet of a hold vanished');
    }
    return row;
  }

  async #resolve(context: TransactionContext, hold: WalletHoldRow, status: 'CAPTURED' | 'RELEASED'): Promise<void> {
    const updated = await context.query(
      `UPDATE app.wallet_holds SET status = $2::varchar, version = version + 1, updated_at = ${CLOCK}, resolved_at = ${CLOCK}
        WHERE hold_id = $1::uuid AND status = 'ACTIVE' AND version = $3::bigint`,
      [hold.holdId, status, hold.version.toString()],
    );
    if (updated.rowCount !== 1) {
      throw new TechnicalError('internal', 'Commission hold changed while locked');
    }
  }

  async #moveWallet(context: TransactionContext, wallet: LockedWallet, balanceDelta: bigint, heldDelta: bigint): Promise<void> {
    const updated = await context.query(
      `UPDATE app.driver_wallets
          SET balance_vnd = balance_vnd + $2::bigint, held_vnd = held_vnd + $3::bigint, version = version + 1, updated_at = ${CLOCK}
        WHERE wallet_id = $1::uuid AND version = $4::bigint`,
      [wallet.wallet_id, balanceDelta.toString(), heldDelta.toString(), wallet.version],
    );
    if (updated.rowCount !== 1) {
      throw new TechnicalError('internal', 'Wallet changed while locked');
    }
  }
}
