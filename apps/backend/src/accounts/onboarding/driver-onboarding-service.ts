import { WalletService } from '../../finance/wallet/wallet-service';
import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { RoleGrantParticipant } from '../auth/role-grant-participant';
import { SessionActor, SessionAuthorizationParticipant } from '../auth/session-authorization-participant';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { DriverRepository } from '../../orders-delivery/driver/driver-repository';
import { IdempotencyExecutor, JsonObject } from '../../platform/idempotency/idempotency-executor';
import { OutboxWriter } from '../../platform/outbox/outbox-writer';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { DriverOnboardingInput } from './driver-onboarding-validation';
import {
  DRIVER_CREATE_OPERATION_ID,
  DRIVER_ONBOARDED_EVENT_SCHEMA_VERSION,
  DRIVER_ONBOARDED_EVENT_TYPE,
  DRIVER_RESOURCE_TYPE,
  ONBOARDING_AUDIT_ACTIONS,
  ONBOARDING_SCOPE_TYPE,
} from './onboarding-constants';
import { OnboardingOutcome } from './shop-onboarding-service';

@Injectable()
export class DriverOnboardingService {
  constructor(
    private readonly executor: IdempotencyExecutor,
    private readonly sessionAuth: SessionAuthorizationParticipant,
    private readonly roleGrants: RoleGrantParticipant,
    private readonly drivers: DriverRepository,
    private readonly audit: AuditWriter,
    private readonly outbox: OutboxWriter,
    private readonly wallets: WalletService,
  ) {}

  async create(
    actor: SessionActor,
    input: DriverOnboardingInput,
    idempotencyKey: string | readonly string[] | undefined,
    requestId: string,
  ): Promise<OnboardingOutcome> {
    const userId = actor.userId;
    const outcome = await this.executor.execute(
      {
        scopeType: ONBOARDING_SCOPE_TYPE,
        scopeId: userId,
        operationId: DRIVER_CREATE_OPERATION_ID,
        idempotencyKey,
        logicalRequest: { full_name: input.fullName, plate_number: input.plateNumber },
        replay: { kind: 'sensitive', authorize: (context, guard) => this.#authorizeReplay(context, guard, actor) },
      },
      (context) => this.#create(context, actor, input, requestId),
    );
    return { status: outcome.status, payload: outcome.payload, replayed: outcome.replayed };
  }

  async #create(context: TransactionContext, actor: SessionActor, input: DriverOnboardingInput, requestId: string) {
    const userId = actor.userId;
    await this.sessionAuth.lockAuthorizedActor(context, actor);
    await this.sessionAuth.assertNewWorkAllowed(context, userId);

    if ((await this.drivers.lockByUserId(context, userId)) !== undefined) {
      throw new AppError('DRIVER_PROFILE_EXISTS');
    }

    const driverId = randomUUID();
    const inserted = await this.drivers.insertPending(context, {
      driverId,
      userId,
      fullName: input.fullName,
      plateNumber: input.plateNumber,
    });
    if (!inserted) {
      throw new AppError('DRIVER_PROFILE_EXISTS');
    }
    await this.roleGrants.grant(context, userId, 'DRIVER');
    await this.wallets.ensureZeroWallet(context, driverId);

    await this.audit.append(context, {
      requestId,
      actorType: 'USER',
      actorId: userId,
      action: ONBOARDING_AUDIT_ACTIONS.driverCreate,
      resourceType: DRIVER_RESOURCE_TYPE,
      resourceId: driverId,
      resourceVersion: 1,
      outcome: 'SUCCESS',
      metadata: { role: 'DRIVER' },
    });
    await this.outbox.append(context, {
      eventType: DRIVER_ONBOARDED_EVENT_TYPE,
      eventSchemaVersion: DRIVER_ONBOARDED_EVENT_SCHEMA_VERSION,
      resourceType: DRIVER_RESOURCE_TYPE,
      resourceId: driverId,
      resourceVersion: 1,
      payload: { driver_id: driverId, user_id: userId },
    });

    return {
      status: 201,
      replayGuard: { user_id: userId },
      payload: {
        driver_id: driverId,
        status: 'ACTIVE',
        accepting_deliveries: false,
        role_granted: true,
        version: 1,
      },
    };
  }

  async #authorizeReplay(context: TransactionContext, guard: JsonObject, actor: SessionActor): Promise<true> {
    const guarded = guard.user_id;
    if (!isCanonicalUuid(guarded) || guarded !== actor.userId) {
      throw new TechnicalError('internal', 'Invalid replay guard');
    }
    await this.sessionAuth.lockAuthorizedActor(context, actor);
    return true;
  }
}
