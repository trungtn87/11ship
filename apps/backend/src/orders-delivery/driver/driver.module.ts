import { Module } from '@nestjs/common';
import { DriverActiveGuard } from './driver-active-guard';
import { DriverAdminQueryRepository } from './driver-admin-query-repository';
import { DriverBankRepository } from './driver-bank-repository';
import { DriverEventRepository } from './driver-event-repository';
import { DelegatingDriverWalletPort, DRIVER_WALLET_PORT } from './driver-wallet-port';
import { ShipperViewBuilder } from './shipper-view';
import { ShipperWalletParametersReader, ShipperWalletParametersRepository } from './shipper-wallet-parameters';
import { DriverEligibilityReader } from './driver-eligibility-reader';
import { DriverRepository } from './driver-repository';

@Module({
  providers: [
    DriverRepository,
    DriverEligibilityReader,
    DriverActiveGuard,
    DriverBankRepository,
    DriverEventRepository,
    DriverAdminQueryRepository,
    ShipperWalletParametersRepository,
    ShipperWalletParametersReader,
    ShipperViewBuilder,
    DelegatingDriverWalletPort,
    { provide: DRIVER_WALLET_PORT, useExisting: DelegatingDriverWalletPort },
  ],
  exports: [
    DriverRepository,
    DriverEligibilityReader,
    DriverActiveGuard,
    DriverBankRepository,
    DriverEventRepository,
    DriverAdminQueryRepository,
    ShipperWalletParametersRepository,
    ShipperWalletParametersReader,
    ShipperViewBuilder,
    DRIVER_WALLET_PORT,
    DelegatingDriverWalletPort,
  ],
})
export class DriverModule {}
