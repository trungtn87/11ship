import { WalletModule } from '../../finance/wallet/wallet.module';
import { DynamicModule, Module } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { DriverModule } from '../../orders-delivery/driver/driver.module';
import { IdempotencyModule } from '../../platform/idempotency/idempotency.module';
import { OutboxModule } from '../../platform/outbox/outbox.module';
import { ShopSetupCoreModule } from '../../merchants/shop-setup/shop-setup-core.module';
import { ShopModule } from '../../merchants/shop/shop.module';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { DriverOnboardingController } from './driver-onboarding.controller';
import { DriverOnboardingService } from './driver-onboarding-service';
import { ShopOnboardingController } from './shop-onboarding.controller';
import { ShopOnboardingService } from './shop-onboarding-service';
import { ShopProfileQueryService } from './shop-profile-query-service';
import { ShopServiceAreaQueryService } from './shop-service-area-query-service';

@Module({})
export class OnboardingModule {
  static register(auth: DynamicModule): DynamicModule {
    return {
      module: OnboardingModule,
      imports: [auth, ShopModule, ShopSetupCoreModule, DriverModule, WalletModule, TransactionModule, IdempotencyModule, AuditModule, OutboxModule],
      controllers: [ShopOnboardingController, DriverOnboardingController],
      providers: [ShopOnboardingService, ShopProfileQueryService, ShopServiceAreaQueryService, DriverOnboardingService],
    };
  }
}
