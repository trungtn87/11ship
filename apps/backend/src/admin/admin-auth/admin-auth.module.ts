import { ShopEntitlements } from '../../merchants/shop-entitlements/shop-entitlements';
import { BusinessAdminController, BusinessClientController } from '../business-dashboard/business.controller';
import { BusinessFinanceService } from '../business-dashboard/finance-service';
import { BusinessFinanceRepository } from '../business-dashboard/finance-repository';
import { BusinessReportService } from '../business-dashboard/business-report-service';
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
import { AdminAccessController } from '../admin-access/admin-access.controller';
import { AdminAccessRepository } from '../admin-access/admin-access-repository';
import { AdminAccessService } from '../admin-access/admin-access-service';
import { AdminConfigController } from '../admin-config/admin-config.controller';
import { AdminConfigRepository } from '../admin-config/admin-config-repository';
import { AdminConfigService } from '../admin-config/admin-config-service';
import { AdminReportController } from '../admin-reports/admin-report.controller';
import { AdminReportRepository } from '../admin-reports/admin-report-repository';
import { AdminReportService } from '../admin-reports/admin-report-service';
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
import { SepayModule } from '../../integrations/sepay/sepay.module';
import { AdminTopupService } from '../admin-topups/admin-topup-service';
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

/**
 * Administration web authentication (M01-D-LOGIN). Wired by AppModule only when ADMIN_AUTH_ENABLED=true. It sits ABOVE
 * Auth: it receives the already built Auth dynamic module (the very same object AppModule imports, so Nest sees one
 * AuthModule) and uses only the two narrow ports Auth exports for it - AdminIdentityParticipant and
 * AdminPasswordVerifier. Nothing imports it, so the graph is acyclic and needs no forwardRef. The keyring is required
 * (startup stops naming only the two variables), and the limiter configuration row is verified before listening.
 */
