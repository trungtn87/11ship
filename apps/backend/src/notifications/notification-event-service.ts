import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { freshClockMs } from '../platform/idempotency/idempotency-repository';
import { OutboxPublishEvent } from '../platform/outbox/outbox-publisher';
import { feeOpenTo } from '../orders-delivery/delivery/delivery-shipper-service';
import { SHIPPER_SEARCH_RADIUS_M } from '../orders-delivery/shipping-policy/shipping-eligibility';
import { ShippingEligibilityService } from '../orders-delivery/shipping-policy/shipping-eligibility-service';
import { ShippingFeeAgreementService } from '../orders-delivery/shipping-policy/shipping-fee-agreement-service';
import { TransactionContext } from '../platform/transaction/transaction-context';
import { TransactionManager } from '../platform/transaction/transaction-manager';
import { appOfAudience, composeComplaintChange, ComplaintChangePayload } from './notification-complaint-composer';
import { composeReviewChange, ReviewChangePayload } from './notification-review-composer';
import { DraftBase, composeDeliveryChange, composeOrderChange, composeTopupCopy, TOPUP_HELD_COPY, DeliveryChangePayload, OrderChangePayload, NEW_OFFERS_COPY, PROFILE_COPY, WITHDRAWAL_COPY } from './notification-composer';
import {
  CATEGORY_OF_KIND,
  MAX_EVENT_AGE_MS,
  NotificationKind,
  OUTBOX_COMPLAINT_CHANGED_TYPE,
  OUTBOX_ORDER_CHAT_MESSAGE_TYPE,
  OUTBOX_DELIVERY_CHANGED_TYPE,
  OUTBOX_DRIVER_STATE_CHANGED_TYPE,
  OUTBOX_ORDER_CHANGED_TYPE,
  OUTBOX_ORDER_PREFIX,
  OUTBOX_REVIEW_CHANGED_TYPE,
  OUTBOX_TOPUP_CHANGED_TYPE,
  OUTBOX_TOPUP_HELD_TYPE,
  OUTBOX_WITHDRAWAL_CHANGED_TYPE,
  OUTBOX_WITHDRAWAL_PREFIX,
  PICKUP_REMINDER_STALE_MS,
  PUSH_TTL_MS,
  SEARCH_REMINDER_STALE_MS,
} from './notification-constants';
import { NotificationConfig, NotificationRepository } from './notification-repository';
import { NotificationPushQueue } from './notification-push-queue';
import { NotificationRecipients } from './notification-recipients';
import { isCanonicalUuid } from '../platform/shared/identifiers';
import { MAX_WALLET_VND } from '../finance/wallet/wallet-types';
import { AuditWriter } from '../platform/audit/audit-writer';
import { OpsRepository } from '../admin/ops/ops-repository';
import { isHighPriorityKind, isTimeBound, STALE_AUDIT_ACTION, STALE_METRIC } from './notification-stale';

/** At most this many Shippers are asked about per search round (nearest first). */
const CANDIDATE_LIMIT = 100;

function parseDeliveryPayload(payload: Readonly<Record<string, unknown>>): DeliveryChangePayload | undefined {
  const { delivery_id: deliveryId, code, shop_id: shopId, change, state, version, assignment_id: assignmentId, driver_id: driverId, order_id: orderId, fee_payer: feePayer, source } = payload;
  const isCourierCreation = source === 'CUSTOMER' && change === 'created';
  const isCourierTimeout = source === 'CUSTOMER' && change === 'cancelled_by_system';
  const isAssignedCourierCancellation = (source === 'CUSTOMER' || source === 'DIRECT') && orderId === null
    && change === 'cancelled_by_customer' && isCanonicalUuid(assignmentId) && isCanonicalUuid(driverId);
  const noShopAllowed = shopId === null && (isCourierCreation || isCourierTimeout || isAssignedCourierCancellation);
  if (!isCanonicalUuid(deliveryId) || typeof code !== 'string' || !(isCanonicalUuid(shopId) || noShopAllowed) || typeof change !== 'string' || typeof state !== 'string' || typeof version !== 'number') {
    return undefined;
  }
  return { deliveryId, code, shopId: isCanonicalUuid(shopId) ? shopId : null, change, state, version, assignmentId: isCanonicalUuid(assignmentId) ? assignmentId : null, driverId: isCanonicalUuid(driverId) ? driverId : null, orderId: isCanonicalUuid(orderId) ? orderId : null, feePayer: feePayer === 'CUSTOMER' || feePayer === 'SHOP' ? feePayer : null, source: source === 'ORDER' || source === 'DIRECT' || source === 'CUSTOMER' ? source : null };
}

