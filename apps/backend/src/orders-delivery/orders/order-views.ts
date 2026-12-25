import { Injectable } from '@nestjs/common';
import { DeliveryRepository, DeliveryRow } from '../delivery/delivery-repository';
import { mayRecall } from '../delivery/delivery-rules';
import { DeliveryViews } from '../delivery/delivery-views';
import { JsonObject } from '../../platform/idempotency/idempotency-executor';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { ShopAvailabilityReader } from '../../merchants/shop/shop-availability-reader';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { ACTIVE_STATES } from '../delivery/delivery-constants';
import { DISPATCH_ESCALATION_AFTER_MS } from './order-constants';
import { ItemRow, OrderEventRow, OrderListItem, OrderRepository, OrderRow } from './order-repository';
import { buildOrderStory, StoryAudience, StoryOrderEvent } from './order-story';
import { humanDeliveryReason } from '../delivery/delivery-reason-text';
import { publicContactOf } from '../../merchants/shop-setup/shop-public-contact';
import { customerMayCancel, customerMayCancelAfterPickup, customerMayCancelUnshipped, displayStatusOf, isEnded, mayCallShipper, needsAttention } from './order-rules';
import { AddressChangeRepository } from '../address-change/address-change-repository';
import { addressChangeView } from '../address-change/address-change-views';
import { RouteSnapshotRepository } from './route-snapshot-repository';
import { routeFieldsOf } from './route-snapshot-view';

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

export function itemView(i: ItemRow): JsonObject {
  const changed = i.unitPriceVnd !== i.origUnitPriceVnd || i.quantity !== i.origQuantity || i.removedAtMs !== null;
  return {
    line_id: i.lineId,
    menu_item_id: i.menuItemId,
    name: i.name,
    note: i.note,
    quantity: i.quantity,
    unit_price_vnd: i.unitPriceVnd,
    line_total_vnd: i.removedAtMs === null ? i.unitPriceVnd * i.quantity : 0,
    removed: i.removedAtMs !== null,
    original: changed ? { quantity: i.origQuantity, unit_price_vnd: i.origUnitPriceVnd } : null,
  };
}

export function eventView(e: OrderEventRow, withDetails: boolean): JsonObject {
  return { at: iso(e.atMs), type: e.type, actor: e.actorType, note: e.note, ...(withDetails ? { details: e.details } : {}) };
}

export function moneyView(o: OrderRow, latest: DeliveryRow | undefined): JsonObject {
  const fee = latest;
  const known = fee !== undefined && fee.feeVnd !== null;
  const feeAmount = known ? (fee.feeVnd as number) : null;
  const payer = fee?.feePayer ?? 'CUSTOMER';
  const status = fee !== undefined ? (known ? 'FINAL' : 'UNKNOWN') : o.feeEstimateVnd !== null ? 'ESTIMATE' : 'UNKNOWN';
  const dishesRemaining = Math.max(0, o.itemsTotalVnd - o.paidVnd);
  const customerProposed = o.feeQuoteVnd !== null && o.feeQuoteVnd !== undefined && o.feeEstimateVnd !== null && o.feeEstimateVnd > o.feeQuoteVnd;
  const expectedTotal = o.status === 'PENDING_CONFIRMATION' ? (o.feeEstimateVnd !== null ? o.itemsTotalVnd + o.feeEstimateVnd : null) : payer === 'SHOP' ? o.itemsTotalVnd : known ? o.itemsTotalVnd + (feeAmount as number) : null;
  return {
    items_original_total_vnd: o.itemsOriginalTotalVnd,
    items_total_vnd: o.itemsTotalVnd,
    paid_vnd: o.paidVnd,
    items_remaining_vnd: dishesRemaining,
    fee: {
      payer,
      amount_vnd: feeAmount,
      estimate_vnd: o.feeEstimateVnd,
      fee_vnd: feeAmount ?? o.feeEstimateVnd,
      status: known ? 'FINAL' : o.feeEstimateVnd !== null ? 'PRICED' : 'UNAVAILABLE',
      distance_m: fee?.routeDistanceM ?? o.feeEstimateDistanceM,
      reason: known || o.feeEstimateVnd !== null ? null : o.feeEstimateReason ?? null,
      snapshot: `order:${o.orderId}:v${o.version}`,
      version: o.version,
      policy_version: null,
      quoted_at: iso(o.createdAtMs),
      customer_proposed: customerProposed,
      tip_vnd: customerProposed ? (o.feeEstimateVnd ?? 0) - (o.feeQuoteVnd ?? 0) : 0,
      legacy_status: status,
    },
    expected_total_vnd: expectedTotal,
  };
}

