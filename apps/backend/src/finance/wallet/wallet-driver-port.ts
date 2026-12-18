import { DriverRepository } from '../../orders-delivery/driver/driver-repository';
import { ShipperWalletParametersReader } from '../../orders-delivery/driver/shipper-wallet-parameters';
import { Injectable } from '@nestjs/common';
import { DriverWalletPort, WalletFunding, WalletReadiness, WalletSettlement } from '../../orders-delivery/driver/driver-wallet-port';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { ShipperFreeWindow } from '../../platform/config/shipper-free-window';
import { CommissionPolicyRepository } from './commission-policy-repository';
import { WalletReadRepository } from './wallet-read-repository';
import { WalletService } from './wallet-service';

@Injectable()
export class WalletDriverPort implements DriverWalletPort {
  constructor(
    private readonly wallets: WalletService,
    private readonly reads: WalletReadRepository,
    private readonly policies: CommissionPolicyRepository,
    private readonly limits: ShipperWalletParametersReader,
    private readonly drivers: DriverRepository,
    private readonly free: ShipperFreeWindow,
  ) {}

  async fundingForActivation(context: TransactionContext, driverId: string): Promise<WalletFunding> {
    if (this.free.isFreeAt(Date.now())) {
      return { funded: true };
    }
    const funding = await this.reads.fundingOfDriver(context, driverId);
    const minimum = BigInt((await this.limits.limits(context)).topupMinVnd);
    return funding.confirmedTopupVnd >= minimum && funding.availableVnd >= minimum ? { funded: true } : { funded: false, reason: 'FUNDING_TOO_LOW' };
  }

  async initialFundingMet(context: TransactionContext, driverId: string, nowMs: number): Promise<boolean> {
    const windowEnded = this.free.hasEndedAt(nowMs);
    if (!windowEnded && !this.free.chargesWithoutWindow()) {
      return true;
    }
    const driver = await this.drivers.findById(context, driverId);
    if (!driver?.initialFundingRequired) {
      return true;
    }
    const funding = await this.reads.fundingOfDriver(context, driverId);
    if (!windowEnded) {
      return funding.confirmedTopupVnd > 0n;
    }
    const minimum = BigInt((await this.limits.limits(context)).topupMinVnd);
    return funding.confirmedTopupVnd >= minimum;
  }

  async readinessForOrders(context: TransactionContext, driverId: string): Promise<WalletReadiness> {
    if (this.free.isFreeAt(Date.now())) {
      return { ready: true };
    }
    const wallet = await this.wallets.readWallet(context, driverId);
    const driver = await this.drivers.findById(context, driverId);
    if (driver?.initialFundingRequired) {
      const funding = await this.reads.fundingOfDriver(context, driverId);
      const minimum = BigInt((await this.limits.limits(context)).topupMinVnd);
      if (funding.confirmedTopupVnd < minimum) return { ready: false, reason: 'FUNDING_TOO_LOW' };
    }
    const policy = await this.policies.current(context);
    return wallet.availableVnd > 0n && wallet.availableVnd >= policy.amountVnd ? { ready: true } : { ready: false, reason: 'BALANCE_TOO_LOW' };
  }

  async settlementForClosure(context: TransactionContext, driverId: string): Promise<WalletSettlement> {
    const wallet = await this.wallets.readWallet(context, driverId);
    if (!wallet.provisioned) {
      return { settled: true };
    }
    const holds = await this.wallets.holdSummary(context, driverId);
    const open = await this.reads.openWithdrawalCountOfDriver(context, driverId);
    const pending = await context.query(`SELECT 1 FROM app.wallet_topup_requests WHERE wallet_id = $1::uuid AND state = 'PENDING' LIMIT 1`, [wallet.walletId]);
    return pending.rows.length === 0 && wallet.balanceVnd === 0n && holds.activeHoldCount === 0 && open === 0 ? { settled: true } : { settled: false, reason: 'BALANCE_REMAINING' };
  }
}
