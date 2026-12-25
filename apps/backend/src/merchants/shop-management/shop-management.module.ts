import { DynamicModule, Module } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { IdempotencyModule } from '../../platform/idempotency/idempotency.module';
import { OutboxModule } from '../../platform/outbox/outbox.module';
import { ShopSetupCoreModule } from '../shop-setup/shop-setup-core.module';
import { ShopModule } from '../shop/shop.module';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { ShopManagementController } from './shop-management.controller';
import { ShopLogoController } from './shop-logo.controller';
import { ShopLogoService } from './shop-logo-service';
import { OtpClientIp } from '../../accounts/auth/otp-client-ip';
import { ShopShortLinkRepository } from './shop-short-link-repository';
import { ShopShortLinkService } from './shop-short-link-service';
import { ShopZaloLinkController, ZaloShortLinkPublicController } from './shop-short-link.controller';
import { ShopManagementService } from './shop-management-service';

@Module({})
export class ShopManagementModule {
  static register(auth: DynamicModule): DynamicModule {
    return {
      module: ShopManagementModule,
      imports: [auth, ShopModule, ShopSetupCoreModule, TransactionModule, IdempotencyModule, AuditModule, OutboxModule],
      controllers: [ShopManagementController, ShopLogoController, ShopZaloLinkController, ZaloShortLinkPublicController],
      providers: [ShopManagementService, ShopLogoService, ShopShortLinkRepository, ShopShortLinkService, OtpClientIp],
    };
  }
}
