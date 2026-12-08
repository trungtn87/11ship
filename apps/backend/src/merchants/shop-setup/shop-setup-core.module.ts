import { Module } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { MenuReadinessModule } from '../menu/menu-readiness.module';
import { OutboxModule } from '../../platform/outbox/outbox.module';
import { ShopModule } from '../shop/shop.module';
import { ShopActivation } from './shop-activation';
import { ShopSetupGate } from './shop-setup-gate';

@Module({
  imports: [ShopModule, MenuReadinessModule, AuditModule, OutboxModule],
  providers: [ShopSetupGate, ShopActivation],
  exports: [ShopSetupGate, ShopActivation],
})
export class ShopSetupCoreModule {}