function parseOrderPayload(payload: Readonly<Record<string, unknown>>): OrderChangePayload | undefined {
  const { order_id: orderId, code, shop_id: shopId, customer_user_id: customerUserId, change, status, version } = payload;
  if (!isCanonicalUuid(orderId) || typeof code !== 'string' || !isCanonicalUuid(shopId) || !isCanonicalUuid(customerUserId) || typeof change !== 'string' || typeof status !== 'string' || typeof version !== 'number') {
    return undefined;
  }
  return { orderId, code, shopId, customerUserId, change, status, version, priceChanged: payload.price_changed === true };
}

function parseReviewPayload(payload: Readonly<Record<string, unknown>>): ReviewChangePayload | undefined {
  const { review_id: reviewId, action, kind, shop_id: shopId, driver_id: driverId, stars } = payload;
  if (!isCanonicalUuid(reviewId) || typeof action !== 'string' || typeof kind !== 'string' || typeof stars !== 'number') {
    return undefined;
  }
  return { reviewId, action, kind, shopId: isCanonicalUuid(shopId) ? shopId : null, driverId: isCanonicalUuid(driverId) ? driverId : null, stars };
}

function parseComplaintPayload(payload: Readonly<Record<string, unknown>>): ComplaintChangePayload | undefined {
  const { complaint_id: complaintId, code, change, status, version, shop_id: shopId, driver_id: driverId, submitter_user_id: submitter, submitter_role: role, awaiting_from: awaiting } = payload;
  if (!isCanonicalUuid(complaintId) || typeof code !== 'string' || typeof change !== 'string' || typeof status !== 'string' || typeof version !== 'number' || !isCanonicalUuid(shopId) || !isCanonicalUuid(submitter)) {
    return undefined;
  }
  if (role !== 'CUSTOMER' && role !== 'SHOP' && role !== 'SHIPPER') {
    return undefined;
  }
  return {
    complaintId,
    code,
    change,
    status,
    version,
    shopId,
    driverId: isCanonicalUuid(driverId) ? driverId : null,
    submitterUserId: submitter,
    submitterRole: role,
    awaitingFrom: awaiting === 'SUBMITTER' || awaiting === 'SHOP' || awaiting === 'SHIPPER' ? awaiting : null,
  };
}

/**
 * M08's consumer of the outbox (M08.02). The outbox is at-least-once, so the event id is recorded in the SAME transaction as the rows an event produces:
 * a redelivery finds the record and does nothing, and a crash in between leaves neither. One business fact = one inbox row per recipient (unique on the
 * dedupe key); the push is a child of that row. Events of modules that do not exist yet (Orders, withdrawals) are recorded as "not integrated", never
 * invented. Who is told is decided from the identifiers on the event and re-read from the owners' tables: never from a typed phone number.
 */
