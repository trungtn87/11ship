import { Module } from '@nestjs/common';
import { ShopModule } from '../../merchants/shop/shop.module';
import { OutboxModule } from '../../platform/outbox/outbox.module';
import { WalletModule } from '../wallet/wallet.module';
import { ShopDebtReminderRepository } from './shop-debt-reminder-repository';
import { ShopDebtReminderService } from './shop-debt-reminder-service';
import { ShopWalletRepository } from './shop-wallet-repository';
import { ShopTopupGateway } from './shop-topup-gateway';
import { ShopWalletService } from './shop-wallet-service';

@Module({
  imports: [WalletModule, ShopModule, OutboxModule],
  providers: [ShopWalletRepository, ShopDebtReminderRepository, ShopDebtReminderService, ShopWalletService, ShopTopupGateway],
  exports: [ShopWalletRepository, ShopWalletService, ShopTopupGateway],
})
export class ShopWalletModule {}
