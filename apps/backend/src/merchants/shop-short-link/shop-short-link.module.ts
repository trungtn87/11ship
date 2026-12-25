import { DynamicModule, Module } from '@nestjs/common';
import { OtpClientIp } from '../../accounts/auth/otp-client-ip';
import { AuditModule } from '../../platform/audit/audit.module';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { ShopModule } from '../shop/shop.module';
import { ShopShortLinkService } from './shop-short-link-service';
import { ShopZaloLinkController, ZaloShortLinkPublicController } from './shop-short-link.controller';

@Module({})
export class ShopShortLinkModule {
  static register(auth: DynamicModule): DynamicModule {
    return {
      module: ShopShortLinkModule,
      imports: [auth, ShopModule, TransactionModule, AuditModule],
      controllers: [ShopZaloLinkController, ZaloShortLinkPublicController],
      providers: [ShopShortLinkService, OtpClientIp],
    };
  }
}
