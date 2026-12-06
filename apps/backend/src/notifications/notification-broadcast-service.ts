import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { SessionLookup } from '../admin/admin-auth/admin-session-repository';
import { setBusinessLockTimeout } from '../admin/admin-provisioning/admin-provisioning-locks';
import { AdminSystemActor } from '../admin/admin-provisioning/admin-system-actor';
import { AuditWriter } from '../platform/audit/audit-writer';
import { AppError } from '../platform/common/app-errors';
import { APP_CONFIG, AppConfig } from '../platform/config/app-config';
import { parseIdempotencyKey } from '../platform/idempotency/idempotency-key';
import { freshClockMs } from '../platform/idempotency/idempotency-repository';
import { assertParameterAccess } from '../admin/system-settings/system-parameter-access';
import { TransactionContext } from '../platform/transaction/transaction-context';
import { TransactionManager } from '../platform/transaction/transaction-manager';
import { NotificationBroadcastRepository } from './notification-broadcast-repository';
import { BroadcastBody } from './notification-broadcast-validation';
import { CATEGORY_OF_KIND, PUSH_TTL_MS } from './notification-constants';
import { NotificationPushQueue } from './notification-push-queue';
import { NotificationRepository } from './notification-repository';

const BATCH_SIZE = 100;
const CATEGORY = CATEGORY_OF_KIND.ANNOUNCEMENT;

@Injectable()
export class NotificationBroadcastService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly actor: AdminSystemActor,
    private readonly broadcasts: NotificationBroadcastRepository,
    private readonly notifications: NotificationRepository,
    private readonly push: NotificationPushQueue,
    private readonly audit: AuditWriter,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async preview(token: string | undefined, csrf: unknown, input: BroadcastBody) {
    const known = await this.actor.precheck(token, { required: true, header: csrf });
    return this.transactions.withTransaction(async (context) => {
      await this.#authorize(context, known);
      return { recipient_count: await this.broadcasts.count(context, input.audience) };
    });
  }

  async send(token: string | undefined, csrf: unknown, input: BroadcastBody, header: string | readonly string[] | undefined, requestId: string) {
    const known = await this.actor.precheck(token, { required: true, header: csrf });
    const key = parseIdempotencyKey(header);
    const hash = createHash('sha256').update(JSON.stringify([input.audience, input.title, input.body])).digest('hex');
    await this.transactions.withTransaction(async (context) => {
      await this.#authorize(context, known);
      await this.broadcasts.begin(context, known.userId, key, hash, input);
    });

    // Lock one checkpoint per transaction. The inbox, push queue and cursor commit together so a retry
    // can resume after a connection loss or rollback, even after the general idempotency replay TTL.
    for (;;) {
      const batch = await this.transactions.withTransaction(async (context) => {
        const locked = await this.#authorize(context, known);
        const progress = await this.broadcasts.lock(context, known.userId, key);
        if (progress.request_hash !== hash) {
          throw new AppError('IDEMPOTENCY_KEY_REUSED');
        }
        const result = { broadcast_id: progress.broadcast_id, recipient_count: progress.recipient_count };
        if (progress.completed) {
          return result;
        }

        const recipients = await this.broadcasts.recipients(context, input.audience, progress, BATCH_SIZE);
        const dedupeKey = `announcement:${progress.broadcast_id}`;
        if (recipients.length > 0) {
          const config = await this.notifications.readConfig(context);
          for (const recipient of recipients) {
            const card = await this.notifications.insertNotification(context, {
              notificationId: randomUUID(), recipientUserId: recipient.user_id, app: recipient.app,
              kind: 'ANNOUNCEMENT', category: CATEGORY, title: input.title, body: input.body,
              targetType: 'NONE', targetId: null, targetVersion: 0, sourceEventId: null,
              dedupeKey, validForMs: null, purgeDays: config.purgeDays,
            });
            if (card.created) {
              await this.push.queue(context, {
                config, notificationId: card.notificationId, userId: recipient.user_id, app: recipient.app,
                category: CATEGORY, pushKey: dedupeKey, ttlMs: PUSH_TTL_MS.account,
              });
              result.recipient_count++;
            }
          }
        }

        const completed = recipients.length < BATCH_SIZE;
        await this.broadcasts.advance(context, progress.broadcast_id, recipients.at(-1)?.user_id ?? progress.last_user_id, result.recipient_count, completed);
        if (!completed) {
          return undefined;
        }
        await this.audit.append(context, {
          requestId, actorType: locked.checked.membership.adminRole, actorId: known.userId,
          action: 'admin.notification.broadcast.v1', resourceType: 'notification_broadcast', resourceId: progress.broadcast_id,
          resourceVersion: 1, outcome: 'SUCCESS',
          metadata: { audience: input.audience, recipient_count: result.recipient_count, title: input.title },
        });
        return result;
      });
      if (batch !== undefined) {
        return batch;
      }
    }
  }

  async #authorize(context: TransactionContext, known: SessionLookup) {
    await setBusinessLockTimeout(context, this.config.idempotency.businessLockTimeoutMs);
    const locked = await this.actor.lock(context, known, { user: 'read', factor: 'read' });
    assertParameterAccess(this.actor, locked, await freshClockMs(context), 'write');
    return locked;
  }
}
