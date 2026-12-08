import { Inject, Injectable } from '@nestjs/common';
import { ADMIN_AUTH_CONFIG } from '../admin-auth/admin-auth-config.provider';
import { LIMIT_KINDS } from '../admin-auth/admin-auth-constants';
import { ipLimiterIdentity } from '../admin-auth/client-ip';
import { AdminLimitsRepository, BucketRef } from '../admin-auth/admin-limits-repository';
import { AdminAuthRateLimitError } from '../../platform/common/app-errors';
import { AdminAuthConfig, AdminLimiterKey } from '../../platform/config/admin-auth-config';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { AdminActivationConfig } from '../../platform/config/admin-activation-config';
import { ADMIN_ACTIVATION_CONFIG } from './admin-activation-config.provider';

@Injectable()
export class AdminActivationLimiter {
  readonly #key: AdminLimiterKey;
  readonly #limit: number;
  readonly #windowSeconds: number;

  constructor(
    private readonly transactions: TransactionManager,
    private readonly limits: AdminLimitsRepository,
    @Inject(ADMIN_AUTH_CONFIG) config: AdminAuthConfig,
    @Inject(ADMIN_ACTIVATION_CONFIG) activation: AdminActivationConfig,
  ) {
    this.#key = config.limiter.key;
    this.#limit = activation.limits.requestLimit;
    this.#windowSeconds = activation.limits.requestWindowSeconds;
  }

  linkBucket(ip: string): BucketRef {
    return { bucketKey: this.#key.bucketKey(LIMIT_KINDS.activationLinkIp, ipLimiterIdentity(ip)), kind: LIMIT_KINDS.activationLinkIp };
  }

  otpSendBucket(invitationId: string): BucketRef {
    return { bucketKey: this.#key.bucketKey(LIMIT_KINDS.activationOtpSend, invitationId), kind: LIMIT_KINDS.activationOtpSend };
  }

  totpBucket(invitationId: string): BucketRef {
    return { bucketKey: this.#key.bucketKey(LIMIT_KINDS.activationTotp, invitationId), kind: LIMIT_KINDS.activationTotp };
  }

  async reserveRequest(ip: string): Promise<void> {
    const bucketKey = this.#key.bucketKey(LIMIT_KINDS.activationRequestIp, ipLimiterIdentity(ip));
    const reservation = await this.transactions.withTransaction((context: TransactionContext) =>
      this.limits.reserveRequest(context, {
        bucketKey,
        kind: LIMIT_KINDS.activationRequestIp,
        limit: this.#limit,
        windowSeconds: this.#windowSeconds,
      }),
    );
    if (!reservation.allowed) {
      throw new AdminAuthRateLimitError(reservation.retryAfterSeconds);
    }
  }
}
