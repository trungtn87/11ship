import { Injectable } from '@nestjs/common';
import { AppError } from '../../platform/common/app-errors';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { AuthPrincipal } from '../auth/auth-principal';
import { CustomerProfileRepository } from '../auth/customer-profile-repository';
import { SessionRepository } from '../auth/session-repository';

export interface ZaloAccountView {
  readonly userId: string;
  readonly phone: string;
  readonly fullName: string | null;
}

@Injectable()
export class ZaloSessionService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly sessions: SessionRepository,
    private readonly customers: CustomerProfileRepository,
  ) {}

  async logout(principal: AuthPrincipal): Promise<void> {
    await this.transactions.withTransaction((context) => this.sessions.revokeById(context, principal.sessionId));
  }

  async me(principal: AuthPrincipal): Promise<ZaloAccountView> {
    const profile = await this.transactions.withTransaction((context) => this.customers.findProfile(context, principal.userId));
    if (profile === undefined) {
      throw new AppError('SESSION_INVALID');
    }
    return { userId: principal.userId, phone: principal.phoneNormalized, fullName: profile.fullName };
  }
}
