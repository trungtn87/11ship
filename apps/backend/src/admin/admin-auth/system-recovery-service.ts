import { randomUUID } from 'node:crypto';
import { AdminSessionRevocationParticipant } from '../../accounts/auth/admin-session-revocation-participant';
import { AdminPasswordVerifier } from '../../accounts/auth/admin-password-verifier';
import { UserRepository } from '../../accounts/auth/user-repository';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { TechnicalError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { ADMIN_AUDIT_ACTIONS } from './admin-auth-constants';
import { AdminChallengeRepository } from './admin-challenge-repository';
import { AdminCliError } from './admin-cli-errors';
import { AdminFactorRepository } from './admin-factor-repository';
import { AdminMembershipRepository } from './admin-membership-repository';
import { AdminSessionRepository } from './admin-session-repository';

export const SYSTEM_RECOVERY_VERIFICATION_MARK = 'LOCAL_SERVER_OPERATOR_TEST';

export class SystemRecoveryService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly users: UserRepository,
    private readonly memberships: AdminMembershipRepository,
    private readonly sessions: AdminSessionRevocationParticipant,
    private readonly adminSessions: AdminSessionRepository,
    private readonly challenges: AdminChallengeRepository,
    private readonly verifier: AdminPasswordVerifier,
    private readonly audit: AuditWriter,
    private readonly factors: AdminFactorRepository,
    private readonly identityGuard?: (context: TransactionContext) => Promise<boolean>,
  ) {}

  async check(phoneNormalized: string): Promise<{ version: number }> {
    return this.transactions.withTransaction(async (context) => {
      await this.#guard(context);
      const target = await this.#find(context, phoneNormalized, 'read');
      if (target === undefined) {
        throw new AdminCliError('SYSTEM_TARGET_NOT_FOUND');
      }
      return { version: target.version };
    });
  }

  async apply(input: {
    phoneNormalized: string;
    password: string;
    expectedVersion: number;
    server?: { resetTotp: boolean };
  }): Promise<{ version: number; totp: 'REMOVED' | 'NONE' | 'KEPT' }> {
    const passwordHash = await this.verifier.hash(input.password);
    const requestId = randomUUID();
    return this.transactions.withTransaction(async (context) => {
      await this.#guard(context);
      const target = await this.#find(context, input.phoneNormalized, 'write');
      if (target === undefined) {
        throw new AdminCliError('SYSTEM_TARGET_NOT_FOUND');
      }
      if (target.version !== input.expectedVersion) {
        throw new AdminCliError('VERSION_CONFLICT');
      }
      const version = await this.users.setPasswordHash(context, { userId: target.userId, passwordHash });
      if (version === undefined) {
        throw new TechnicalError('internal', 'Locked account could not be updated');
      }
      await this.sessions.revokeAllForUser(context, target.userId);
      await this.adminSessions.revokeAllForUser(context, target.userId);
      let totp: 'REMOVED' | 'NONE' | 'KEPT' = 'KEPT';
      if (input.server?.resetTotp === true) {
        totp = (await this.factors.deleteForUser(context, target.userId)) ? 'REMOVED' : 'NONE';
      }
      await this.challenges.supersedeUnconsumed(context, target.userId);
      await this.audit.append(context, {
        requestId,
        actorType: 'SYSTEM',
        actorId: null,
        action: input.server === undefined ? ADMIN_AUDIT_ACTIONS.systemPasswordRecovered : ADMIN_AUDIT_ACTIONS.systemRecoveredOnServer,
        resourceType: 'user',
        resourceId: target.userId,
        resourceVersion: version,
        outcome: 'SUCCESS',
        metadata:
          input.server === undefined
            ? {
                execution_context: 'LOCAL_OPERATOR',
                target_user_id: target.userId,
                version,
                verification: SYSTEM_RECOVERY_VERIFICATION_MARK,
              }
            : {
                execution_context: 'SERVER_OPERATOR',
                target_user_id: target.userId,
                version,
                totp,
              },
      });
      return { version, totp };
    });
  }

  async #guard(context: TransactionContext): Promise<void> {
    if (this.identityGuard !== undefined && !(await this.identityGuard(context))) {
      throw new AdminCliError('TARGET_IDENTITY_REFUSED');
    }
  }

  async #find(
    context: TransactionContext,
    phoneNormalized: string,
    mode: 'read' | 'write',
  ): Promise<{ userId: string; version: number } | undefined> {
    const systemUserId = await this.memberships.findSystemUserId(context);
    if (systemUserId === undefined) {
      return undefined;
    }
    const user =
      mode === 'write'
        ? await this.users.lockResetTarget(context, systemUserId)
        : await this.users.readResetTarget(context, systemUserId);
    if (user === undefined || user.phoneNormalized !== phoneNormalized || user.accountOrigin !== 'ADMIN_PROVISIONED') {
      return undefined;
    }
    const membership =
      mode === 'write' ? await this.memberships.lock(context, systemUserId) : await this.memberships.find(context, systemUserId);
    if (membership === undefined || membership.adminRole !== 'SYSTEM') {
      return undefined;
    }
    return { userId: user.userId, version: user.version };
  }
}
