import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { AuthPrincipal } from '../accounts/auth/auth-principal';
import { ClientActor, ClientSessionAuthority } from '../accounts/client-auth/client-session-authority';
import { AppError } from '../platform/common/app-errors';
import { JsonObject } from '../platform/idempotency/idempotency-executor';
import { freshClockMs } from '../platform/idempotency/idempotency-repository';
import { TransactionContext } from '../platform/transaction/transaction-context';
import { TransactionManager } from '../platform/transaction/transaction-manager';
import { NotificationApp } from './notification-constants';
import { NotificationRecipients } from './notification-recipients';
import { NotificationRepository, NotificationRow, SettingsRow } from './notification-repository';
import { NotificationSignal } from './notification-signal';
import { InboxQuery, TokenBody } from './notification-validation';
import { PUSH_PROVIDER, PushProvider } from './push-provider';

const POLL_STEP_MS = 5_000;
const CHANGES_LIMIT = 100;

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

const listOf = (kind: string): 'OFFERS' | 'ACTIVE' => (kind === 'NEW_OFFERS' ? 'OFFERS' : 'ACTIVE');

function view(n: NotificationRow, nowMs: number): JsonObject {
  return {
    notification_id: n.notificationId,
    seq: n.seq,
    kind: n.kind,
    category: n.category,
    title: n.title,
    body: n.body,
    target: { type: n.targetType, id: n.targetId, ...(n.targetType === 'DELIVERY_LIST' ? { list: listOf(n.kind) } : {}) },
    created_at: iso(n.createdAtMs),
    updated_at: iso(n.updatedAtMs),
    read: n.readAtMs !== null,
    expired: n.validUntilMs !== null && nowMs >= n.validUntilMs,
  };
}

