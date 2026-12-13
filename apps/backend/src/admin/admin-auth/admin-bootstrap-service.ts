import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AdminIdentityParticipant } from '../../accounts/auth/admin-identity-participant';
import { AdminPasswordVerifier } from '../../accounts/auth/admin-password-verifier';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { TechnicalError } from '../../platform/common/app-errors';
import { AdminLimiterConfig } from '../../platform/config/admin-auth-config';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { ADMIN_AUDIT_ACTIONS, BOOTSTRAP_LOCK_KEY } from './admin-auth-constants';
import { AdminCliError } from './admin-cli-errors';
import { AdminLimitConfigService } from './admin-limit-config-service';
import { AdminMembershipRepository } from './admin-membership-repository';

@Injectable()
export class AdminBootstrapService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly identities: AdminIdentityParticipant,
    private readonly memberships: AdminMembershipRepository,
    private readonly limitConfig: AdminLimitConfigService,
    private readonly verifier: AdminPasswordVerifier,
    private readonly audit: AuditWriter,
  ) {}

  async bootstrapSystem(
    input: { phoneNormalized: string; password: string },
    limiter: AdminLimiterConfig,
  ): Promise<'CREATED' | 'UNCHANGED'> {
    const passwordHash = await this.verifier.hash(input.password);
    const requestId = randomUUID();

    return this.transactions.withTransaction(async (context) => {
      await context.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [BOOTSTRAP_LOCK_KEY]);

      const configState = await this.limitConfig.checkIn(context, limiter);
      if (configState === 'MISSING') {
        throw new AdminCliError('LIMIT_CONFIG_MISSING');
      }
      if (configState === 'MISMATCH') {
        throw new AdminCliError('LIMIT_CONFIG_MISMATCH');
      }

      const systemUserId = await this.memberships.findSystemUserId(context);
      if (systemUserId !== undefined) {
        const holder = await this.identities.lockById(context, systemUserId);
        const system = holder === undefined ? undefined : await this.memberships.lock(context, systemUserId);
        if (holder === undefined || system === undefined || system.adminRole !== 'SYSTEM') {
          throw new TechnicalError('internal', 'SYSTEM membership changed during bootstrap');
        }
        if (holder.phoneNormalized === input.phoneNormalized) {
          return 'UNCHANGED';
        }
        throw new AdminCliError('SYSTEM_ACCOUNT_DIFFERENT');
      }

      const userId = randomUUID();
      const created = await this.identities.insertProvisioned(context, {
        userId,
        phoneNormalized: input.phoneNormalized,
        passwordHash,
      });
      if (!created) {
        throw new AdminCliError('PHONE_ALREADY_REGISTERED');
      }
      await this.memberships.insertSystem(context, userId);
      await this.audit.append(context, {
        requestId,
        actorType: 'SYSTEM',
        action: ADMIN_AUDIT_ACTIONS.systemBootstrapped,
        resourceType: 'user',
        resourceId: userId,
        outcome: 'SUCCESS',
        metadata: { admin_role: 'SYSTEM' },
      });
      return 'CREATED';
    });
  }
}
