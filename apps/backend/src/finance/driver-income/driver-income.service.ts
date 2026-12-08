import { Injectable } from '@nestjs/common';
import { AuthPrincipal } from '../../accounts/auth/auth-principal';
import { DriverWalletAccess } from '../driver-wallet/driver-wallet-access';
import { JsonObject } from '../../platform/idempotency/idempotency-executor';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { WalletIncomeRepository } from '../wallet/wallet-income-repository';
import { buildIncomeSummary } from './driver-income-summary';
import { IncomePeriod } from './driver-income-validation';

@Injectable()
export class DriverIncomeService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly access: DriverWalletAccess,
    private readonly repository: WalletIncomeRepository,
  ) {}

  summary(principal: AuthPrincipal, period: IncomePeriod): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const { actor, driver } = await this.access.reader(context, principal);
      const { totals, days } = await this.repository.summary(context, driver.driverId, period);
      return buildIncomeSummary(period, totals, days, { driverStatus: driver.status, limitedAccess: actor.limited });
    });
  }
}
