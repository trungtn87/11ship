import { ShopEntitlements } from '../../merchants/shop-entitlements/shop-entitlements';
import { BusinessAdminController, BusinessClientController } from '../business-dashboard/business.controller';
import { BusinessFinanceService } from '../business-dashboard/finance-service';
import { BusinessFinanceRepository } from '../business-dashboard/finance-repository';
import { ProjectGitHub } from '../business-dashboard/project-github';
import { BusinessReportService } from '../business-dashboard/business-report-service';
import { DailyActiveReader } from '../business-dashboard/daily-active-reader';
import { BusinessPushService } from '../business-dashboard/business-push-service';
import { BusinessDiscordNotifier } from '../business-dashboard/business-discord-notifier';
import { ShipperSettlementModule } from '../../finance/shipper-settlement/shipper-settlement.module';
import { DynamicModule, MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ActivationOtpProvider, ACTIVATION_OTP_PROVIDER } from '../admin-activation/activation-otp-provider';
import { ActivationSmsGatewayBinding, isActivationSmsGatewayBinding } from '../admin-activation/activation-otp-providers';
import { SmsGatewayActivationOtpProvider } from '../../integrations/sms-gateway/sms-gateway-activation-otp-provider';
import { SmsGatewayModule } from '../../integrations/sms-gateway/sms-gateway.module';
import { adminActivationConfigProvider } from '../admin-activation/admin-activation-config.provider';
import { AdminActivationInvalidator } from '../admin-activation/admin-activation-invalidator';
import { AdminActivationLimiter } from '../admin-activation/admin-activation-limiter';
import { AdminActivationRepository } from '../admin-activation/admin-activation-repository';
import { AdminActivationService } from '../admin-activation/admin-activation-service';
import { AdminActivationController } from '../admin-activation/admin-activation.controller';
import { AdminAccountLockService } from '../admin-account-lock/admin-account-lock-service';
import { AdminAccountLockController } from '../admin-account-lock/admin-account-lock.controller';
import { AdminAccountReadRepository } from '../admin-accounts/admin-account-read-repository';
import { AdminAccountReadService } from '../admin-accounts/admin-account-read-service';
import { AdminAccountReadController, AdminPermissionsController } from '../admin-accounts/admin-account-read.controller';
import { AdminErrorLogsController } from '../admin-monitoring/admin-error-logs.controller';
import { ShippingEligibilityModule } from '../../orders-delivery/shipping-policy/shipping-eligibility.module';
import { OrderParametersService } from '../../orders-delivery/shipping-policy/order-parameters-service';
import { ShippingEligibilityPolicyService } from '../../orders-delivery/shipping-policy/shipping-eligibility-policy-service';
import { OrderParametersController, ShippingEligibilityPolicyController, ShippingFeePolicyController } from '../../orders-delivery/shipping-policy/shipping-fee-policy.controller';
import { ShippingFeePolicyService } from '../../orders-delivery/shipping-policy/shipping-fee-policy-service';
import { AdminDeliveryService } from '../admin-deliveries/admin-delivery-service';
import { AdminOrderController } from '../admin-orders/admin-order.controller';
import { AdminOrderChatService } from '../admin-orders/admin-order-chat-service';
import { AdminOrderService } from '../admin-orders/admin-order-service';
import { OrderChatServiceModule } from '../../orders-delivery/order-chat/order-chat-service.module';
import { OrdersCoreModule } from '../../orders-delivery/orders/orders-core.module';
import { OrderViews } from '../../orders-delivery/orders/order-views';
import { ShopModule } from '../../merchants/shop/shop.module';
import { ShopSetupCoreModule } from '../../merchants/shop-setup/shop-setup-core.module';
import { AdminDeliveryController } from '../admin-deliveries/admin-delivery.controller';
import { ComplianceController } from '../compliance/compliance.controller';
import { DocumentService } from '../compliance/document-service';
import { CalendarService } from '../compliance/calendar-service';
import { CalendarRepository } from '../compliance/calendar-repository';
import { CalendarRunner } from '../compliance/calendar-runner';
import { ComplianceService } from '../compliance/compliance-service';
import { ComplianceRepository } from '../compliance/compliance-repository';
import { AdminAccessController } from '../admin-access/admin-access.controller';
import { AdminAccessRepository } from '../admin-access/admin-access-repository';
import { AdminAccessService } from '../admin-access/admin-access-service';
import { AdminConfigController } from '../admin-config/admin-config.controller';
import { AdminConfigRepository } from '../admin-config/admin-config-repository';
import { AdminConfigService } from '../admin-config/admin-config-service';
import { AdminReportController } from '../admin-reports/admin-report.controller';
import { AdminReportRepository } from '../admin-reports/admin-report-repository';
import { AdminReportService } from '../admin-reports/admin-report-service';
import { AccountReportReader } from '../admin-reports/account-report-reader';
import { ReportBuilder } from '../admin-reports/report-builder';
import { ReportExportRunner } from '../admin-reports/report-export-runner';
import { AdminOperationsController } from '../admin-operations/admin-operations.controller';
import { AdminOperationsRepository } from '../admin-operations/admin-operations-repository';
import { AdminOperationsService } from '../admin-operations/admin-operations-service';
import { AdminRightsReader } from '../admin-m12/admin-rights';
import { AdminOverviewController } from '../admin-overview/admin-overview.controller';
import { AdminActionQueueReader } from '../admin-overview/admin-action-queue-reader';
import { AdminActionQueueService } from '../admin-overview/admin-action-queue-service';
import { OpsAnalyticsController } from '../ops-analytics/ops-analytics.controller';
import { OpsAnalyticsRuntime } from '../ops-analytics/ops-analytics-runtime';
import { OpsAnalyticsRepository } from '../ops-analytics/ops-analytics-repository';
import { OpsAnalyticsService } from '../ops-analytics/ops-analytics-service';
import { OpsAnomalyRepository, OpsAnomalySettingsRepository } from '../ops-analytics/ops-anomaly-repository';
import { OpsAnomalyService } from '../ops-analytics/ops-anomaly-service';
import { AdminOperationsMapService } from '../admin-overview/admin-operations-map-service';
import { AdminOverviewService } from '../admin-overview/admin-overview-service';
import { AdminFeedbackController } from '../admin-feedback/admin-feedback.controller';
import { AdminFeedbackService } from '../admin-feedback/admin-feedback-service';
import { COMMISSION_ADJUSTMENT_PORT } from '../../orders-delivery/feedback/feedback-finance-port';
import { FeedbackReadModule } from '../../orders-delivery/feedback/feedback-read.module';
import { AdminNotificationController } from '../../notifications/admin-notification.controller';
import { AdminNotificationService } from '../../notifications/admin-notification-service';
import { NotificationBroadcastRepository } from '../../notifications/notification-broadcast-repository';
import { NotificationBroadcastService } from '../../notifications/notification-broadcast-service';
import { NotificationsReadModule } from '../../notifications/notifications-read.module';
import { OpsAdminController } from '../ops/ops-admin.controller';
import { OpsAdminService } from '../ops/ops-admin-service';
import { OpsCoreModule } from '../ops/ops-core.module';
import { DeliveryCoreModule } from '../../orders-delivery/delivery/delivery-core.module';
import { AdminShipperController, ShipperWalletParametersController, WalletFeeParametersController } from '../admin-shippers/admin-shipper.controller';
import { AdminShipperService } from '../admin-shippers/admin-shipper-service';
import { ShipperWalletParametersService } from '../admin-shippers/shipper-wallet-parameters-service';
import { WalletFeeParametersService } from '../admin-shippers/wallet-fee-parameters-service';
import { WalletFeeParametersRepository } from '../../finance/wallet/wallet-fee-parameters-repository';
import { DriverModule } from '../../orders-delivery/driver/driver.module';
import { AdminTopupController } from '../admin-topups/admin-topup.controller';
import { AdminFinanceController } from '../admin-finance/admin-finance.controller';
import { AdminFinanceReadService } from '../admin-finance/admin-finance-read-service';
import { AdminWithdrawalService } from '../admin-finance/admin-withdrawal-service';
import { AdminShopWithdrawalService } from '../admin-finance/admin-shop-withdrawal-service';
import { ShopWalletModule } from '../../finance/shop-wallet/shop-wallet.module';
import { ShopBankRepository } from '../../finance/shop-wallet/shop-bank-repository';
import { ShopWithdrawalRepository } from '../../finance/shop-wallet/shop-withdrawal-repository';
import { EinvoiceModule } from '../../integrations/einvoice/einvoice.module';
import { SepayModule } from '../../integrations/sepay/sepay.module';
import { AdminTopupService } from '../admin-topups/admin-topup-service';
import { AdminEinvoiceController } from '../admin-einvoices/admin-einvoice.controller';
import { AdminEinvoiceActions } from '../admin-einvoices/admin-einvoice-actions';
import { AdminEinvoiceService } from '../admin-einvoices/admin-einvoice-service';
import { FinanceAccessController } from '../../finance/finance-access/finance-access.controller';
import { FinanceAccessParticipant } from '../../finance/finance-access/finance-access-participant';
import { FinanceAccessRepository } from '../../finance/finance-access/finance-access-repository';
import { FinanceAccessService } from '../../finance/finance-access/finance-access-service';
import { SystemBankAccountService } from '../../finance/finance-access/system-bank-account-service';
import { WalletCommissionAdjustmentAdapter } from '../../finance/wallet/wallet-commission-adjustment.adapter';
import { WalletModule } from '../../finance/wallet/wallet.module';
import { AdminShopController } from '../admin-shops/admin-shop.controller';
import { AdminShopReadRepository } from '../admin-shops/admin-shop-read-repository';
import { AdminShopService } from '../admin-shops/admin-shop-service';
import { AdminServiceAreaController } from '../admin-service-areas/admin-service-area.controller';
import { AdminServiceAreaRepository } from '../admin-service-areas/admin-service-area-repository';
import { AdminServiceAreaService } from '../admin-service-areas/admin-service-area-service';
import { AdminMenuCategoryService } from '../admin-menu-categories/admin-menu-category-service';
import { AdminMenuCategoryController } from '../admin-menu-categories/admin-menu-category.controller';
import { MenuCategoryAdminRepository } from '../../merchants/menu/menu-category-admin-repository';
import { MenuModerationFlow } from '../../merchants/menu/menu-moderation-flow';
import { MenuModerationRepository } from '../../merchants/menu/menu-moderation-repository';
import { MenuRepository } from '../../merchants/menu/menu-repository';
import { SystemSettingsReader } from '../system-settings/system-settings-reader';
import { SystemSettingsRepository } from '../system-settings/system-settings-repository';
import { AdminMenuModerationController } from '../admin-menu-moderation/admin-menu-moderation.controller';
import { AdminMenuModerationService } from '../admin-menu-moderation/admin-menu-moderation-service';
import { ShopRepository } from '../../merchants/shop/shop-repository';
import { AdminInvitationParticipant } from '../admin-invitations/admin-invitation-participant';
import { AdminInvitationRepository } from '../admin-invitations/admin-invitation-repository';
import { AdminInvitationReader } from '../admin-provisioning/admin-invitation-reader';
import { AdminInvitationService } from '../admin-provisioning/admin-invitation-service';
import { AdminOperationRepository } from '../admin-provisioning/admin-operation-repository';
import { AdminOperationService } from '../admin-provisioning/admin-operation-service';
import { AdminProvisioningController } from '../admin-provisioning/admin-provisioning.controller';
import { AdminSystemActor } from '../admin-provisioning/admin-system-actor';
import { AuditModule } from '../../platform/audit/audit.module';
import { TimeoutPolicyService } from '../../orders-delivery/order-timeouts/timeout-policy-service';
import { SystemSettingsController } from '../system-settings/system-settings.controller';
import { OtpPolicyController } from '../system-settings/otp-policy.controller';
import { OtpPolicyService } from '../system-settings/otp-policy-service';
import { OtpPolicyRepository } from '../../accounts/auth/otp-policy-repository';
import { SystemSettingsService } from '../system-settings/system-settings-service';
import { OutboxModule } from '../../platform/outbox/outbox.module';
import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { AdminAuthConfig } from '../../platform/config/admin-auth-config';
import { IdempotencyModule, requireKeyring } from '../../platform/idempotency/idempotency.module';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { adminAuthConfigProvider, ADMIN_AUTH_CONFIG } from './admin-auth-config.provider';
import { AdminAuthController, noStoreMiddleware } from './admin-auth.controller';
import { AdminBootstrapService } from './admin-bootstrap-service';
import { AdminChallengeRepository } from './admin-challenge-repository';
import { AdminCredentialChecks } from './admin-credential-checks';
import { AdminCrypto } from './admin-crypto';
import { AdminFactorRepository } from './admin-factor-repository';
import { ADMIN_LIMITER_KEY, AdminLimiter } from './admin-limiter';
import { AdminLimitConfigRepository } from './admin-limit-config-repository';
import { AdminLimitConfigService } from './admin-limit-config-service';
import { AdminLimitConfigVerifier } from './admin-limit-config-verifier';
import { AdminLimitsRepository } from './admin-limits-repository';
import { AdminLoginService } from './admin-login-service';
import { AdminMembershipRepository } from './admin-membership-repository';
import { AdminSessionRepository } from './admin-session-repository';
import { AdminSessionService } from './admin-session-service';
import { AdminTotpService } from './admin-totp-service';

