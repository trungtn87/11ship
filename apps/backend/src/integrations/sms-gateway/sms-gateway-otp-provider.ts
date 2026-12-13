import { Injectable } from '@nestjs/common';
import { OtpDelivery, OtpProvider, OtpQueuedReceipt, OtpQuotaLane, OtpReadiness } from '../../accounts/auth/otp-provider';
import { SmsQueueService } from './sms-queue-service';

@Injectable()
export class SmsGatewayOtpProvider implements OtpProvider {
  constructor(private readonly queue: SmsQueueService) {}

  async assertReady(phoneNormalized: string, lane: OtpQuotaLane): Promise<OtpReadiness> {
    return this.queue.assertReady(phoneNormalized, lane);
  }

  async sendRegisterOtp(phoneNormalized: string, otp: string, delivery?: OtpDelivery): Promise<OtpQueuedReceipt> {
    return this.#queue(phoneNormalized, otp, delivery, 'REGISTER');
  }

  async sendResetOtp(phoneNormalized: string, otp: string, delivery: OtpDelivery): Promise<OtpQueuedReceipt> {
    return this.#queue(phoneNormalized, otp, delivery, 'RESET_PASSWORD');
  }

  async #queue(phoneNormalized: string, otp: string, delivery: OtpDelivery | undefined, purpose: OtpDelivery['purpose']): Promise<OtpQueuedReceipt> {
    if (delivery === undefined || delivery.purpose !== purpose) {
      throw new Error('delivery context is required');
    }
    await this.queue.enqueue(phoneNormalized, otp, {
      verificationId: delivery.verificationId,
      purpose,
      ttlSeconds: delivery.ttlSeconds,
    });
    return { queued: true };
  }
}