@Injectable()
export class OrderViews {
  constructor(
    private readonly orders: OrderRepository,
    private readonly deliveries: DeliveryRepository,
    private readonly deliveryViews: DeliveryViews,
    private readonly shops: ShopAvailabilityReader,
    private readonly snapshots: RouteSnapshotRepository,
    private readonly addressChanges?: AddressChangeRepository,
  ) {}

  async #base(context: TransactionContext, o: OrderRow, items: readonly ItemRow[], latest: DeliveryRow | undefined, nowMs: number): Promise<JsonObject> {
    return {
      order_id: o.orderId,
      source: o.source,
      code: o.code,
      display_code: o.displayCode ?? o.code,
      status: o.status,
      display_status: displayStatusOf(o.status, latest?.state ?? null),
      version: o.version,
      shop: { shop_id: o.shopId, name: o.shopName, phone: o.shopPhone, address_text: o.shopAddressText },
      recipient: { name: o.recipientName, phone: o.recipientPhone, address_text: o.addressText, lat: o.addressLat, lng: o.addressLng },
      note: o.note,
      delivery_note: o.deliveryNote,
      scheduled_for: iso(o.scheduledForMs),
      items: items.map(itemView),
      money: moneyView(o, latest),
      edited: o.editedAtMs !== null,
      change_reason: o.changeReason,
      customer_edited: o.customerEditCount > 0,
      customer_edit_count: o.customerEditCount,
      customer_edited_at: iso(o.customerEditedAtMs),
      confirmed_at: iso(o.confirmedAtMs),
      ended_at: iso(o.endedAtMs),
      end_actor: o.endActor,
      end_reason: o.endReason,
      created_at: iso(o.createdAtMs),
      updated_at: iso(o.updatedAtMs),
      server_now: iso(nowMs),
    };
  }

  summary(item: OrderListItem, forShop: boolean, nowMs: number): JsonObject {
    const o = item.order;
    return {
      order_id: o.orderId,
      source: o.source,
      code: o.code,
      display_code: o.displayCode ?? o.code,
      status: o.status,
      display_status: displayStatusOf(o.status, item.latestDelivery),
      version: o.version,
      shop_name: o.shopName,
      recipient_name: o.recipientName,
      line_count: item.lineCount,
      items_total_vnd: o.itemsTotalVnd,
      scheduled_for: iso(o.scheduledForMs),
      edited: o.editedAtMs !== null,
      needs_attention: forShop && needsAttention(o.status, item.latestDelivery),
      created_at: iso(o.createdAtMs),
      ended_at: iso(o.endedAtMs),
      server_now: iso(nowMs),
    };
  }

  async #latest(context: TransactionContext, o: OrderRow): Promise<{ all: DeliveryRow[]; latest: DeliveryRow | undefined }> {
    const all = await this.deliveries.listOfOrder(context, o.orderId);
    return { all, latest: all[all.length - 1] };
  }

  async #story(context: TransactionContext, o: OrderRow, all: readonly DeliveryRow[], audience: StoryAudience): Promise<JsonObject[]> {
    const events: StoryOrderEvent[] = (await this.orders.listEvents(context, o.orderId, 300)).map((e) => ({ atMs: e.atMs, type: e.type, actorType: e.actorType, note: e.note, details: e.details }));
    const calls = [];
    for (const d of all) {
      calls.push(await this.deliveryViews.storyOf(context, d));
    }
    return buildOrderStory(events, calls, audience).map((entry) => ({ at: entry.at, text: entry.text }));
  }

  async forCustomer(context: TransactionContext, o: OrderRow, detail: boolean): Promise<JsonObject> {
    const nowMs = await freshClockMs(context);
    const items = await this.orders.listItems(context, o.orderId);
    const { all, latest } = await this.#latest(context, o);
    const view = await this.#base(context, o, items, latest, nowMs);
    view.end_reason = humanDeliveryReason(o.endReason);
    const snapshot = isEnded(o.status) ? undefined : await this.shops.snapshotOfShop(context, o.shopId);
    const contact = snapshot === undefined ? undefined : publicContactOf(snapshot);
    view.shop = { ...(view.shop as JsonObject), contact: contact === undefined ? null : { phone: contact.phone, zalo_url: contact.zaloUrl, messenger_url: contact.messengerUrl } };
    view.delivery = latest === undefined ? null : await this.deliveryViews.forCustomer(context, latest, nowMs);
    view.delivery_count = all.length;
    let activeAddressChange = this.addressChanges ? await this.addressChanges.findActiveByOrderId(context, o.orderId) : undefined;
    if (activeAddressChange === undefined && latest !== undefined && this.addressChanges) {
      activeAddressChange = await this.addressChanges.findActiveByDeliveryId(context, latest.deliveryId);
    }
    let latestAddressChange = activeAddressChange ?? (this.addressChanges ? (await this.addressChanges.listByOrderId(context, o.orderId, 1))[0] : undefined);
    if (latestAddressChange === undefined && latest !== undefined && this.addressChanges) {
      latestAddressChange = (await this.addressChanges.listByDeliveryId(context, latest.deliveryId, 1))[0];
    }
    view.address_change_request = addressChangeView(latestAddressChange, nowMs);
    const canRequestAddressChange = o.status === 'PREPARING' && (latest === undefined || (!['picked_up', 'delivering', 'completed', 'failed'].includes(latest.state) && latest.pickedUpAtMs === null)) && (activeAddressChange === undefined || nowMs >= activeAddressChange.expiresAtMs);
    const canCancelAddressChange = activeAddressChange !== undefined && activeAddressChange.status === 'PENDING' && nowMs < activeAddressChange.expiresAtMs;
    const fromZalo = o.source === 'ZALO';
    view.can = { edit: o.status === 'PENDING_CONFIRMATION' && !fromZalo, cancel: customerMayCancel(o.status) || customerMayCancelUnshipped(o.status, o.status === 'PREPARING' && (await this.orders.awaitingDispatchOver(context, o.orderId, DISPATCH_ESCALATION_AFTER_MS))), cancel_after_pickup: customerMayCancelAfterPickup(o.status, latest?.state ?? null), reorder: !fromZalo, request_address_change: canRequestAddressChange && !fromZalo, cancel_address_change: canCancelAddressChange && !fromZalo };
    if (detail) {
      Object.assign(view, await routeFieldsOf(this.snapshots, context, o.routeSnapshotId, true, true));
      view.timeline = (await this.orders.listEvents(context, o.orderId, 200)).map((e) => eventView(e, true));
      view.story = await this.#story(context, o, all, 'customer');
    }
    return view;
  }

  async forShop(context: TransactionContext, o: OrderRow, detail: boolean): Promise<JsonObject> {
    const nowMs = await freshClockMs(context);
    const items = await this.orders.listItems(context, o.orderId);
    const { all, latest } = await this.#latest(context, o);
    const view = await this.#base(context, o, items, latest, nowMs);
    view.end_reason = humanDeliveryReason(o.endReason);
    const activeDelivery = all.some((d) => ACTIVE_STATES.includes(d.state));
    view.delivery = latest === undefined ? null : await this.deliveryViews.forShop(context, latest, nowMs, detail);
    view.deliveries = all.map((d) => ({ delivery_id: d.deliveryId, code: d.code, display_code: d.displayCode ?? d.code, state: d.state, previous_delivery_id: d.previousDeliveryId, created_at: iso(d.createdAtMs), ended_at: iso(d.endedAtMs), end_reason: humanDeliveryReason(d.endReason) }));
    view.schedule_conflict = await this.#scheduleConflict(context, o, nowMs);
    let activeAddressChange = this.addressChanges ? await this.addressChanges.findActiveByOrderId(context, o.orderId) : undefined;
    if (activeAddressChange === undefined && latest !== undefined && this.addressChanges) {
      activeAddressChange = await this.addressChanges.findActiveByDeliveryId(context, latest.deliveryId);
    }
    let latestAddressChange = activeAddressChange ?? (this.addressChanges ? (await this.addressChanges.listByOrderId(context, o.orderId, 1))[0] : undefined);
    if (latestAddressChange === undefined && latest !== undefined && this.addressChanges) {
      latestAddressChange = (await this.addressChanges.listByDeliveryId(context, latest.deliveryId, 1))[0];
    }
    view.address_change_request = addressChangeView(latestAddressChange, nowMs);
    const running = o.status === 'PREPARING';
    view.can = {
      edit: o.status === 'PENDING_CONFIRMATION',
      confirm: o.status === 'PENDING_CONFIRMATION' && o.itemsTotalVnd > 0,
      reject: o.status === 'PENDING_CONFIRMATION',
      record_payment: running && !activeDelivery,
      call_shipper: mayCallShipper(o.status, latest?.state ?? null) && (latest === undefined || latest.state !== 'failed' || (await this.#goodsSettled(context, latest))) && !(activeAddressChange !== undefined && activeAddressChange.status === 'PENDING' && nowMs < activeAddressChange.expiresAtMs),
      cancel: running && (latest === undefined || !['delivering', 'picked_up', 'completed'].includes(latest.state)),
      close_not_completed: running && latest?.state === 'failed' && (await this.#goodsSettled(context, latest)),
      decide_address_change: running && (latest === undefined || !['accepted', 'location_confirmed', 'delivering', 'picked_up'].includes(latest.state)) && activeAddressChange !== undefined && activeAddressChange.status === 'PENDING' && nowMs < activeAddressChange.expiresAtMs,
    };
    if (detail) {
      Object.assign(view, await routeFieldsOf(this.snapshots, context, o.routeSnapshotId, true, true));
      view.timeline = (await this.orders.listEvents(context, o.orderId, 300)).map((e) => eventView(e, true));
      view.story = await this.#story(context, o, all, 'shop');
    }
    return view;
  }

  async forAdmin(context: TransactionContext, o: OrderRow, can: readonly string[]): Promise<JsonObject> {
    const nowMs = await freshClockMs(context);
    const items = await this.orders.listItems(context, o.orderId);
    const { all, latest } = await this.#latest(context, o);
    const view = await this.#base(context, o, items, latest, nowMs);
    const calls: JsonObject[] = [];
    for (const d of all) {
      calls.push(await this.deliveryViews.forCustomer(context, d, nowMs));
    }
    view.customer = { user_id: o.customerUserId };
    Object.assign(view, await routeFieldsOf(this.snapshots, context, o.routeSnapshotId, true, true));
    view.deliveries = all.map((d) => ({ delivery_id: d.deliveryId, code: d.code, display_code: d.displayCode ?? d.code, state: d.state, previous_delivery_id: d.previousDeliveryId, created_at: iso(d.createdAtMs), ended_at: iso(d.endedAtMs), end_reason: d.endReason }));
    view.delivery = calls.length === 0 ? null : (calls[calls.length - 1] as JsonObject);
    view.timeline = (await this.orders.listEvents(context, o.orderId, 400)).map((e) => eventView(e, true));
    view.can = [...can];
    return view;
  }

  async #scheduleConflict(context: TransactionContext, o: OrderRow, nowMs: number): Promise<boolean> {
    if (o.scheduledForMs === null || isEnded(o.status) || o.scheduledForMs <= nowMs) {
      return false;
    }
    const snapshot = await this.shops.snapshotOfShopAt(context, o.shopId, o.scheduledForMs);
    return snapshot === undefined || !snapshot.availability.online;
  }

  async #goodsSettled(context: TransactionContext, d: DeliveryRow): Promise<boolean> {
    if (d.state !== 'failed') {
      return true;
    }
    const incident = await this.deliveries.findIncident(context, d.deliveryId);
    return mayRecall(d.state, incident?.status === 'OPEN');
  }
}
