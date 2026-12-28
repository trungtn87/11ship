import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { CUSTOMER_ROLE } from '../accounts/auth/auth-constants';
import { AuthPrincipal } from '../accounts/auth/auth-principal';
import { UserRepository } from '../accounts/auth/user-repository';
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

type Audience = 'CUSTOMER' | 'SHOP';

interface Access {
  readonly kind: 'OK' | 'ENDED' | 'NO_ACCESS';
  readonly state: string | null;
  readonly target?: { type: string; id: string | null };
  readonly audience?: Audience;
}

const DENIED: Access = { kind: 'NO_ACCESS', state: null };

const granted = (audience: Audience, ended: boolean, state: string | null, target?: Access['target']): Access => ({ kind: ended ? 'ENDED' : 'OK', state, audience, ...(target === undefined ? {} : { target }) });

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
    private readonly users: UserRepository,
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

  async open(principal: AuthPrincipal, notificationId: string, audienceRequested = false): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const actor = await this.authority.lock(context, principal, 'share');
      const n = await this.repo.findNotification(context, notificationId, actor.userId, actor.app);
      if (n === undefined) {
        throw new AppError('NOTIFICATION_NOT_FOUND');
      }
      await this.repo.markRead(context, actor.userId, actor.app, [n.notificationId]);
      const byRelation = audienceRequested && actor.app === 'FOOD';
      const outcome: Access = (byRelation ? await this.#accessWithRole(context, actor, n) : undefined) ?? (await this.#access(context, actor, n));
      const nowMs = await freshClockMs(context);
      const market = n.kind === 'ANNOUNCEMENT' && n.targetType === 'NONE' ? /^market:(buy|sell):([a-f0-9-]{36}):\d+(?::[a-z]+)?$/.exec(n.dedupeKey) : null;
      const target = outcome.kind === 'NO_ACCESS' ? null : outcome.target ?? { type: n.targetType, id: n.targetId, ...(n.targetType === 'DELIVERY_LIST' ? { list: listOf(n.kind) } : {}) };
      return {
        notification_id: n.notificationId,
        outcome: outcome.kind,
        target: market && target ? { ...target, market_side: market[1]!, market_order_id: market[2]! } : target,
        delivery_state: outcome.kind === 'NO_ACCESS' || n.targetType === 'COMPLAINT' ? null : outcome.state,
        object_state: outcome.kind === 'NO_ACCESS' || n.targetType !== 'COMPLAINT' ? null : outcome.state,
        expired: n.validUntilMs !== null && nowMs >= n.validUntilMs,
        server_now: new Date(nowMs).toISOString(),
        ...(byRelation ? { audience: outcome.audience ?? null } : {}),
      };
    });
  }

  async #accessWithRole(context: TransactionContext, actor: ClientActor, n: NotificationRow): Promise<Access | undefined> {
    const roles = {
      CUSTOMER: await this.users.hasRole(context, actor.userId, CUSTOMER_ROLE),
      SHOP: await this.users.hasRole(context, actor.userId, 'SHOP'),
    };
    const access = await this.#accessByRelation(context, actor, n, roles);
    return access?.audience !== undefined && !roles[access.audience] ? DENIED : access;
  }

  async #accessByRelation(context: TransactionContext, actor: ClientActor, n: NotificationRow, roles: Readonly<Record<Audience, boolean>>): Promise<Access | undefined> {
    const id = n.targetId;
    if (id === null) {
      return undefined;
    }
    switch (n.targetType) {
      case 'ORDER': {
        const asCustomer = await this.recipients.orderAccessFor(context, id, actor.userId, 'CUSTOMER');
        const asShop = await this.recipients.orderAccessFor(context, id, actor.userId, 'SHOP');
        const mayBuy = asCustomer.access && roles.CUSTOMER;
        if (asShop.access && roles.SHOP && (!mayBuy || actor.storedActiveRole === 'SHOP')) {
          return granted('SHOP', asShop.ended, asShop.status);
        }
        return mayBuy ? granted('CUSTOMER', asCustomer.ended, asCustomer.status) : DENIED;
      }
      case 'DELIVERY': {
        const facts = await this.recipients.deliveryAccessFor(context, id, actor.userId, 'FOOD');
        if (facts.source === 'CUSTOMER') {
          return facts.access ? granted('CUSTOMER', facts.ended, facts.state) : DENIED;
        }
        const linked = await this.recipients.orderOfDeliveryForShop(context, id, actor.userId);
        if (linked.kind === 'order') {
          return linked.access ? granted('SHOP', linked.ended, linked.status, { type: 'ORDER', id: linked.orderId }) : DENIED;
        }
        return facts.access ? granted('SHOP', facts.ended, facts.state) : DENIED;
      }
      case 'COMPLAINT': {
        const facts = await this.recipients.complaintAccessFor(context, id, actor.userId);
        return facts.exists && facts.access ? granted(facts.asShop ? 'SHOP' : 'CUSTOMER', facts.ended, facts.status) : DENIED;
      }
      case 'FINANCE_REQUEST': {
        const room = await this.recipients.financeFacts(context, id);
        if (!room || room.owner_user_id !== actor.userId || room.kind === 'TOPUP') {
          return DENIED;
        }
        return granted('SHOP', room.state !== 'PENDING', room.state);
      }
      default:
        return undefined;
    }
  }

  async #access(context: TransactionContext, actor: ClientActor, n: NotificationRow): Promise<Access> {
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
        const owner = n.targetId === null ? undefined : n.kind === 'SHOP_DEBT_REMINDER' ? await this.recipients.shopWalletOwner(context, n.targetId) : ((await this.recipients.topupOwner(context, n.targetId)) ?? (await this.recipients.withdrawalOwner(context, n.targetId)));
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
