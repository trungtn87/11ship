import { Injectable } from '@nestjs/common';
import { ActivationOtpContext, ActivationOtpDelivery, ActivationOtpProvider } from '../../admin/admin-activation/activation-otp-provider';
import { SmsQueueService } from './sms-queue-service';

@Injectable()
export class SmsGatewayActivationOtpProvider implements ActivationOtpProvider {
  readonly mode = 'SMS' as const;

  constructor(private readonly queue: SmsQueueService) {}

  async send(phoneNormalized: string, otp: string, context?: ActivationOtpContext): Promise<ActivationOtpDelivery> {
    if (context === undefined) {
      return { outcome: 'REJECTED' };
    }
    try {
      await this.queue.enqueueActivation(phoneNormalized, otp, { challengeId: context.challengeId, ttlSeconds: context.ttlSeconds });
      return { outcome: 'QUEUED' };
    } catch {
      return { outcome: 'REJECTED' };
    }
  }
}
