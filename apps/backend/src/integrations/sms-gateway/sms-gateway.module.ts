import { Module } from '@nestjs/common';
import { OtpPolicyRepository } from '../../accounts/auth/otp-policy-repository';
import { VerificationRepository } from '../../accounts/auth/verification-repository';
import { OpsCoreModule } from '../../admin/ops/ops-core.module';
import { TransactionModule } from '../../platform/transaction/transaction.module';
import { SmsGatewayAuthGuard } from './sms-gateway-auth.guard';
import { SmsGatewayActivationOtpProvider } from './sms-gateway-activation-otp-provider';
import { SmsGatewayOtpProvider } from './sms-gateway-otp-provider';
import { SmsGatewayRepository } from './sms-gateway-repository';
import { SmsGatewayController } from './sms-gateway.controller';
import { SmsKeyringHolder, SmsQueueService } from './sms-queue-service';
import { SmsQueueSweeper } from './sms-queue-sweeper';

@Module({
  imports: [TransactionModule, OpsCoreModule],
  controllers: [SmsGatewayController],
  providers: [SmsGatewayRepository, VerificationRepository, OtpPolicyRepository, SmsKeyringHolder, SmsQueueService, SmsGatewayOtpProvider, SmsGatewayActivationOtpProvider, SmsGatewayAuthGuard, SmsQueueSweeper],
  exports: [SmsGatewayOtpProvider, SmsGatewayActivationOtpProvider, SmsQueueService],
})
export class SmsGatewayModule {}