export interface AdminActivationWiring {
  readonly otpProvider?: ActivationOtpProvider | ActivationSmsGatewayBinding;
}

@Module({})
export class AdminAuthModule implements NestModule {
  static register(auth: DynamicModule, activation?: AdminActivationWiring): DynamicModule {
    return {
      module: AdminAuthModule,
      imports: [
        ShipperSettlementModule,
        auth,
        TransactionModule,
        AuditModule,
        OutboxModule,
        IdempotencyModule,
        DriverModule,
        WalletModule,
        ShopWalletModule,
        SepayModule,
        EinvoiceModule,
        ShippingEligibilityModule,
        DeliveryCoreModule.register(auth),
        OrdersCoreModule,
        OrderChatServiceModule.register(auth),
        ShopModule,
        ShopSetupCoreModule,
        NotificationsReadModule,
        OpsCoreModule,
        FeedbackReadModule,
        ...(activation !== undefined && isActivationSmsGatewayBinding(activation.otpProvider) ? [SmsGatewayModule] : []),
      ],
      controllers: [BusinessAdminController, BusinessClientController, AdminAuthController, AdminProvisioningController, AdminAccountReadController, AdminPermissionsController, AdminErrorLogsController, AdminAccountLockController, SystemSettingsController, OtpPolicyController, AdminMenuCategoryController, AdminMenuModerationController, AdminShopController, AdminServiceAreaController, AdminShipperController, ShipperWalletParametersController, WalletFeeParametersController, ShippingFeePolicyController, ShippingEligibilityPolicyController, OrderParametersController, FinanceAccessController, AdminTopupController, AdminEinvoiceController, AdminFinanceController, AdminDeliveryController, AdminFeedbackController, AdminOrderController, AdminNotificationController, AdminOverviewController, OpsAnalyticsController, AdminAccessController, ComplianceController, AdminConfigController, AdminReportController, AdminOperationsController, OpsAdminController, ...(activation === undefined ? [] : [AdminActivationController])],
      providers: [ShopEntitlements,BusinessFinanceService, BusinessFinanceRepository, BusinessReportService, DailyActiveReader, ProjectGitHub, BusinessPushService, BusinessDiscordNotifier,
        adminAuthConfigProvider,
        {
          provide: ADMIN_LIMITER_KEY,
          inject: [ADMIN_AUTH_CONFIG],
          useFactory: (config: AdminAuthConfig) => config.limiter.key,
        },
        {
          provide: AdminCrypto,
          inject: [APP_CONFIG],
          useFactory: (config: AppConfig) => new AdminCrypto(requireKeyring(config)),
        },
        AdminLimitsRepository,
        AdminLimiter,
        AdminMembershipRepository,
        AdminFactorRepository,
        AdminChallengeRepository,
        AdminSessionRepository,
        AdminCredentialChecks,
        AdminLoginService,
        AdminTotpService,
        AdminSessionService,
        AdminLimitConfigRepository,
        AdminLimitConfigService,
        AdminLimitConfigVerifier,
        AdminBootstrapService,
        AdminInvitationRepository,
        AdminInvitationParticipant,
        AdminInvitationReader,
        AdminOperationRepository,
        AdminSystemActor,
        AdminOperationService,
        AdminInvitationService,
        AdminAccountReadRepository,
        AdminAccountReadService,
        AdminAccountLockService,
        SystemSettingsService, OtpPolicyService, OtpPolicyRepository, TimeoutPolicyService,
        MenuCategoryAdminRepository,
        AdminMenuCategoryService,
        AdminMenuModerationService,
        ShopRepository,
        SystemSettingsReader,
        SystemSettingsRepository,
        MenuModerationFlow,
        MenuModerationRepository,
        MenuRepository,
        AdminShopReadRepository,
        AdminShopService,
        AdminServiceAreaRepository,
        AdminServiceAreaService,
        AdminShipperService,
        ShipperWalletParametersService,
        WalletFeeParametersService,
        WalletFeeParametersRepository,
        FinanceAccessRepository,
        FinanceAccessParticipant,
        FinanceAccessService,
        SystemBankAccountService,
        AdminTopupService,
        AdminEinvoiceService,
        AdminEinvoiceActions,
        AdminWithdrawalService,
        AdminShopWithdrawalService,
        ShopBankRepository,
        ShopWithdrawalRepository,
        AdminFinanceReadService,
        ShippingFeePolicyService,
        ShippingEligibilityPolicyService,
        OrderParametersService,
        AdminDeliveryService,
        AdminFeedbackService,
        { provide: COMMISSION_ADJUSTMENT_PORT, useExisting: WalletCommissionAdjustmentAdapter },
        OrderViews,
        AdminOrderService,
        AdminOrderChatService,
        AdminNotificationService,
        NotificationBroadcastRepository,
        NotificationBroadcastService,
        AdminRightsReader,
        AdminAccessRepository,
        AdminConfigRepository,
        AccountReportReader,
        ReportBuilder,
        AdminReportRepository,
        AdminReportService,
        ReportExportRunner,
        AdminOperationsRepository,
        AdminOperationsService,
        AdminConfigService,
        AdminAccessService,
        CalendarService,
        DocumentService,
        CalendarRepository,
        CalendarRunner,
        ComplianceService,
        ComplianceRepository,
        AdminOverviewService,
        AdminActionQueueReader,
        AdminActionQueueService,
        OpsAnalyticsRepository,
        OpsAnalyticsService,
        OpsAnomalyRepository,
        OpsAnomalySettingsRepository,
        OpsAnomalyService,
        OpsAnalyticsRuntime,
        AdminOperationsMapService,
        OpsAdminService,
        AdminActivationRepository,
        AdminActivationInvalidator,
        ...(activation === undefined
          ? []
          : [
              ...(activation.otpProvider === undefined
                ? []
                : [
                    isActivationSmsGatewayBinding(activation.otpProvider)
                      ? { provide: ACTIVATION_OTP_PROVIDER, useExisting: SmsGatewayActivationOtpProvider }
                      : { provide: ACTIVATION_OTP_PROVIDER, useValue: activation.otpProvider },
                  ]),
              adminActivationConfigProvider,
              AdminActivationLimiter,
              AdminActivationService,
            ]),
      ],
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(noStoreMiddleware).forRoutes(BusinessAdminController, BusinessClientController, AdminAuthController, AdminProvisioningController, AdminAccountReadController, AdminPermissionsController, AdminErrorLogsController, AdminAccountLockController, SystemSettingsController, OtpPolicyController, AdminMenuCategoryController, AdminMenuModerationController, AdminServiceAreaController, AdminShipperController, ShipperWalletParametersController, WalletFeeParametersController, ShippingFeePolicyController, ShippingEligibilityPolicyController, OrderParametersController, FinanceAccessController, AdminTopupController, AdminEinvoiceController, AdminFinanceController, AdminDeliveryController, AdminNotificationController, AdminOverviewController, OpsAnalyticsController, AdminAccessController, ComplianceController, AdminConfigController, AdminReportController, AdminOperationsController, OpsAdminController);
  }
}
