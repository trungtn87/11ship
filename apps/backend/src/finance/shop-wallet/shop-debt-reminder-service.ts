import { Injectable } from '@nestjs/common';
import { OUTBOX_SHOP_DEBT_REMINDER_TYPE } from '../../notifications/notification-constants';
import { ShopFeeFreeWindow } from '../../platform/config/shop-fee-free-window';
import { OutboxWriter } from '../../platform/outbox/outbox-writer';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { FeeParameters } from '../wallet/wallet-fee-parameters-repository';
import { ShopDebtReminderRepository } from './shop-debt-reminder-repository';
import { ShopWalletRow } from './shop-wallet-repository';

const MAX_SAFE_VND = 9_007_199_254_740_991n;
const clamp = (amountVnd: bigint): number => Number(amountVnd > MAX_SAFE_VND ? MAX_SAFE_VND : amountVnd);

export function reminderLevel(unbackedVnd: bigint, levelsVnd: readonly bigint[]): number {
  let level = 0;
  levelsVnd.forEach((threshold, index) => {
    if (threshold > 0n && unbackedVnd >= threshold) {
      level = index + 1;
    }
  });
  return level;
}

export function ordersBlocked(feePerOrderVnd: bigint, debtCapVnd: bigint, unbackedVnd: bigint): boolean {
  return feePerOrderVnd > 0n && debtCapVnd > 0n && unbackedVnd >= debtCapVnd;
}

@Injectable()
export class ShopDebtReminderService {
  constructor(
    private readonly states: ShopDebtReminderRepository,
    private readonly freeWindow: ShopFeeFreeWindow,
    private readonly outbox: OutboxWriter,
  ) {}

  isActive(params: FeeParameters, nowMs: number): boolean {
    return params.shopDebtReminderEnabled && !this.freeWindow.isFreeAt(nowMs);
  }

  async afterSettlement(context: TransactionContext, input: { readonly wallet: ShopWalletRow; readonly unbackedVnd: bigint; readonly params: FeeParameters; readonly monthKey: string }): Promise<void> {
    const owesCarried = input.wallet.arrearsVnd > 0n;
    if (owesCarried) {
      await this.outbox.append(context, {
        eventType: OUTBOX_SHOP_DEBT_REMINDER_TYPE,
        eventSchemaVersion: 1,
        resourceType: 'shop_wallet',
        resourceId: input.wallet.walletId,
        resourceVersion: 1,
        payload: { wallet_id: input.wallet.walletId, shop_id: input.wallet.shopId, kind: 'SETTLEMENT', month_key: input.monthKey, amount_vnd: clamp(input.wallet.arrearsVnd), blocked: ordersBlocked(input.params.shopFeePerOrderVnd, input.params.shopDebtCapVnd, input.unbackedVnd) },
      });
    }
    await this.evaluate(context, { ...input, quiet: owesCarried });
  }

  async evaluate(context: TransactionContext, input: { readonly wallet: ShopWalletRow; readonly unbackedVnd: bigint; readonly priorUnbackedVnd?: bigint; readonly params: FeeParameters; readonly quiet?: boolean }): Promise<void> {
    const levels = input.params.shopDebtReminderLevelsVnd;
    const level = reminderLevel(input.unbackedVnd, levels);
    const state = await this.states.lock(context, input.wallet.walletId);
    const stored = state?.lastLevel ?? 0;
    const last = input.priorUnbackedVnd === undefined ? stored : Math.min(stored, reminderLevel(input.priorUnbackedVnd, levels));
    const seq = state?.notifySeq ?? 0n;
    if (level <= last || input.quiet === true) {
      if (level !== stored) {
        await this.states.write(context, input.wallet.walletId, { lastLevel: level, notifySeq: seq }, false);
      }
      return;
    }
    const next = seq + 1n;
    await this.states.write(context, input.wallet.walletId, { lastLevel: level, notifySeq: next }, true);
    await this.outbox.append(context, {
      eventType: OUTBOX_SHOP_DEBT_REMINDER_TYPE,
      eventSchemaVersion: 1,
      resourceType: 'shop_wallet',
      resourceId: input.wallet.walletId,
      resourceVersion: Number(next),
      payload: { wallet_id: input.wallet.walletId, shop_id: input.wallet.shopId, kind: 'LEVEL', level, seq: Number(next), amount_vnd: clamp(input.unbackedVnd), blocked: ordersBlocked(input.params.shopFeePerOrderVnd, input.params.shopDebtCapVnd, input.unbackedVnd) },
    });
  }
}
