import { ClientLoginLimiter } from '../client-auth/client-login-limiter';
import { ZaloAuthController } from '../zalo-auth/zalo-auth.controller';
import { ZaloAuthService } from '../zalo-auth/zalo-auth-service';
import { ZaloSessionController } from '../zalo-auth/zalo-session.controller';
import { ZaloSessionService } from '../zalo-auth/zalo-session-service';
import { zaloIdentityPortProvider } from '../zalo-auth/zalo-identity-provider';
import { ZaloIdentityRepository } from '../zalo-auth/zalo-identity-repository';
import { WalletModule } from '../../finance/wallet/wallet.module';
import { ClientPasswordService } from '../client-auth/client-password-service';
import { DynamicModule, Module } from '@nestjs/common';
import { AccountActivityRegistry } from '../account-lifecycle/account-activity-registry';
import { AccountDeletionFinalizer } from '../account-lifecycle/account-deletion-finalizer';
import { AccountRecordReader } from '../account-lifecycle/account-record-reader';
import { AuditModule } from '../../platform/audit/audit.module';
import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { ClientAuthController } from '../client-auth/client-auth.controller';
import { CLIENT_AUTH_SETTINGS, clientAuthSettingsFrom } from '../client-auth/client-auth-policy';
import { ClientDeviceBindingParticipant } from '../client-device/client-device-binding-participant';
import { ClientDeviceProofJanitor } from '../client-device/client-device-proof-janitor';
import { ClientDeviceProofService } from '../client-device/client-device-proof-service';
import { DeviceChallengeLimiter } from '../client-device/device-challenge-limiter';
import { ClientDeviceRepository } from '../client-device/client-device-repository';
import { ClientDeviceService } from '../client-device/client-device-service';
import { ClientDeviceController } from '../client-device/client-device.controller';
import { CLIENT_DEVICE_TRUST, ClientDeviceTrust, trustFromConfig } from '../client-device/client-device-trust';
import { ClientIdentityReader } from '../client-auth/client-identity-reader';
import { ClientLoginService } from '../client-auth/client-login-service';
import { ClientRegistrationService } from '../client-auth/client-registration-service';
import { ClientSessionAuthority } from '../client-auth/client-session-authority';
import { ClientSessionService } from '../client-auth/client-session-service';
import { DriverModule } from '../../orders-delivery/driver/driver.module';
import { IdempotencyModule } from '../../platform/idempotency/idempotency.module';
import { OutboxModule } from '../../platform/outbox/outbox.module';
import { ShopModule } from '../../merchants/shop/shop.module';
import { TopupInvoiceBuyers } from '../../finance/invoice-buyer/topup-invoice-buyers';
import { SystemSettingsReader } from '../../admin/system-settings/system-settings-reader';
import { SystemSettingsRepository } from '../../admin/system-settings/system-settings-repository';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { ACCOUNT_ORIGIN_POLICY, AccountOriginPolicy, createAccountOriginPolicy } from './account-origin';
import { authConfigProvider } from './auth-config.provider';
import { AuthController } from './auth.controller';
import { CustomerProfileRepository } from './customer-profile-repository';
import { CustomerProvisioningParticipant } from './customer-provisioning-participant';
import { AdminIdentityParticipant } from './admin-identity-participant';
import { AdminUserAccountParticipant } from './admin-user-account-participant';
import { AdminPasswordVerifier } from './admin-password-verifier';
import { OTP_PROVIDER, OtpProvider } from './otp-provider';
import { isSmsGatewayBinding, SmsGatewayBinding } from './otp-provider-binding';
import { SmsGatewayModule } from '../../integrations/sms-gateway/sms-gateway.module';
import { SmsGatewayOtpProvider } from '../../integrations/sms-gateway/sms-gateway-otp-provider';
import { Argon2idPasswordHasher, PASSWORD_HASHER } from './password-hasher';
import { ProofRepository } from './proof-repository';
import { RoleGrantParticipant } from './role-grant-participant';
import { SessionAuthGuard } from './session-auth.guard';
import { SessionAuthorizationParticipant } from './session-authorization-participant';
import { SessionRepository } from './session-repository';
import { DailyActiveRecorder } from '../daily-active/daily-active-recorder';
import { SessionService } from './session-service';
import { UserRepository } from './user-repository';
import { OtpClientIp } from './otp-client-ip';
import { OtpPolicyRepository } from './otp-policy-repository';
import { VerificationRepository } from './verification-repository';
import { VerificationService } from './verification-service';

