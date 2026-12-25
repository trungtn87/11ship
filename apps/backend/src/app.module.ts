import { ShopSetupModule } from './merchants/shop-setup/shop-setup.module';
import { DiscoveryRouteModule } from './orders-delivery/discovery-route/discovery-route.module';
import { DynamicModule, Module } from '@nestjs/common';
import { ActivationOtpProvider } from './admin/admin-activation/activation-otp-provider';
import { ActivationSmsGatewayBinding } from './admin/admin-activation/activation-otp-providers';
import { AccountDeletionModule } from './accounts/account-deletion/account-deletion.module';
import { LegalModule } from './platform/legal/legal.module';
import { AccountRecoveryModule } from './accounts/account-recovery/account-recovery.module';
import { AdminAuthModule } from './admin/admin-auth/admin-auth.module';
import { AuthModule, AuthModuleOptions } from './accounts/auth/auth.module';
import { AppConfig } from './platform/config/app-config';
import { CustomerProfileModule } from './accounts/customer-profile/customer-profile.module';
import { CustomersModule } from './accounts/customers/customers.module';
import { DeliveryModule } from './orders-delivery/delivery/delivery.module';
import { FeedbackModule } from './orders-delivery/feedback/feedback.module';
import { ConfigModule } from './platform/config/config.module';
import { StartupConfigError } from './platform/config/startup-config-error';
import { DatabaseModule } from './platform/database/database.module';
import { HealthModule } from './platform/health/health.module';
import { JsonLogger } from './platform/logging/json-logger';
import { LoggingModule } from './platform/logging/logging.module';
import { MenuModule } from './merchants/menu/menu.module';
import { NotificationsModule } from './notifications/notifications.module';
import { OpsModule } from './admin/ops/ops.module';
import { OrderChatModule } from './orders-delivery/order-chat/order-chat.module';
import { OrdersModule } from './orders-delivery/orders/orders.module';
import { OnboardingModule } from './accounts/onboarding/onboarding.module';
import { ShipperSelfModule } from './orders-delivery/shipper-self/shipper-self.module';
import { ShopWithdrawalModule } from './finance/shop-wallet/shop-withdrawal.module';
import { WalletTopupModule } from './finance/wallet-topup/wallet-topup.module';
import { SepayModule } from './integrations/sepay/sepay.module';
import { EinvoiceModule } from './integrations/einvoice/einvoice.module';
import { DriverWalletModule } from './finance/driver-wallet/driver-wallet.module';
import { ShopRevenueModule } from './finance/shop-revenue/shop-revenue.module';
import { DriverIncomeModule } from './finance/driver-income/driver-income.module';
import { ShopManagementModule } from './merchants/shop-management/shop-management.module';
import { ShopShortLinkModule } from './merchants/shop-short-link/shop-short-link.module';
import { StoppableRuntime, TestSmsModule } from './integrations/test-sms/test-sms.module';
import { TransactionModule } from './platform/transaction/transaction.module';

export interface AppModuleOptions {
  config: AppConfig;
  logger: JsonLogger;
  auth?: AuthModuleOptions;
  activationOtpProvider?: ActivationOtpProvider | ActivationSmsGatewayBinding;
  testSms?: StoppableRuntime;
}

@Module({})
export class AppModule {
  static register(options: AppModuleOptions): DynamicModule {
    const auth = options.auth === undefined ? undefined : AuthModule.register(options.auth);
    const delivery = auth === undefined ? undefined : DeliveryModule.register(auth);
    const activationConfig = options.config.adminActivation;
    if (activationConfig !== undefined && activationConfig.phoneVerificationMode === 'REQUIRED' && options.activationOtpProvider === undefined) {
      throw new StartupConfigError(['ADMIN_ACTIVATION_OTP_MODE']);
    }
    if (activationConfig !== undefined && activationConfig.phoneVerificationMode === 'DISABLED_TEST' && options.activationOtpProvider !== undefined) {
      throw new StartupConfigError(['ADMIN_ACTIVATION_PHONE_VERIFICATION_MODE']);
    }
    const activation =
      activationConfig === undefined
        ? undefined
        : options.activationOtpProvider === undefined
          ? {}
          : { otpProvider: options.activationOtpProvider };
    return {
      module: AppModule,
      imports: [
        LegalModule,
        ConfigModule.forRoot(options.config),
        ...(options.testSms === undefined ? [] : [TestSmsModule.register(options.testSms)]),
        LoggingModule.forRoot(options.logger),
        DatabaseModule,
        TransactionModule,
        HealthModule,
        SepayModule,
        EinvoiceModule,
        ...(auth === undefined
          ? []
          : [auth, OnboardingModule.register(auth), ShopSetupModule.register(auth), DiscoveryRouteModule, ShopManagementModule.register(auth), ShopShortLinkModule.register(auth), MenuModule.register(auth), CustomerProfileModule.register(auth), CustomersModule.register(auth), ShipperSelfModule.register(auth), ShopWithdrawalModule.register(auth), WalletTopupModule.register(auth), DriverWalletModule.register(auth), ShopRevenueModule.register(auth), DriverIncomeModule.register(auth), delivery as DynamicModule, OrdersModule.register(auth, delivery as DynamicModule), OrderChatModule.register(auth), FeedbackModule.register(auth), NotificationsModule.register(auth), OpsModule.register(auth), AccountRecoveryModule.register(auth), AccountDeletionModule.register(auth)]),
        ...(auth === undefined || options.config.adminAuth === undefined ? [] : [AdminAuthModule.register(auth, activation)]),
      ],
    };
  }
}
