import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { AdminUserAccountParticipant, OrdinaryAccount } from '../auth/admin-user-account-participant';
import { PASSWORD_HASHER, PasswordHasher } from '../auth/password-hasher';
import { TechnicalError } from '../../platform/common/app-errors';
import { hasMarketOrdersTable, requireMarketStorage } from '../../platform/database/market-storage';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { AccountActivityRegistry } from './account-activity-registry';
import { DriverEligibilityReader } from '../../orders-delivery/driver/driver-eligibility-reader';
import { TopupInvoiceBuyers } from '../../finance/invoice-buyer/topup-invoice-buyers';
import { WalletAccountActivityReader } from '../../finance/wallet/wallet-account-activity-reader';
import { WalletAdjustmentService } from '../../finance/wallet/wallet-adjustment-service';

export type DeletionOutcome =
  | { readonly kind: 'DELETED'; readonly relatedData: readonly string[] }
  | { readonly kind: 'ACTIVE_WORK'; readonly relatedData: readonly string[]; readonly activeWork: readonly string[] }
  | { readonly kind: 'ALREADY_DISABLED'; readonly relatedData: readonly string[] };

@Injectable()
export class AccountDeletionFinalizer {
  constructor(
    private readonly activity: AccountActivityRegistry,
    private readonly accounts: AdminUserAccountParticipant,
    private readonly drivers: DriverEligibilityReader,
    private readonly walletActivity: WalletAccountActivityReader,
    private readonly wallets: WalletAdjustmentService,
    private readonly invoiceBuyers: TopupInvoiceBuyers,
    @Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher,
  ) {}

  async finalize(
    context: TransactionContext,
    account: OrdinaryAccount,
    request: { readonly requestId: string; readonly forfeitVnd: bigint },
  ): Promise<DeletionOutcome> {
    await this.activity.lockWorkSources(context, account.userId);
    const related = await this.activity.relatedData(context, account.userId);
    if (account.status === 'DISABLED' && account.lockReason !== 'DELETE_REQUEST') {
      return { kind: 'ALREADY_DISABLED', relatedData: related };
    }
    const activeWork = await this.activity.activeWork(context, account.userId);
    if (activeWork.length > 0) {
      return { kind: 'ACTIVE_WORK', relatedData: related, activeWork };
    }
    if ((await this.activity.shopWalletsOpen(context, account.userId)).open) {
      return { kind: 'ACTIVE_WORK', relatedData: related, activeWork: ['SHOP_WALLET'] };
    }
    const driverId = await this.drivers.driverIdOf(context, account.userId);
    const wallet = driverId === undefined ? { balanceVnd: 0n, heldVnd: 0n } : await this.walletActivity.money(context, driverId);
    if (wallet.heldVnd !== 0n || wallet.balanceVnd !== request.forfeitVnd) {
      return { kind: 'ACTIVE_WORK', relatedData: related, activeWork: ['WALLET_BALANCE'] };
    }
    if (driverId !== undefined && request.forfeitVnd > 0n) {
      const posted = await this.wallets.post(context, {
        driverId,
        sourceType: 'ACCOUNT_DELETE',
        sourceId: request.requestId,
        direction: 'CHARGE_TO_SHIPPER',
        amountVnd: request.forfeitVnd,
        postedByUserId: account.userId,
      });
      if (posted.kind !== 'POSTED') {
        throw new TechnicalError('internal', 'Forfeit could not be posted');
      }
    }
    const unusable = await this.hasher.hash(randomBytes(32).toString('base64url'));
    if (!(await this.accounts.anonymize(context, account, unusable))) {
      throw new TechnicalError('internal', 'Locked account could not be anonymized');
    }
    if (await hasMarketOrdersTable(context)) {
      await requireMarketStorage(context);
      await context.query(
        `UPDATE app.market_listings SET state='erased',version=version+1,seller_name='Người bán đã xóa',
         title='Tin đã xóa',description='Đã xóa',unit='—',pickup='{}',image=NULL WHERE seller=$1 AND state<>'erased'`, [account.userId]);
      await context.query(
        `UPDATE app.market_orders SET destination=CASE WHEN buyer=$1 THEN '{}'::jsonb ELSE destination END,
         note='',reason=NULL WHERE seller=$1 OR buyer=$1`, [account.userId]);
      await context.query(
        `DELETE FROM app.market_marks WHERE user_id=$1 OR listing_id IN (SELECT id FROM app.market_listings WHERE seller=$1)`,
        [account.userId]);
    }
    await this.invoiceBuyers.eraseForUser(context, account.userId);
    return { kind: 'DELETED', relatedData: related };
  }

  async settleUnderLock(context: TransactionContext, account: OrdinaryAccount): Promise<LockKeptOutcome | { readonly kind: 'ACTIVE_WORK'; readonly activeWork: readonly string[] }> {
    await this.activity.lockWorkSources(context, account.userId);
    const activeWork = await this.activity.activeWork(context, account.userId);
    if (activeWork.length > 0) {
      return { kind: 'ACTIVE_WORK', activeWork };
    }
    const related = await this.activity.relatedData(context, account.userId);
    const settled = await this.accounts.settleRequestUnderLock(context, account);
    if (settled === undefined) {
      throw new TechnicalError('internal', 'Locked account could not be updated');
    }
    return { kind: 'LOCK_KEPT', relatedData: related, version: settled.version, revokedSessions: settled.revokedSessions, lockReason: account.lockReason ?? 'VIOLATION' };
  }
}

export interface LockKeptOutcome {
  readonly kind: 'LOCK_KEPT';
  readonly relatedData: readonly string[];
  readonly version: number;
  readonly revokedSessions: number;
  readonly lockReason: string;
}
