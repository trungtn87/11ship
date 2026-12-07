import { Module, OnModuleInit } from '@nestjs/common';
import { DelegatingDriverWalletPort } from '../../orders-delivery/driver/driver-wallet-port';
import { DriverModule } from '../../orders-delivery/driver/driver.module';
import { CommissionHoldService } from './commission-hold-service';
import { ShipperPromoService } from './shipper-promo-service';
import { WalletFeeParametersRepository } from './wallet-fee-parameters-repository';
import { WalletReportReader } from './wallet-report-reader';
import { WalletAdjustmentRepository } from './wallet-adjustment-repository';
import { WalletAdjustmentService } from './wallet-adjustment-service';
import { WalletCommissionAdjustmentAdapter } from './wallet-commission-adjustment.adapter';
import { WalletRepository } from './wallet-repository';
import { SystemBankAccountRepository } from './system-bank-account-repository';
import { TopupPostingService } from './topup-posting-service';
import { TopupRequestRepository } from './topup-request-repository';
import { TopupAutoLookupRepository } from './topup-auto-lookup-repository';
import { TopupSettlementRepository } from './topup-settlement-repository';
import { WalletService } from './wallet-service';
import { WalletAccountActivityReader } from './wallet-account-activity-reader';
import { WalletDriverPort } from './wallet-driver-port';
import { CommissionPolicyRepository } from './commission-policy-repository';
import { WalletReadRepository } from './wallet-read-repository';
import { WithdrawalMoneyService } from './withdrawal-money-service';
import { WithdrawalRepository } from './withdrawal-repository';
import { WalletIncomeRepository } from './wallet-income-repository';

/**
 * M04 Shipper wallet core (M04-A1): the zero wallet and its read model. It exposes NO controller, NO route and NO money command; it is
 * a set of participants other packages bind to later (M04-A2 holds, M04-B top-ups, M04-C withdrawals, M07 commission, the M03 closure
 * and readiness ports). It depends on M03 only through the Driver module's exported repository (the driver lock), and M03 does not
 * depend on it: DRIVER_WALLET_PORT stays bound to NotIntegratedDriverWalletPort until the guards a "ready" or "settled" answer needs
 * exist, so having a wallet (even with 0 VND) never makes a Shipper ready for orders.
 */
@Module({
  imports: [DriverModule],
  providers: [WalletAccountActivityReader, WalletRepository, WalletService, TopupRequestRepository, TopupAutoLookupRepository, SystemBankAccountRepository, TopupSettlementRepository, TopupPostingService, WalletFeeParametersRepository, ShipperPromoService, CommissionHoldService, WalletAdjustmentRepository, WalletAdjustmentService, WalletCommissionAdjustmentAdapter, WithdrawalRepository, WithdrawalMoneyService, WalletReadRepository, WalletIncomeRepository, CommissionPolicyRepository, WalletDriverPort, WalletReportReader],
  exports: [WalletAccountActivityReader, WalletReportReader, WalletService, TopupRequestRepository, TopupAutoLookupRepository, SystemBankAccountRepository, TopupPostingService, WalletFeeParametersRepository, CommissionHoldService, WalletAdjustmentService, WalletCommissionAdjustmentAdapter, WithdrawalRepository, WithdrawalMoneyService, WalletReadRepository, WalletIncomeRepository, CommissionPolicyRepository, WalletDriverPort],
})
export class WalletModule implements OnModuleInit {
  constructor(private readonly port: DelegatingDriverWalletPort, private readonly wallet: WalletDriverPort) {}
  onModuleInit(): void { this.port.bind(this.wallet); }
}
