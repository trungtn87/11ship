import { Module } from '@nestjs/common';
import { ShopModule } from '../../merchants/shop/shop.module';
import { WalletModule } from '../wallet/wallet.module';
import { ShopWalletRepository } from './shop-wallet-repository';
import { ShopTopupGateway } from './shop-topup-gateway';
import { ShopWalletService } from './shop-wallet-service';

@Module({
  imports: [WalletModule, ShopModule],
  providers: [ShopWalletRepository, ShopWalletService, ShopTopupGateway],
  exports: [ShopWalletRepository, ShopWalletService, ShopTopupGateway],
})
export class ShopWalletModule {}