export interface AuthModuleOptions {
  readonly otpProvider: OtpProvider | SmsGatewayBinding;
  readonly accountOriginPolicy?: AccountOriginPolicy;
  readonly deviceTrust?: ClientDeviceTrust;
}

@Module({})
export class AuthModule {
  static register(options: AuthModuleOptions): DynamicModule {
    return {
      module: AuthModule,
      imports: [
        TransactionModule,
        IdempotencyModule,
        AuditModule,
        OutboxModule,
        ShopModule,
        DriverModule,
        WalletModule,
        ...(isSmsGatewayBinding(options.otpProvider) ? [SmsGatewayModule] : []),
      ],
      controllers: [AuthController, ClientAuthController, ClientDeviceController, ZaloAuthController, ZaloSessionController],
      providers: [
        authConfigProvider,
        isSmsGatewayBinding(options.otpProvider)
          ? { provide: OTP_PROVIDER, useExisting: SmsGatewayOtpProvider }
          : { provide: OTP_PROVIDER, useValue: options.otpProvider },
        options.accountOriginPolicy === undefined
          ? {
              provide: ACCOUNT_ORIGIN_POLICY,
              inject: [APP_CONFIG],
              useFactory: (config: AppConfig): AccountOriginPolicy =>
                createAccountOriginPolicy({
                  appEnv: config.appEnv,
                  unverifiedTestModeEnabled: config.clientPhoneVerificationMode === 'DISABLED_TEST',
                }),
            }
          : { provide: ACCOUNT_ORIGIN_POLICY, useValue: options.accountOriginPolicy },
        { provide: PASSWORD_HASHER, useFactory: () => new Argon2idPasswordHasher() },
        options.deviceTrust === undefined
          ? {
              provide: CLIENT_DEVICE_TRUST,
              inject: [APP_CONFIG],
              useFactory: (config: AppConfig): ClientDeviceTrust | undefined =>
                config.clientAndroid === undefined ? undefined : trustFromConfig(config.clientAndroid),
            }
          : { provide: CLIENT_DEVICE_TRUST, useValue: options.deviceTrust },
        {
          provide: CLIENT_AUTH_SETTINGS,
          inject: [APP_CONFIG, CLIENT_DEVICE_TRUST],
          useFactory: (config: AppConfig, trust: ClientDeviceTrust | undefined) => clientAuthSettingsFrom(config, trust),
        },
        ClientDeviceRepository,
        ClientDeviceService,
        DeviceChallengeLimiter,
        ClientDeviceProofService,
        ClientDeviceBindingParticipant,
        ClientDeviceProofJanitor,
        ClientIdentityReader,
        ClientRegistrationService,
        ClientLoginService,
        ClientLoginLimiter,
        ZaloAuthService,
        ZaloSessionService,
        ZaloIdentityRepository,
        zaloIdentityPortProvider,
        ClientSessionAuthority,
        ClientSessionService,
        ClientPasswordService,
        VerificationRepository,
        OtpPolicyRepository,
        OtpClientIp,
        ProofRepository,
        UserRepository,
        CustomerProfileRepository,
        SessionRepository,
        SystemSettingsRepository,
        SystemSettingsReader,
        AccountRecordReader,
        AccountActivityRegistry,
        AccountDeletionFinalizer,
        TopupInvoiceBuyers,
        VerificationService,
        DailyActiveRecorder,
        SessionService,
        RoleGrantParticipant,
        CustomerProvisioningParticipant,
        SessionAuthorizationParticipant,
        SessionAuthGuard,
        AdminIdentityParticipant,
        AdminPasswordVerifier,
        AdminUserAccountParticipant,
      ],
      exports: [
        SessionAuthGuard,
        ClientLoginLimiter,
        SessionService,
        ClientDeviceProofService,
        CLIENT_AUTH_SETTINGS,
        ClientDeviceRepository,
        RoleGrantParticipant,
        CustomerProvisioningParticipant,
        SessionAuthorizationParticipant,
        AdminIdentityParticipant,
        AdminPasswordVerifier,
        AdminUserAccountParticipant,
        ACCOUNT_ORIGIN_POLICY,
        ClientSessionAuthority,
        CustomerProfileRepository,
        UserRepository,
        SessionRepository,
        PASSWORD_HASHER,
        VerificationService,
        OtpClientIp,
        OtpPolicyRepository,
        ProofRepository,
        SystemSettingsRepository,
        SystemSettingsReader,
        AccountActivityRegistry,
        AccountDeletionFinalizer,
        TopupInvoiceBuyers,
      ],
    };
  }
}
