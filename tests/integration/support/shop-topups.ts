import { ShopEligibilityReader } from '../../../apps/backend/src/merchants/shop/shop-eligibility-reader';
import { ShopFeeFreeWindow } from '../../../apps/backend/src/platform/config/shop-fee-free-window';
import { ShopTopupGateway } from '../../../apps/backend/src/finance/shop-wallet/shop-topup-gateway';
import { TopupAutoLookupRepository } from '../../../apps/backend/src/finance/wallet/topup-auto-lookup-repository';
import { WalletFeeParametersRepository } from '../../../apps/backend/src/finance/wallet/wallet-fee-parameters-repository';
import { ShopWalletRepository } from '../../../apps/backend/src/finance/shop-wallet/shop-wallet-repository';
import { ShopDebtReminderRepository } from '../../../apps/backend/src/finance/shop-wallet/shop-debt-reminder-repository';
import { ShopDebtReminderService } from '../../../apps/backend/src/finance/shop-wallet/shop-debt-reminder-service';
import { OutboxWriter } from '../../../apps/backend/src/platform/outbox/outbox-writer';
import { ShopWalletService } from '../../../apps/backend/src/finance/shop-wallet/shop-wallet-service';

export function realShopTopups(): ShopTopupGateway {
  const repository = new ShopWalletRepository();
  const window = new ShopFeeFreeWindow({ shopFeeEnabled: true } as never);
  return new ShopTopupGateway(repository, new ShopWalletService(repository, window, new WalletFeeParametersRepository(), new TopupAutoLookupRepository(), new ShopEligibilityReader(), new ShopDebtReminderService(new ShopDebtReminderRepository(), window, new OutboxWriter())));
}