@Injectable()
export class NotificationEventService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly repo: NotificationRepository,
    private readonly recipients: NotificationRecipients,
    private readonly eligibility: ShippingEligibilityService,
    private readonly agreements: ShippingFeeAgreementService,
    private readonly pushes: NotificationPushQueue,
    private readonly ops: OpsRepository,
    private readonly audit: AuditWriter,
  ) {}

  /** Resolves when the event is fully handled or recognized as not ours; rejects (so the outbox retries) when it could not be persisted. */
  async consume(event: OutboxPublishEvent): Promise<void> {
    switch (event.eventType) {
      case 'business.finance.updated.v1':
        return this.#finance(event);
      case OUTBOX_DELIVERY_CHANGED_TYPE:
        return this.#delivery(event);
      case OUTBOX_ORDER_CHANGED_TYPE:
        return this.#order(event);
      case OUTBOX_TOPUP_CHANGED_TYPE:
        return this.#topup(event);
      case OUTBOX_TOPUP_HELD_TYPE:
        return this.#topupHeld(event);
      case OUTBOX_WITHDRAWAL_CHANGED_TYPE:
        return this.#withdrawal(event);
      case OUTBOX_DRIVER_STATE_CHANGED_TYPE:
        return this.#profile(event);
      case OUTBOX_COMPLAINT_CHANGED_TYPE:
        return this.#complaint(event);
      case OUTBOX_REVIEW_CHANGED_TYPE:
        return this.#review(event);
      case OUTBOX_ORDER_CHAT_MESSAGE_TYPE:
        return this.#chatMessage(event);
      default:
        if (event.eventType.startsWith(OUTBOX_ORDER_PREFIX) || event.eventType.startsWith(OUTBOX_WITHDRAWAL_PREFIX)) {
          // Any other order.* type and M04-C (withdrawal) have no consumer yet: the event is acknowledged as "not integrated" and nothing is made up.
          await this.transactions.withTransaction((context) => this.repo.claimEvent(context, event.eventId, event.eventType.slice(0, 80), 'NOT_INTEGRATED'));
        }
    }
  }

  /** How long ago the event was written (its own time, taken from the database clock when it was stored). */
  #ageOf(event: OutboxPublishEvent): number {
    const at = Date.parse(event.occurredAt);
    return Number.isFinite(at) ? Math.max(0, Date.now() - at) : 0;
  }

  /** The push deadline of a collapsed card runs from the fact only for a LATE event (> 24 h); a younger event keeps its existing behaviour. */
  #lateAge(event: OutboxPublishEvent): { ageMs?: number } {
    const age = this.#ageOf(event);
    return age > MAX_EVENT_AGE_MS ? { ageMs: age } : {};
  }

  /**
   * M08-R-09 (P6-9). Decides whether ONE draft of an old event (> 24 h) is told to its recipient. A young event is always admitted and nothing is recorded.
   * A TIME_BOUND draft is dropped. Any other draft is delivered late: the inbox keeps the time of the event and the push obeys its TTL. Either way the
   * audit row and the metric point are written in the same transaction as the event's rows, so a redelivery (claimEvent) repeats none of them.
   * Whether the recipient already holds a notice of the same family is recorded as evidence only (`newer_notice_exists`); it never drops anything.
   */
  async #admit(
    context: TransactionContext,
    event: OutboxPublishEvent,
    d: { kind: NotificationKind; validForMs: number | null; recipientUserId: string | null; app: 'FOOD' | 'SHIP'; targetType: string; targetId: string | null },
  ): Promise<boolean> {
    const ageMs = this.#ageOf(event);
    if (ageMs <= MAX_EVENT_AGE_MS) {
      return true;
    }
    const timeBound = isTimeBound(d.kind, d.validForMs);
    const newerNoticeExists = d.recipientUserId !== null && d.targetId !== null && (await this.repo.hasNoticeOfFamily(context, d.recipientUserId, d.app, d.kind, d.targetType, d.targetId));
    const high = !timeBound && isHighPriorityKind(d.kind);
    await this.repo.settleEventOutcome(context, event.eventId, timeBound ? 'STALE_EVENT' : 'DELIVERED_LATE');
    await this.audit.append(context, {
      requestId: randomUUID(),
      actorType: 'SYSTEM',
      action: STALE_AUDIT_ACTION,
      resourceType: 'notification_event',
      resourceId: event.eventId,
      outcome: 'SUCCESS',
      metadata: {
        event_type: event.eventType,
        age_ms: ageMs,
        draft_kind: d.kind,
        draft_class: timeBound ? 'TIME_BOUND' : 'DURABLE',
        result: timeBound ? 'DROPPED' : 'DELIVERED_LATE',
        newer_notice_exists: newerNoticeExists,
        high_priority: high,
      },
    });
    await this.ops.insertMetric(context, timeBound ? STALE_METRIC.dropped : high ? STALE_METRIC.deliveredLateHigh : STALE_METRIC.deliveredLate, 1);
    return !timeBound;
  }

  // ---- delivery --------------------------------------------------------------------------------------------------------------

  async #delivery(event: OutboxPublishEvent): Promise<void> {
    const p = parseDeliveryPayload(event.payload);
    if (p === undefined) {
      await this.transactions.withTransaction((context) => this.repo.claimEvent(context, event.eventId, event.eventType, 'INVALID_PAYLOAD'));
      return;
    }
    const drafts = composeDeliveryChange(p);
    if (drafts.length === 0) {
      await this.transactions.withTransaction((context) => this.repo.claimEvent(context, event.eventId, event.eventType, 'NO_NOTIFICATION'));
      return;
    }
    // M06 asks its own questions in its own transactions: the audience of a new round is decided BEFORE ours opens.
    const wantsOffer = drafts.some((d) => d.type === 'OFFER_ROUND');
    const audience = wantsOffer ? await this.#eligibleUsers(p.deliveryId, p.change === 'released_by_shipper' || p.change === 'released_by_admin' ? p.driverId : null) : [];

    await this.transactions.withTransaction(async (context) => {
      const config = await this.repo.readConfig(context);
      if (!(await this.repo.claimEvent(context, event.eventId, event.eventType, 'OK'))) {
        return;
      }
      for (const draft of drafts) {
        if (draft.type === 'NOTIFY') {
          const userId = await this.#resolve(context, draft.draft, p);
          if (userId !== undefined) {
            await this.#notify(context, config, draft.draft, userId, event);
          }
        } else if (draft.type === 'OFFER_ROUND') {
          if (!(await this.#admit(context, event, { kind: 'NEW_OFFERS', validForMs: null, recipientUserId: null, app: 'SHIP', targetType: 'DELIVERY_LIST', targetId: null }))) {
            continue;
          }
          await this.#offerRound(context, config, draft.deliveryId, draft.roundVersion, audience, event.eventId);
        } else {
          const userId = draft.reminder === 'PICKUP' ? (p.driverId === null ? undefined : await this.recipients.driverUser(context, p.driverId)) : p.shopId === null ? undefined : await this.recipients.shopOwner(context, p.shopId);
          const reminderKind: NotificationKind = draft.reminder === 'PICKUP' ? 'PICKUP_REMINDER' : 'SEARCH_REMINDER';
          if (userId !== undefined && (await this.#admit(context, event, { kind: reminderKind, validForMs: null, recipientUserId: userId, app: draft.reminder === 'PICKUP' ? 'SHIP' : 'FOOD', targetType: 'DELIVERY', targetId: draft.deliveryId }))) {
            await this.repo.insertReminder(context, {
              reminderId: randomUUID(),
              eventId: event.eventId,
              kind: draft.reminder,
              recipientUserId: userId,
              app: draft.reminder === 'PICKUP' ? 'SHIP' : 'FOOD',
              deliveryId: draft.deliveryId,
              assignmentId: draft.assignmentId,
              validForMs: draft.reminder === 'PICKUP' ? PICKUP_REMINDER_STALE_MS : SEARCH_REMINDER_STALE_MS,
              ageMs: this.#ageOf(event),
            });
          }
        }
      }
    });
  }

  async #resolve(context: TransactionContext, d: DraftBase, p: DeliveryChangePayload): Promise<string | undefined> {
    if (d.audience === 'SHOP') {
      return p.shopId === null ? undefined : this.recipients.shopOwner(context, p.shopId);
    }
    if (d.audience === 'CUSTOMER') {
      if (p.orderId === null || p.orderId === undefined) {
        // A CUSTOMER courier call: its requester (the account that placed it), re-read from the delivery row.
        return p.source === 'CUSTOMER' ? this.recipients.deliveryRequester(context, p.deliveryId) : undefined;
      }
      return this.recipients.orderCustomer(context, p.orderId);
    }
    if (d.audience === 'DRIVER') {
      return p.driverId === null ? undefined : this.recipients.driverUser(context, p.driverId);
    }
    return this.recipients.agreementDriverUser(context, p.deliveryId);
  }

  /** Who M06 says may take the delivery right now, nearest first. Excludes the Shipper who just gave it back. */
  async #eligibleUsers(deliveryId: string, excludeDriverId: string | null): Promise<string[]> {
    const prep = await this.transactions.withTransaction(async (context) => {
      const facts = await this.recipients.deliveryOfferFacts(context, deliveryId);
      if (facts === undefined || facts.state !== 'waiting_driver' || facts.remainingMs <= 0) {
        return undefined;
      }
      const candidates = await this.recipients.candidateShippers(context, facts.pickupLat, facts.pickupLng, Math.round(SHIPPER_SEARCH_RADIUS_M * 1.1), CANDIDATE_LIMIT);
      const agreement = await this.agreements.readByDelivery(context, deliveryId);
      return { candidates, agreement, nowMs: await freshClockMs(context) };
    });
    if (prep === undefined) {
      return [];
    }
    const users: string[] = [];
    for (const candidate of prep.candidates) {
      if (candidate.driverId === excludeDriverId || (prep.agreement !== undefined && !feeOpenTo(prep.agreement, candidate.driverId))) {
        continue;
      }
      const [decision] = await this.eligibility.precheck({ driverId: candidate.driverId, deliveryIds: [deliveryId] }, prep.nowMs);
      if (decision?.eligible === true) {
        users.push(candidate.userId);
      }
    }
    return users;
  }

  /** One push per Shipper, delivery and round; ONE collapsed card per Shipper; the delivery's own deadline is read, never written. */
  async #offerRound(context: TransactionContext, config: NotificationConfig, deliveryId: string, roundVersion: number, users: readonly string[], eventId: string): Promise<void> {
    const facts = await this.recipients.deliveryOfferFacts(context, deliveryId);
    // The round is current only while the delivery still is the version this event opened: anything later (accepted, cancelled, expired) makes it stale.
    if (facts === undefined || facts.state !== 'waiting_driver' || facts.version !== roundVersion || facts.remainingMs <= 0) {
      return;
    }
    for (const userId of users) {
      if (!(await this.repo.recordOfferRound(context, deliveryId, roundVersion, userId))) {
        continue;
      }
      const card = await this.repo.upsertCollapsedCard(context, {
        notificationId: randomUUID(),
        recipientUserId: userId,
        app: 'SHIP',
        kind: NEW_OFFERS_COPY.kind,
        category: 'AVAILABLE',
        title: NEW_OFFERS_COPY.title,
        body: NEW_OFFERS_COPY.body,
        targetType: 'DELIVERY_LIST',
        targetId: null,
        targetVersion: 0,
        dedupeKey: 'offers',
        sourceEventId: eventId,
        validForMs: facts.remainingMs,
        purgeDays: config.purgeDays,
      });
      await this.pushes.queue(context, { config, notificationId: card.notificationId, userId, app: 'SHIP', category: 'AVAILABLE', pushKey: `offer:${deliveryId}:${String(roundVersion)}`, ttlMs: Math.min(PUSH_TTL_MS.offer, facts.remainingMs) });
    }
  }

  // ---- complaints (M11) ------------------------------------------------------------------------------------------------------

  /**
   * The Administration's steps on a complaint tell the people concerned. The recipients are accounts read back from the owners' tables (the submitter named on
   * the event, the shop's owner, the Shipper's account): never a typed phone. A line a person wrote themselves tells nobody. The deep link opens the complaint
   * and the server checks the right again at that moment.
   */
  async #complaint(event: OutboxPublishEvent): Promise<void> {
    const p = parseComplaintPayload(event.payload);
    const drafts = p === undefined ? [] : composeComplaintChange(p);
    await this.transactions.withTransaction(async (context) => {
      const config = await this.repo.readConfig(context);
      if (!(await this.repo.claimEvent(context, event.eventId, event.eventType, p === undefined ? 'INVALID_PAYLOAD' : drafts.length === 0 ? 'NO_NOTIFICATION' : 'OK'))) {
        return;
      }
      if (p === undefined) {
        return;
      }
      for (const d of drafts) {
        const userId = d.audience === 'SUBMITTER' ? p.submitterUserId : d.audience === 'SHOP' ? await this.recipients.shopOwner(context, p.shopId) : p.driverId === null ? undefined : await this.recipients.driverUser(context, p.driverId);
        if (userId === undefined) {
          continue;
        }
        await this.#notify(
          context,
          config,
          { audience: 'ACCOUNT', app: appOfAudience(d.audience, p.submitterRole), kind: 'COMPLAINT_UPDATED', title: d.title, body: d.body, targetType: 'COMPLAINT', targetId: p.complaintId, targetVersion: p.version, dedupeKey: d.dedupeKey, validForMs: null, pushTtlMs: d.pushTtlMs },
          userId,
          event,
        );
      }
    });
  }

  // ---- rating (M11) -----------------------------------------------------------------------------------------------------------

  /** A new rating: the shop's owner (a customer rated the shop) or the Shipper (rated by the customer or by the shop). Hide, restore and replies tell nobody. */
  async #review(event: OutboxPublishEvent): Promise<void> {
    const p = parseReviewPayload(event.payload);
    const drafts = p === undefined ? [] : composeReviewChange(p);
    await this.transactions.withTransaction(async (context) => {
      const config = await this.repo.readConfig(context);
      if (!(await this.repo.claimEvent(context, event.eventId, event.eventType, p === undefined ? 'INVALID_PAYLOAD' : drafts.length === 0 ? 'NO_NOTIFICATION' : 'OK'))) {
        return;
      }
      if (p === undefined) {
        return;
      }
      for (const d of drafts) {
        const userId = d.audience === 'SHOP' ? (p.shopId === null ? undefined : await this.recipients.shopOwner(context, p.shopId)) : p.driverId === null ? undefined : await this.recipients.driverUser(context, p.driverId);
        if (userId === undefined) {
          continue;
        }
        await this.#notify(context, config, { audience: 'ACCOUNT', app: d.app, kind: d.kind, title: d.title, body: d.body, targetType: 'NONE', targetId: null, targetVersion: 0, dedupeKey: d.dedupeKey, validForMs: null, pushTtlMs: d.pushTtlMs }, userId, event);
      }
    });
  }

  // ---- order chat (#191) -----------------------------------------------------------------------------------------------------

  /**
   * A message was written in an order chat room. Whoever may write in the room NOW (re-read from the owners' tables) and is not the sender gets ONE collapsed card
   * per room that opens the chat; the text of the message is never in the notification. Business milestones are not pushed here: M10/M07 already tell them.
   */
  async #chatMessage(event: OutboxPublishEvent): Promise<void> {
    const { room_type: roomType, room_id: roomId, sender_user_id: senderUserId } = event.payload;
    const valid = (roomType === 'ORDER' || roomType === 'DIRECT') && isCanonicalUuid(roomId) && isCanonicalUuid(senderUserId);
    await this.transactions.withTransaction(async (context) => {
      const config = await this.repo.readConfig(context);
      if (!(await this.repo.claimEvent(context, event.eventId, event.eventType, valid ? 'OK' : 'INVALID_PAYLOAD'))) {
        return;
      }
      if (!valid) {
        return;
      }
      for (const r of await this.recipients.chatRecipients(context, roomType, roomId, senderUserId)) {
        const category = CATEGORY_OF_KIND.ORDER_CHAT_MESSAGE;
        if (!(await this.#admit(context, event, { kind: 'ORDER_CHAT_MESSAGE', validForMs: null, recipientUserId: r.userId, app: r.app, targetType: r.targetType, targetId: null }))) {
          continue;
        }
        const card = await this.repo.upsertCollapsedCard(context, {
          notificationId: randomUUID(),
          recipientUserId: r.userId,
          app: r.app,
          kind: 'ORDER_CHAT_MESSAGE',
          category,
          title: 'Tin nhắn mới về đơn hàng',
          body: 'Mở Trao đổi đơn hàng để xem tin nhắn mới.',
          targetType: r.targetType,
          targetId: r.targetId,
          targetVersion: 0, // Chat messages have no order or delivery state version.
          dedupeKey: `chat:${roomType}:${roomId}`,
          sourceEventId: event.eventId,
          validForMs: null,
          purgeDays: config.purgeDays,
          ageMs: this.#ageOf(event),
        });
        await this.pushes.queue(context, { config, notificationId: card.notificationId, userId: r.userId, app: r.app, category, pushKey: `chat:${event.eventId}`, ttlMs: PUSH_TTL_MS.result, ...this.#lateAge(event) });
      }
    });
  }

  async #finance(event:OutboxPublishEvent):Promise<void> {
    const {request_id:id,sequence}=event.payload;
    const valid=isCanonicalUuid(id)&&typeof sequence==='string'&&/^[1-9][0-9]{0,17}$/.test(sequence);
    await this.transactions.withTransaction(async context=>{
      const config=await this.repo.readConfig(context);
      if(!await this.repo.claimEvent(context,event.eventId,event.eventType,valid?'OK':'INVALID_PAYLOAD')||!valid)return;
      const room=await this.recipients.financeNotice(context,id,sequence);
      if(!room)return;
      const app=room.kind==='TOPUP'?'SHIP':'FOOD';
      if (!(await this.#admit(context, event, { kind: 'FINANCE_UPDATED', validForMs: null, recipientUserId: room.owner_user_id, app, targetType: 'FINANCE_REQUEST', targetId: id })))return;
      const card=await this.repo.upsertCollapsedCard(context,{notificationId:randomUUID(),recipientUserId:room.owner_user_id,app,kind:'FINANCE_UPDATED',category:'WALLET_PROFILE',title:'Có cập nhật về thanh toán',body:'Mở Trao đổi thanh toán để xem cập nhật.',targetType:'FINANCE_REQUEST',targetId:id,targetVersion:Number(room.version),dedupeKey:'finance:'+id,sourceEventId:event.eventId,validForMs:null,purgeDays:config.purgeDays,ageMs:this.#ageOf(event)});
      await this.pushes.queue(context,{config,notificationId:card.notificationId,userId:room.owner_user_id,app,category:'WALLET_PROFILE',pushKey:'finance:'+event.eventId,ttlMs:PUSH_TTL_MS.result,...this.#lateAge(event)});
    });
  }

  // ---- food orders (M10) -----------------------------------------------------------------------------------------------------

  /** An Order step: the shop owner and/or the ordering account are told. Both are resolved from the identifiers on the event and re-read from the owners' tables. */
  async #order(event: OutboxPublishEvent): Promise<void> {
    const p = parseOrderPayload(event.payload);
    if (p === undefined) {
      await this.transactions.withTransaction((context) => this.repo.claimEvent(context, event.eventId, event.eventType, 'INVALID_PAYLOAD'));
      return;
    }
    const drafts = composeOrderChange(p);
    await this.transactions.withTransaction(async (context) => {
      const config = await this.repo.readConfig(context);
      if (!(await this.repo.claimEvent(context, event.eventId, event.eventType, drafts.length === 0 ? 'NO_NOTIFICATION' : 'OK'))) {
        return;
      }
      for (const draft of drafts) {
        if (draft.type !== 'NOTIFY') {
          continue;
        }
        const userId = draft.draft.audience === 'SHOP' ? await this.recipients.shopOwner(context, p.shopId) : await this.recipients.orderCustomer(context, p.orderId);
        if (userId !== undefined) {
          await this.#notify(context, config, draft.draft, userId, event);
        }
      }
    });
  }

  // ---- wallet and profile -----------------------------------------------------------------------------------------------------

  async #topup(event: OutboxPublishEvent): Promise<void> {
    const { request_id: requestId, state, version, actual_amount_vnd: rawAmount } = event.payload;
    await this.transactions.withTransaction(async (context) => {
      const config = await this.repo.readConfig(context);
      if (!(await this.repo.claimEvent(context, event.eventId, event.eventType, 'OK'))) {
        return;
      }
      if (!isCanonicalUuid(requestId) || typeof version !== 'number' || (state !== 'CONFIRMED' && state !== 'REJECTED')) {
        return;
      }
      const target = await this.recipients.topupFacts(context, requestId);
      if (target === undefined) {
        return;
      }
      const payloadAmount = typeof rawAmount === 'number' && Number.isSafeInteger(rawAmount) && rawAmount > 0 && BigInt(rawAmount) <= MAX_WALLET_VND ? BigInt(rawAmount) : null;
      // Prefer the authoritative credited amount stored in app.wallet_topups; fall back to the event payload only when absent (e.g. synthetic rows).
      const amount = state === 'CONFIRMED' ? (target.actualAmountVnd ?? payloadAmount) : null;
      const copy = composeTopupCopy(state, amount);
      await this.#notify(context, config, { audience: 'DRIVER', app: 'SHIP', kind: copy.kind, title: copy.title, body: copy.body, targetType: 'WALLET_TXN', targetId: requestId, targetVersion: version, dedupeKey: `topup:${requestId}:${state}:${String(version)}`, validForMs: null, pushTtlMs: PUSH_TTL_MS.account }, target.userId, event);
    });
  }

  /** A transfer for this request is held for the Administration: one inbox entry per held bank event (the dedupe key carries the inbox row). */
  async #topupHeld(event: OutboxPublishEvent): Promise<void> {
    const { request_id: requestId, inbox_id: inboxId } = event.payload;
    await this.transactions.withTransaction(async (context) => {
      const config = await this.repo.readConfig(context);
      if (!(await this.repo.claimEvent(context, event.eventId, event.eventType, 'OK'))) {
        return;
      }
      if (!isCanonicalUuid(requestId) || !isCanonicalUuid(inboxId)) {
        return;
      }
      const target = await this.recipients.topupFacts(context, requestId);
      if (target === undefined) {
        return;
      }
      const copy = TOPUP_HELD_COPY;
      await this.#notify(context, config, { audience: 'DRIVER', app: 'SHIP', kind: copy.kind, title: copy.title, body: copy.body, targetType: 'WALLET_TXN', targetId: requestId, targetVersion: 1, dedupeKey: `topup-held:${requestId}:${inboxId}`, validForMs: null, pushTtlMs: PUSH_TTL_MS.account }, target.userId, event);
    });
  }

  /** Issue #259: one inbox entry per (withdrawal, state, version); the owner comes from the withdrawal row, not from the payload. */
  async #withdrawal(event: OutboxPublishEvent): Promise<void> {
    const { withdrawal_id: withdrawalId, state, version } = event.payload;
    await this.transactions.withTransaction(async (context) => {
      const config = await this.repo.readConfig(context);
      if (!(await this.repo.claimEvent(context, event.eventId, event.eventType, 'OK'))) {
        return;
      }
      if (!isCanonicalUuid(withdrawalId) || typeof version !== 'number' || typeof state !== 'string' || !Object.hasOwn(WITHDRAWAL_COPY, state)) {
        return;
      }
      const userId = await this.recipients.withdrawalOwner(context, withdrawalId);
      if (userId === undefined) {
        return;
      }
      const copy = WITHDRAWAL_COPY[state as keyof typeof WITHDRAWAL_COPY];
      await this.#notify(context, config, { audience: 'DRIVER', app: 'SHIP', kind: copy.kind, title: copy.title, body: copy.body, targetType: 'WALLET_TXN', targetId: withdrawalId, targetVersion: version, dedupeKey: `withdrawal:${withdrawalId}:${state}:${String(version)}`, validForMs: null, pushTtlMs: PUSH_TTL_MS.account }, userId, event);
    });
  }

  async #profile(event: OutboxPublishEvent): Promise<void> {
    const { driver_id: driverId, change, version } = event.payload;
    const copy = typeof change === 'string' ? PROFILE_COPY[change] : undefined;
    await this.transactions.withTransaction(async (context) => {
      const config = await this.repo.readConfig(context);
      if (!(await this.repo.claimEvent(context, event.eventId, event.eventType, copy === undefined ? 'NO_NOTIFICATION' : 'OK'))) {
        return;
      }
      if (copy === undefined || !isCanonicalUuid(driverId) || typeof version !== 'number') {
        return;
      }
      const userId = await this.recipients.driverUser(context, driverId);
      if (userId === undefined) {
        return;
      }
      await this.#notify(context, config, { audience: 'DRIVER', app: 'SHIP', kind: copy.kind, title: copy.title, body: copy.body, targetType: 'PROFILE', targetId: null, targetVersion: version, dedupeKey: `driver:${driverId}:${String(change)}:${String(version)}`, validForMs: null, pushTtlMs: PUSH_TTL_MS.account }, userId, event);
    });
  }

  // ---- shared ----------------------------------------------------------------------------------------------------------------

  async #notify(context: TransactionContext, config: NotificationConfig, d: DraftBase, userId: string, event: OutboxPublishEvent): Promise<void> {
    const eventId = event.eventId;
    const ageMs = this.#ageOf(event);
    if (!(await this.#admit(context, event, { kind: d.kind, validForMs: d.validForMs, recipientUserId: userId, app: d.app, targetType: d.targetType, targetId: d.targetId }))) {
      return;
    }
    const category = CATEGORY_OF_KIND[d.kind];
    const inserted = await this.repo.insertNotification(context, {
      notificationId: randomUUID(),
      recipientUserId: userId,
      app: d.app,
      kind: d.kind,
      category,
      title: d.title,
      body: d.body,
      targetType: d.targetType,
      targetId: d.targetId,
      targetVersion: d.targetVersion,
      dedupeKey: d.dedupeKey,
      sourceEventId: eventId,
      validForMs: d.validForMs,
      purgeDays: config.purgeDays,
      ageMs,
    });
    if (inserted.created) {
      await this.pushes.queue(context, { config, notificationId: inserted.notificationId, userId, app: d.app, category, pushKey: `n:${inserted.notificationId}`, ttlMs: d.pushTtlMs, ageMs });
    }
  }
}
