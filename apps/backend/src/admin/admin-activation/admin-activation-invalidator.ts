import { Injectable } from '@nestjs/common';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { ACTIVATION_AUDIT_ACTIONS, RESOURCE_ATTEMPT, RESOURCE_CHALLENGE } from './admin-activation-constants';
import { AdminActivationRepository } from './admin-activation-repository';

@Injectable()
export class AdminActivationInvalidator {
  constructor(
    private readonly repo: AdminActivationRepository,
    private readonly audit: AuditWriter,
  ) {}

  async invalidateActivationFor(
    context: TransactionContext,
    invitationId: string,
    meta: { readonly requestId: string; readonly actorId: string },
  ): Promise<void> {
    const attempt = await this.repo.lockLiveAttempt(context, invitationId);
    if (attempt === undefined) {
      return;
    }
    const challenge = await this.repo.lockLiveChallenge(context, attempt.attemptId);
    const nowMs = await freshClockMs(context);
    if (challenge !== undefined) {
      await this.repo.invalidateChallenge(context, { challengeId: challenge.challengeId, atMs: nowMs });
      await this.audit.append(context, {
        requestId: meta.requestId,
        actorType: 'SYSTEM',
        actorId: meta.actorId,
        action: ACTIVATION_AUDIT_ACTIONS.attemptInvalidated,
        resourceType: RESOURCE_CHALLENGE,
        resourceId: challenge.challengeId,
        outcome: 'SUCCESS',
        metadata: { attempt_id: attempt.attemptId, to_state: 'INVALIDATED', reason: 'INVITATION_CLOSED' },
      });
    }
    await this.repo.invalidateAttempt(context, { attemptId: attempt.attemptId, reason: 'INVITATION_CLOSED', atMs: nowMs });
    await this.audit.append(context, {
      requestId: meta.requestId,
      actorType: 'SYSTEM',
      actorId: meta.actorId,
      action: ACTIVATION_AUDIT_ACTIONS.attemptInvalidated,
      resourceType: RESOURCE_ATTEMPT,
      resourceId: attempt.attemptId,
      outcome: 'SUCCESS',
      metadata: { invitation_id: invitationId, from_state: attempt.status, to_state: 'INVALIDATED', reason: 'INVITATION_CLOSED' },
    });
  }
}
