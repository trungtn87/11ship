import { Module } from '@nestjs/common';
import { OtpClientIp } from '../../accounts/auth/otp-client-ip';
import { M14RoutingModule } from '../delivery/m14-routing.module';
import { ShopSetupCoreModule } from '../../merchants/shop-setup/shop-setup-core.module';
import { ShopModule } from '../../merchants/shop/shop.module';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { DiscoveryRouteController } from './discovery-route.controller';
import { DiscoveryRouteService } from './discovery-route-service';

@Module({
  imports: [ShopModule, ShopSetupCoreModule, M14RoutingModule, TransactionModule],
  controllers: [DiscoveryRouteController],
  providers: [DiscoveryRouteService, OtpClientIp],
})
export class DiscoveryRouteModule {}
