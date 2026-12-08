import { DynamicModule, Module } from '@nestjs/common';
import { DriverModule } from '../../orders-delivery/driver/driver.module';
import { DriverWalletAccess } from '../driver-wallet/driver-wallet-access';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { WalletModule } from '../wallet/wallet.module';
import { DriverIncomeController } from './driver-income.controller';
import { DriverIncomeService } from './driver-income.service';

@Module({})
export class DriverIncomeModule {
  static register(auth: DynamicModule): DynamicModule {
    return {
      module: DriverIncomeModule,
      imports: [auth, DriverModule, TransactionModule, WalletModule],
      controllers: [DriverIncomeController],
      providers: [DriverWalletAccess, DriverIncomeService],
    };
  }
}