/**
 * Present only when ADMIN_ACTIVATION_ENABLED=true (M01-D-ADMIN-1C). The OTP provider is bound explicitly and exists exactly
 * when the phone verification is REQUIRED; with the local DISABLED_TEST mode there is no OTP step and no provider.
 */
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
        // M03 Shipper tables and ports (repositories, the wallet port, the owner's view).
        DriverModule,
        // M04-B2.2a: the SYSTEM receiving accounts (SQL stays in the Wallet package).
        WalletModule,
        ShopWalletModule,
        // M04 SePay: the evidence inbox the Administrator works down (queue, dismissal) and the link of a manual confirmation to it.
        SepayModule,
        // M06-B/C eligibility and batching (its parameter repository backs the Admin routes below).
        ShippingEligibilityModule,
        // M07.07 deliveries for the Admin routes below (views, the three records, the M06 agreements and the commission hold through their owners).
        DeliveryCoreModule.register(auth),
        // M10.05 order management for the Admin routes below (the Order tables' SQL and the three records through their owner, the shop read port).
        OrdersCoreModule,
        // #191: the order chat service (the Administration reads / writes a conversation and holds its evidence through it).
        OrderChatServiceModule.register(auth),
        ShopModule,
        // Issue #190: the setup gate and the automatic activation (the administration list, preview and re-enable use the very same rules).
        ShopSetupCoreModule,
        // Notification administration shares the queue; the worker itself lives in NotificationsModule.
        NotificationsReadModule,
        // M13 operations: its SQL, engine and Discord sender (the worker lives in OpsModule, never twice).
        OpsCoreModule,
        // M11.03 reviews and complaints for the Admin routes below (the SQL of the M11 tables lives in one place).
        FeedbackReadModule,
        // The activation OTP goes through the SAME SMS gateway queue as the account OTPs (one module instance, no second gateway).
        ...(activation !== undefined && isActivationSmsGatewayBinding(activation.otpProvider) ? [SmsGatewayModule] : []),
      ],
      // M01-D-ADMIN-1B: the SYSTEM invitation routes under /v1/admin ride on the same, conditionally wired module.
      // M01-D-ADMIN-1C: the activation routes under /v1/admin-activation exist only when explicitly enabled.
      controllers: [BusinessAdminController, BusinessClientController, AdminAuthController, AdminProvisioningController, AdminAccountReadController, AdminPermissionsController, AdminErrorLogsController, AdminAccountLockController, SystemSettingsController, OtpPolicyController, AdminMenuCategoryController, AdminShopController, AdminServiceAreaController, AdminShipperController, ShipperWalletParametersController, WalletFeeParametersController, ShippingFeePolicyController, ShippingEligibilityPolicyController, OrderParametersController, FinanceAccessController, AdminTopupController, AdminFinanceController, AdminDeliveryController, AdminFeedbackController, AdminOrderController, AdminNotificationController, AdminOverviewController, OpsAnalyticsController, AdminAccessController, AdminConfigController, AdminReportController, AdminOperationsController, OpsAdminController, ...(activation === undefined ? [] : [AdminActivationController])],
      providers: [ShopEntitlements,BusinessFinanceService, BusinessFinanceRepository, BusinessReportService, BusinessPushService, BusinessDiscordNotifier,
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
        // Read-only account projections (M01-ADMIN account read).
        AdminAccountReadRepository,
        AdminAccountReadService,
        // M01-ADMIN lock / unlock of ordinary USER accounts (D15).
        AdminAccountLockService,
        // SYSTEM-only system settings (OTP switches).
        SystemSettingsService, OtpPolicyService, OtpPolicyRepository, TimeoutPolicyService,
        // M02 dish-group management (SYSTEM, or an ADMIN with the catalog right). The SQL stays in the Menu module's repository.
        MenuCategoryAdminRepository,
        AdminMenuCategoryService,
        // M02 shop management (Quản lý quán): the read projections, the service and (through ShopModule) the status change of the Shop module.
        AdminShopReadRepository,
        AdminShopService,
        // Issue #253: Hệ thống -> Vùng hoạt động (SYSTEM writes, any ADMIN reads).
        AdminServiceAreaRepository,
        AdminServiceAreaService,
        // M03 Shipper management (SYSTEM, or an ADMIN with the DRIVER permissions) and the SYSTEM-only Shipper wallet parameters.
        AdminShipperService,
        ShipperWalletParametersService,
        WalletFeeParametersService,
        WalletFeeParametersRepository,
        // M04 finance access (SYSTEM gives each right to an ADMIN, default deny) and the SYSTEM-only receiving accounts (always created not receiving).
        FinanceAccessRepository,
        FinanceAccessParticipant,
        FinanceAccessService,
        SystemBankAccountService,
        // M04-B2.2b Admin reconciliation of the Shipper top-up requests (the ledger posting itself stays in WalletModule).
        AdminTopupService,
        // M04-C: withdrawals (process, confirm, reconcile), the finance reads and the commission policy.
        AdminWithdrawalService,
        AdminShopWithdrawalService,
        ShopBankRepository,
        ShopWithdrawalRepository,
        AdminFinanceReadService,
        // M06-A flexible shipping-fee table (SYSTEM changes, any ADMIN reads).
        ShippingFeePolicyService,
        ShippingEligibilityPolicyService,
        OrderParametersService,
        // M07.07 delivery management (SYSTEM, or an ADMIN with the SHOP / DRIVER permissions).
        AdminDeliveryService,
        AdminFeedbackService,
        // The money part of a commission adjustment goes to the wallet package (M04), never to the ledger directly.
        { provide: COMMISSION_ADJUSTMENT_PORT, useExisting: WalletCommissionAdjustmentAdapter },
        // M10.05 order management (SYSTEM, or an ADMIN with the SHOP / DRIVER permissions).
        OrderViews,
        AdminOrderService,
        AdminOrderChatService,
        AdminNotificationService,
        NotificationBroadcastRepository,
        NotificationBroadcastService,
        // M12: what an administrator may see right now, and the overview that only reads (M12-A).
        AdminRightsReader,
        // M12-C: SYSTEM manages the ADMIN accounts (permissions, lock, sessions).
        AdminAccessRepository,
        // M12-D: the configuration of the owners in one read (no second source of values).
        AdminConfigRepository,
        // M12-E: reports and their export jobs (the runner is not started in tests).
        ReportBuilder,
        AdminReportRepository,
        AdminReportService,
        ReportExportRunner,
        AdminOperationsRepository,
        AdminOperationsService,
        AdminConfigService,
        AdminAccessService,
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
        // M13 operations administration (SYSTEM everything; an ADMIN only the scope SYSTEM granted).
        OpsAdminService,
        // The 1B section 8.8 hook is always present (1B calls it); it is a no-op when no activation attempt exists.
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
    consumer.apply(noStoreMiddleware).forRoutes(BusinessAdminController, BusinessClientController, AdminAuthController, AdminProvisioningController, AdminAccountReadController, AdminPermissionsController, AdminErrorLogsController, AdminAccountLockController, SystemSettingsController, OtpPolicyController, AdminMenuCategoryController, AdminServiceAreaController, AdminShipperController, ShipperWalletParametersController, WalletFeeParametersController, ShippingFeePolicyController, ShippingEligibilityPolicyController, OrderParametersController, FinanceAccessController, AdminTopupController, AdminFinanceController, AdminDeliveryController, AdminNotificationController, AdminOverviewController, OpsAnalyticsController, AdminAccessController, AdminConfigController, AdminReportController, AdminOperationsController, OpsAdminController);
    // The activation transport headers are an application-level middleware in configureApp (app.setup.ts): it must precede
    // the body parser, which module middleware does not.
  }
}
