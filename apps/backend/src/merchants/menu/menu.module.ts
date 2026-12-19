import { ShopEntitlements } from '../shop-entitlements/shop-entitlements';
import { FeedbackReadModule } from '../../orders-delivery/feedback/feedback-read.module';
import { DynamicModule, Module } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { IdempotencyModule } from '../../platform/idempotency/idempotency.module';
import { OrdersCoreModule } from '../../orders-delivery/orders/orders-core.module';
import { OutboxModule } from '../../platform/outbox/outbox.module';
import { ShopSetupCoreModule } from '../shop-setup/shop-setup-core.module';
import { MenuReadinessModule } from './menu-readiness.module';
import { ShopModule } from '../shop/shop.module';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { DiscoveryController, MenuOwnerController, MenuPublicController } from './menu.controller';
import { DiscoveryService } from './discovery-service';
import { SystemSettingsReader } from '../../admin/system-settings/system-settings-reader';
import { SystemSettingsRepository } from '../../admin/system-settings/system-settings-repository';
import { MenuRepository } from './menu-repository';
import { MenuImageJanitor, MenuImageJanitorRuntime } from './menu-image-janitor';
import { MenuService } from './menu-service';
import { MenuModerationFlow } from './menu-moderation-flow';
import { MenuModerationRepository } from './menu-moderation-repository';
import { MenuReviewNotifier } from './menu-review-notifier';
import { OpsCoreModule } from '../../admin/ops/ops-core.module';

@Module({})
export class MenuModule {
  static register(auth: DynamicModule): DynamicModule {
    return {
      module: MenuModule,
      imports: [auth, OpsCoreModule, FeedbackReadModule, ShopModule, ShopSetupCoreModule, MenuReadinessModule, OrdersCoreModule, TransactionModule, IdempotencyModule, AuditModule, OutboxModule],
      controllers: [MenuOwnerController, MenuPublicController, DiscoveryController],
      providers: [ShopEntitlements, MenuService, MenuRepository, MenuModerationRepository, MenuModerationFlow, MenuReviewNotifier, DiscoveryService, SystemSettingsRepository, SystemSettingsReader, MenuImageJanitor, MenuImageJanitorRuntime],
      exports: [MenuRepository, MenuImageJanitor],
    };
  }
}
