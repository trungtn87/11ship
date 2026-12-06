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
import { MenuRepository } from './menu-repository';
import { MenuImageJanitor, MenuImageJanitorRuntime } from './menu-image-janitor';
import { MenuService } from './menu-service';

/**
 * Menu (M02-MON). Like Shop management it sits ABOVE Auth (M01) and Shop (M02): it imports the already built Auth dynamic module
 * (session guard + session-authorization participant) and ShopModule. Neither imports it, so the graph is acyclic.
 * `auth` must be the very same object AppModule passes to its own imports.
 */
@Module({})
export class MenuModule {
  static register(auth: DynamicModule): DynamicModule {
    return {
      module: MenuModule,
      imports: [auth, FeedbackReadModule, ShopModule, ShopSetupCoreModule, MenuReadinessModule, OrdersCoreModule, TransactionModule, IdempotencyModule, AuditModule, OutboxModule],
      controllers: [MenuOwnerController, MenuPublicController, DiscoveryController],
      providers: [ShopEntitlements, MenuService, MenuRepository, DiscoveryService, MenuImageJanitor, MenuImageJanitorRuntime],
      // The dish reads an Order needs (M10) go through the owner of the tables.
      exports: [MenuRepository, MenuImageJanitor],
    };
  }
}
