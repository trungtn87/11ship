import { Module } from '@nestjs/common';
import { WalletModule } from '../wallet/wallet.module';
import { ShopWalletRepository } from './shop-wallet-repository';
import { ShopTopupGateway } from './shop-topup-gateway';
import { ShopWalletService } from './shop-wallet-service';

/**
 * The shop wallet and its monthly fee (Owner decision 2026-12-06). A participant: it opens no transaction and has no route of its own. The Orders module binds
 * to it (the accept gate and the fee when an order is completed), the shop API module exposes it, and the SePay settlement credits top-ups through it.
 * ShopFeeFreeWindow comes from the global ConfigModule.
 */
@Module({
  imports: [WalletModule],
  providers: [ShopWalletRepository, ShopWalletService, ShopTopupGateway],
  exports: [ShopWalletRepository, ShopWalletService, ShopTopupGateway],
})
export class ShopWalletModule {}
