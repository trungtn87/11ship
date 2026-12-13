import { Injectable } from '@nestjs/common';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { CUSTOMER_ROLE } from '../auth/auth-constants';
import { AuthPrincipal } from '../auth/auth-principal';
import { CustomerProfileRepository } from '../auth/customer-profile-repository';
import { UserRepository } from '../auth/user-repository';
import { ClientSessionAuthority } from '../client-auth/client-session-authority';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { IdempotencyExecutor, JsonObject } from '../../platform/idempotency/idempotency-executor';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import {
  CUSTOMER_PROFILE_MAX_VERSION,
  CUSTOMER_PROFILE_RESOURCE_TYPE,
  CUSTOMER_PROFILE_SCOPE_TYPE,
  CUSTOMER_PROFILE_UPDATE_AUDIT_ACTION,
  CUSTOMER_PROFILE_UPDATE_OPERATION_ID,
} from './customer-profile-constants';
import { CustomerProfileUpdateInput } from './customer-profile-validation';

export type CustomerProfileView = { user_id: string; full_name: string | null; version: number };

@Injectable()
export class CustomerProfileService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly executor: IdempotencyExecutor,
    private readonly authority: ClientSessionAuthority,
    private readonly users: UserRepository,
    private readonly customers: CustomerProfileRepository,
    private readonly audit: AuditWriter,
  ) {}

  async read(principal: AuthPrincipal): Promise<CustomerProfileView | null> {
    return this.transactions.withTransaction(async (context) => {
      const actor = await this.authority.lock(context, principal, 'share');
      await this.#requireCustomer(context, actor.userId);
      const profile = await this.customers.findProfile(context, actor.userId);
      return profile === undefined ? null : viewOf(actor.userId, profile.fullName, profile.version);
    });
  }

  async update(
    principal: AuthPrincipal,
    input: CustomerProfileUpdateInput,
    idempotencyKey: string | readonly string[] | undefined,
    requestId: string,
  ): Promise<CustomerProfileView> {
    const outcome = await this.executor.execute(
      {
        scopeType: CUSTOMER_PROFILE_SCOPE_TYPE,
        scopeId: principal.userId,
        operationId: CUSTOMER_PROFILE_UPDATE_OPERATION_ID,
        idempotencyKey,
        logicalRequest: { full_name: input.fullName, expected_version: input.expectedVersion },
        replay: {
          kind: 'sensitive',
          authorize: async (context, guard) => {
            await this.#authorizeReplay(context, guard, principal);
            return true;
          },
        },
      },
      (context) => this.#update(context, principal, input, requestId),
    );
    const stored = outcome.payload as CustomerProfileView;
    return viewOf(stored.user_id, stored.full_name, stored.version);
  }

  async #update(context: TransactionContext, principal: AuthPrincipal, input: CustomerProfileUpdateInput, requestId: string) {
    const actor = await this.authority.lock(context, principal, 'update');
    await this.#requireCustomer(context, actor.userId);

    const current = await this.customers.lockProfile(context, actor.userId);
    if (current === undefined) {
      throw new AppError('ROLE_NOT_AVAILABLE');
    }
    if (current.version !== input.expectedVersion || current.version >= CUSTOMER_PROFILE_MAX_VERSION) {
      throw new AppError('VERSION_CONFLICT');
    }
    const updated = await this.customers.updateFullName(context, actor.userId, input.fullName, current.version);
    if (updated === undefined) {
      throw new AppError('VERSION_CONFLICT');
    }

    await this.audit.append(context, {
      requestId,
      actorType: 'USER',
      actorId: actor.userId,
      action: CUSTOMER_PROFILE_UPDATE_AUDIT_ACTION,
      resourceType: CUSTOMER_PROFILE_RESOURCE_TYPE,
      resourceId: actor.userId,
      resourceVersion: updated.version,
      outcome: 'SUCCESS',
      metadata: { user_id: actor.userId, from_version: current.version, to_version: updated.version },
    });

    return {
      status: 200,
      replayGuard: { user_id: actor.userId },
      payload: viewOf(actor.userId, updated.fullName, updated.version),
    };
  }

  async #authorizeReplay(context: TransactionContext, guard: JsonObject, principal: AuthPrincipal): Promise<void> {
    const { user_id: userId } = guard;
    if (!isCanonicalUuid(userId) || userId !== principal.userId) {
      throw new TechnicalError('internal', 'Invalid replay guard');
    }
    const actor = await this.authority.lock(context, principal, 'update');
    await this.#requireCustomer(context, actor.userId);
  }

  async #requireCustomer(context: TransactionContext, userId: string): Promise<void> {
    if (!(await this.users.hasRole(context, userId, CUSTOMER_ROLE))) {
      throw new AppError('ROLE_NOT_AVAILABLE');
    }
  }
}

function viewOf(userId: string, fullName: string | null, version: number): CustomerProfileView {
  return { user_id: userId, full_name: fullName, version };
}
