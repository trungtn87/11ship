import { Injectable } from '@nestjs/common';
import { AdminCredentialChecks, CheckedAdmin } from '../admin-auth/admin-credential-checks';
import { AdminCrypto } from '../admin-auth/admin-crypto';
import { isExpiredAt } from '../admin-auth/admin-expiry';
import { AdminFactorRepository, FactorRow } from '../admin-auth/admin-factor-repository';
import { AdminSessionRepository, AdminSessionRow, SessionLookup } from '../admin-auth/admin-session-repository';
import { digestToken } from '../../accounts/auth/tokens';
import { AppError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';

export interface LockedActor {
  readonly known: SessionLookup;
  readonly checked: CheckedAdmin;
  readonly factor: FactorRow;
  readonly session: AdminSessionRow;
}

export interface ActorLockModes {
  readonly user: 'write' | 'read';
  readonly factor: 'write' | 'read';
}

@Injectable()
export class AdminSystemActor {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly sessions: AdminSessionRepository,
    private readonly checks: AdminCredentialChecks,
    private readonly factors: AdminFactorRepository,
    private readonly crypto: AdminCrypto,
  ) {}

  async precheck(sessionToken: string | undefined, csrf: { readonly required: boolean; readonly header?: unknown }): Promise<SessionLookup> {
    if (sessionToken === undefined) {
      throw new AppError('ADMIN_SESSION_INVALID');
    }
    const digest = digestToken(sessionToken);
    const known = await this.transactions.withTransaction((context) => this.sessions.findByDigest(context, digest));
    if (known === undefined || known.revoked || known.expiredAtLookup) {
      throw new AppError('ADMIN_SESSION_INVALID');
    }
    if (csrf.required) {
      const ok = this.crypto.csrfMatches(
        { type: 'SESSION', credentialId: known.sessionId, nonce: known.csrfNonce, keyId: known.csrfKeyId },
        csrf.header,
      );
      if (!ok) {
        throw new AppError('ADMIN_CSRF_INVALID');
      }
    }
    return known;
  }

  async lock(context: TransactionContext, known: SessionLookup, modes: ActorLockModes): Promise<LockedActor> {
    const checked = await this.checks.lockAndCheck(context, known, modes.user);
    if (checked === undefined) {
      throw new AppError('ADMIN_SESSION_INVALID');
    }
    const factor =
      modes.factor === 'write'
        ? await this.factors.lock(context, known.userId)
        : await this.factors.lockShared(context, known.userId);
    if (
      factor === undefined ||
      factor.state !== 'ACTIVE' ||
      factor.factorId !== known.factorId ||
      factor.version !== known.factorVersion
    ) {
      throw new AppError('ADMIN_SESSION_INVALID');
    }
    const session = await this.sessions.lockShared(context, known.sessionId);
    if (session === undefined || session.revoked || session.userId !== known.userId) {
      throw new AppError('ADMIN_SESSION_INVALID');
    }
    return { known, checked, factor, session };
  }

  assertSessionLive(actor: LockedActor, nowMs: number): void {
    if (isExpiredAt(actor.session.expiresAtMs, nowMs)) {
      throw new AppError('ADMIN_SESSION_INVALID');
    }
  }

  assertLive(actor: LockedActor, nowMs: number): void {
    if (isExpiredAt(actor.session.expiresAtMs, nowMs)) {
      throw new AppError('ADMIN_SESSION_INVALID');
    }
    if (actor.checked.membership.adminRole !== 'SYSTEM') {
      throw new AppError('ADMIN_FORBIDDEN');
    }
  }
}