@Injectable()
export class NotificationInboxService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly authority: ClientSessionAuthority,
    private readonly repo: NotificationRepository,
    private readonly recipients: NotificationRecipients,
    private readonly signal: NotificationSignal,
    @Inject(PUSH_PROVIDER) private readonly provider: PushProvider,
  ) {}

  async list(principal: AuthPrincipal, query: InboxQuery): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const actor = await this.authority.lock(context, principal, 'share');
      const nowMs = await freshClockMs(context);
      const rows = await this.repo.list(context, actor.userId, actor.app, query.filter, query.beforeSeq, query.limit + 1);
      const page = rows.slice(0, query.limit);
      return {
        items: page.map((n) => view(n, nowMs)),
        next_before: rows.length > query.limit ? (page[page.length - 1]?.seq ?? null) : null,
        unread_count: await this.repo.unreadCount(context, actor.userId, actor.app),
        latest_seq: await this.repo.latestSeq(context, actor.userId, actor.app),
        server_now: new Date(nowMs).toISOString(),
      };
    });
  }

  async changes(principal: AuthPrincipal, afterSeq: number, waitSeconds: number, abort: AbortSignal): Promise<JsonObject> {
    const deadline = Date.now() + waitSeconds * 1000;
    for (;;) {
      const result = await this.transactions.withTransaction(async (context) => {
        const actor = await this.authority.lock(context, principal, 'share');
        const nowMs = await freshClockMs(context);
        const rows = await this.repo.changesAfter(context, actor.userId, actor.app, afterSeq, CHANGES_LIMIT);
        return {
          rows,
          body: {
            items: rows.map((n) => view(n, nowMs)),
            unread_count: await this.repo.unreadCount(context, actor.userId, actor.app),
            latest_seq: rows.length === 0 ? await this.repo.latestSeq(context, actor.userId, actor.app) : (rows[rows.length - 1] as NotificationRow).seq,
            server_now: new Date(nowMs).toISOString(),
          } satisfies JsonObject,
        };
      });
      const remaining = deadline - Date.now();
      if (result.rows.length > 0 || remaining <= 0 || abort.aborted) {
        return result.body;
      }
      await this.signal.wait(Math.min(POLL_STEP_MS, remaining), abort);
    }
  }

  async unread(principal: AuthPrincipal): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const actor = await this.authority.lock(context, principal, 'share');
      return { unread_count: await this.repo.unreadCount(context, actor.userId, actor.app) };
    });
  }

  async markRead(principal: AuthPrincipal, ids: readonly string[] | 'ALL'): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const actor = await this.authority.lock(context, principal, 'share');
      const changed = ids === 'ALL' ? await this.repo.markAllRead(context, actor.userId, actor.app) : await this.repo.markRead(context, actor.userId, actor.app, ids);
      return { changed, unread_count: await this.repo.unreadCount(context, actor.userId, actor.app) };
    });
  }

  async open(principal: AuthPrincipal, notificationId: string): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const actor = await this.authority.lock(context, principal, 'share');
      const n = await this.repo.findNotification(context, notificationId, actor.userId, actor.app);
      if (n === undefined) {
        throw new AppError('NOTIFICATION_NOT_FOUND');
      }
      await this.repo.markRead(context, actor.userId, actor.app, [n.notificationId]);
      const outcome = await this.#access(context, actor, n);
      const nowMs = await freshClockMs(context);
      const target = outcome.kind === 'NO_ACCESS' ? null : outcome.target ?? { type: n.targetType, id: n.targetId, ...(n.targetType === 'DELIVERY_LIST' ? { list: listOf(n.kind) } : {}) };
      return {
        notification_id: n.notificationId,
        outcome: outcome.kind,
        target,
        delivery_state: outcome.kind === 'NO_ACCESS' || n.targetType === 'COMPLAINT' ? null : outcome.state,
        object_state: outcome.kind === 'NO_ACCESS' || n.targetType !== 'COMPLAINT' ? null : outcome.state,
        expired: n.validUntilMs !== null && nowMs >= n.validUntilMs,
        server_now: new Date(nowMs).toISOString(),
      };
    });
  }

  async #access(context: TransactionContext, actor: ClientActor, n: NotificationRow): Promise<{ kind: 'OK' | 'ENDED' | 'NO_ACCESS'; state: string | null; target?: { type: string; id: string | null } }> {
    if (n.kind === 'ANNOUNCEMENT' && n.targetType === 'NONE') {
      return { kind: 'OK', state: null };
    }
    if (n.targetType === 'COMPLAINT') {
      const facts = n.targetId === null ? undefined : await this.recipients.complaintAccessFor(context, n.targetId, actor.userId);
      return facts === undefined || !facts.exists || !facts.access ? { kind: 'NO_ACCESS', state: null } : { kind: facts.ended ? 'ENDED' : 'OK', state: facts.status };
    }
    const wantedRole = actor.app === 'SHIP' ? 'DRIVER' : 'SHOP';
    const roleOk =
      n.targetType === 'PROFILE' ||
      actor.storedActiveRole === wantedRole ||
      (n.targetType === 'ORDER' && actor.app === 'FOOD' && actor.storedActiveRole === 'CUSTOMER') ||
      (n.targetType === 'DELIVERY' && actor.app === 'FOOD' && actor.storedActiveRole === 'CUSTOMER');
    if (!roleOk) {
      return { kind: 'NO_ACCESS', state: null };
    }
    switch (n.targetType) {
      case 'DELIVERY': {
        if (actor.app === 'FOOD' && actor.storedActiveRole === 'CUSTOMER') {
          const customerFacts = n.targetId === null ? undefined : await this.recipients.deliveryAccessFor(context, n.targetId, actor.userId, actor.app);
          if (customerFacts === undefined || !customerFacts.exists || !customerFacts.access || customerFacts.source !== 'CUSTOMER') {
            return { kind: 'NO_ACCESS', state: null };
          }
          return { kind: customerFacts.ended ? 'ENDED' : 'OK', state: customerFacts.state };
        }
        if (actor.app === 'FOOD' && n.targetId !== null) {
          const linked = await this.recipients.orderOfDeliveryForShop(context, n.targetId, actor.userId);
          if (linked.kind === 'order') {
            return linked.access ? { kind: linked.ended ? 'ENDED' : 'OK', state: linked.status, target: { type: 'ORDER', id: linked.orderId } } : { kind: 'NO_ACCESS', state: null };
          }
        }
        const facts = n.targetId === null ? undefined : await this.recipients.deliveryAccessFor(context, n.targetId, actor.userId, actor.app);
        if (facts === undefined || !facts.exists || !facts.access) {
          return { kind: 'NO_ACCESS', state: null };
        }
        if (actor.app === 'FOOD' && facts.source === 'CUSTOMER') {
          return { kind: 'NO_ACCESS', state: null };
        }
        return { kind: facts.ended ? 'ENDED' : 'OK', state: facts.state };
      }
      case 'ORDER': {
        const facts = n.targetId === null ? undefined : await this.recipients.orderAccessFor(context, n.targetId, actor.userId, actor.storedActiveRole === 'CUSTOMER' ? 'CUSTOMER' : 'SHOP');
        if (facts === undefined || !facts.access) {
          return { kind: 'NO_ACCESS', state: null };
        }
        return { kind: facts.ended ? 'ENDED' : 'OK', state: facts.status };
      }
      case 'FINANCE_REQUEST': {
        const room=n.targetId===null?undefined:await this.recipients.financeFacts(context,n.targetId);
        if(!room||room.owner_user_id!==actor.userId||(room.kind==='TOPUP')!==(actor.app==='SHIP'))return {kind:'NO_ACCESS',state:null};
        return {kind:room.state==='PENDING'?'OK':'ENDED',state:room.state};
      }
      case 'WALLET_TXN': {
        const owner = n.targetId === null ? undefined : ((await this.recipients.topupOwner(context, n.targetId)) ?? (await this.recipients.withdrawalOwner(context, n.targetId)));
        return owner === actor.userId ? { kind: 'ENDED', state: null } : { kind: 'NO_ACCESS', state: null };
      }
      default:
        return { kind: 'OK', state: null };
    }
  }

  async settings(principal: AuthPrincipal): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const actor = await this.authority.lock(context, principal, 'share');
      return this.#settingsView(context, actor.userId, actor.app);
    });
  }

  async updateSettings(principal: AuthPrincipal, change: (current: SettingsRow) => SettingsRow): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const actor = await this.authority.lock(context, principal, 'update');
      const config = await this.repo.readConfig(context);
      const next = change(await this.repo.readSettings(context, actor.userId, actor.app, config.defaultSound));
      await this.repo.writeSettings(context, actor.userId, actor.app, actor.app === 'SHIP' ? next : { ...next, available: true });
      return this.#settingsView(context, actor.userId, actor.app);
    });
  }

  async #settingsView(context: TransactionContext, userId: string, app: NotificationApp): Promise<JsonObject> {
    const config = await this.repo.readConfig(context);
    const s = await this.repo.readSettings(context, userId, app, config.defaultSound);
    return {
      orders: s.orders,
      reminders: s.reminders,
      wallet_profile: s.walletProfile,
      ...(app === 'SHIP' ? { available: s.available } : {}),
      sound: s.sound,
      vibrate: s.vibrate,
      push_available: this.provider.configured && config.pushEnabled,
    };
  }

  async token(principal: AuthPrincipal, body: TokenBody): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const actor = await this.authority.lock(context, principal, 'update');
      if (body.kind === 'DENIED') {
        await this.repo.invalidateTokensOfSession(context, actor.sessionId, 'PERMISSION_DENIED');
        return { registered: false };
      }
      await this.repo.registerToken(context, {
        tokenId: randomUUID(),
        sessionId: actor.sessionId,
        userId: actor.userId,
        app: actor.app,
        provider: 'FCM',
        token: body.token,
        digest: createHash('sha256').update(body.token).digest('hex'),
      });
      return { registered: true };
    });
  }

  async unregister(principal: AuthPrincipal): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const actor = await this.authority.lock(context, principal, 'update');
      await this.repo.invalidateTokensOfSession(context, actor.sessionId, 'UNREGISTERED');
      return { registered: false };
    });
  }
}
