import { Injectable } from '@nestjs/common';
import { UserRepository } from '../../accounts/auth/user-repository';
import { DriverRepository, DriverRow } from '../driver/driver-repository';
import { JsonObject } from '../../platform/idempotency/idempotency-executor';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { Agreement, answerIsWaiting, feeAllowsAssignment, revisionIsPending } from '../shipping-policy/shipping-fee-agreement';
import { SHIPPER_SEARCH_RADIUS_M } from '../shipping-policy/shipping-eligibility';
import { ShippingFeeAgreementService } from '../shipping-policy/shipping-fee-agreement-service';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { ServiceAreaRepository } from '../../merchants/shop/service-area-repository';
import { BEFORE_PICKUP_STATES, RUNNING_STATES } from './delivery-constants';
import { AssignmentRow, DeliveryRepository, DeliveryRow, EventRow, IncidentRow } from './delivery-repository';
import { FEE_EXPIRED_REASON, FEE_NOT_AGREED_REASON } from './delivery-handback';
import { creatorMayCancelAfterPickup, dropoffAreaOf, feeStatusOf, freshnessOf, locationValid, mayRecall, searchExpired, shipperMayRelease, shopMayCancel } from './delivery-rules';
import { ShipperLocationRepository } from './shipper-location';
import { buildDeliveryStory, StoryDelivery } from '../orders/order-story';
import { AddressChangeRepository } from '../address-change/address-change-repository';
import { addressChangeView } from '../address-change/address-change-views';
import { failReasonText, humanDeliveryReason, incidentReasonText } from './delivery-reason-text';
import { RouteSnapshotRepository } from '../orders/route-snapshot-repository';
import { RouteFields, routeFieldsOf } from '../orders/route-snapshot-view';

// The JSON each reader gets. The server decides which fields are filled; a field the caller may not see is null (or absent), so a screen cannot
// show what it was never given. Money is a whole number or null (never 0 for "unknown"); times are ISO strings; the search block carries the
// SERVER clock so a countdown never depends on the phone clock.

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

export function agreementView(agreement: Agreement | undefined): JsonObject | null {
  if (agreement === undefined || agreement.feeMode !== 'AGREED' || agreement.proposedFeeVnd === null || agreement.reasonCode === null) {
    return null;
  }
  return {
    state: agreement.status,
    proposed_vnd: agreement.proposedFeeVnd,
    counter_vnd: agreement.counterFeeVnd,
    reason_code: agreement.reasonCode,
    reason_note: agreement.reasonNote,
    expires_at: new Date(agreement.expiresAtMs).toISOString(),
    answer_expires_at: agreement.answerExpiresAtMs === null ? null : new Date(agreement.answerExpiresAtMs).toISOString(),
  };
}

/** Who answers a fee the Shipper proposed: the customer for an ORDER they pay, the shop in every other case (for a DIRECT call, on behalf of a customer without an app). */
export function feeDeciderOf(d: Pick<DeliveryRow, 'source' | 'feePayer'>): 'CUSTOMER' | 'SHOP' {
  if (d.source === 'CUSTOMER') {
    return 'CUSTOMER';
  }
  return d.source === 'ORDER' && (d.feePayer === 'CUSTOMER' || d.feePayer === 'RECIPIENT') ? 'CUSTOMER' : 'SHOP';
}

/**
 * A Shipper's proposal to change a FINAL fee (the bands' fee or an agreed amount), waiting for the payer. The fee in force is `current_vnd`; `offered_vnd` is what is asked.
 * Null when there is none. `by_me` says whether the reader is the Shipper who proposed it (only a Shipper's own view fills it).
 */
function negotiationView(agreement: Agreement | undefined, decider: 'CUSTOMER' | 'SHOP', readerDriverId: string | null): JsonObject | null {
  if (agreement === undefined || !revisionIsPending(agreement) || agreement.revisionFeeVnd === null) {
    return null;
  }
  return {
    state: 'WAITING',
    current_vnd: agreement.finalFeeVnd,
    offered_vnd: agreement.revisionFeeVnd,
    decider,
    by_me: readerDriverId !== null && agreement.revisionBy === readerDriverId,
    answer_expires_at: agreement.answerExpiresAtMs === null ? null : new Date(agreement.answerExpiresAtMs).toISOString(),
  };
}

/** The fee question waiting for the payer, or null. Only the amounts and the deadline: nothing about the Shipper. */
function feeDecisionView(agreement: Agreement | undefined): JsonObject | null {
  if (agreement !== undefined && revisionIsPending(agreement) && agreement.revisionFeeVnd !== null) {
    return {
      state: 'COUNTERED',
      current_vnd: agreement.finalFeeVnd,
      offered_vnd: agreement.revisionFeeVnd,
      counter_vnd: agreement.revisionFeeVnd,
      can_decline: true,
      expires_at: new Date(agreement.answerExpiresAtMs ?? agreement.expiresAtMs).toISOString(),
      search_expires_at: new Date(agreement.expiresAtMs).toISOString(),
    };
  }
  if (agreement === undefined || agreement.feeMode !== 'AGREED' || (agreement.status !== 'COUNTERED' && agreement.status !== 'AWAITING_CUSTOMER')) {
    return null;
  }
  const offeredVnd = agreement.status === 'COUNTERED' ? agreement.counterFeeVnd : agreement.pendingFeeVnd;
  return {
    state: agreement.status,
    current_vnd: agreement.proposedFeeVnd,
    offered_vnd: offeredVnd,
    counter_vnd: offeredVnd,
    // Only a Shipper's counter-offer can be refused; the shop's own proposal is answered by accepting or by the shop cancelling.
    can_decline: agreement.status === 'COUNTERED' || agreement.pendingSource === 'COUNTER',
    // The time the PAYER has to answer this offer (never later than the search deadline); a shop's own proposal only has the search deadline.
    expires_at: new Date(answerIsWaiting(agreement) && agreement.answerExpiresAtMs !== null ? agreement.answerExpiresAtMs : agreement.expiresAtMs).toISOString(),
    search_expires_at: new Date(agreement.expiresAtMs).toISOString(),
  };
}

export function eventView(event: EventRow): JsonObject {
  return { at: new Date(event.atMs).toISOString(), type: event.type, actor: event.actorType, note: event.note };
}

export interface ShipperIdentity {
  readonly driver: DriverRow;
  readonly phone: string | null;
}

@Injectable()
export class DeliveryViews {
  constructor(
    private readonly deliveries: DeliveryRepository,
    private readonly drivers: DriverRepository,
    private readonly users: UserRepository,
    private readonly locations: ShipperLocationRepository,
    private readonly agreements: ShippingFeeAgreementService,
    private readonly snapshots: RouteSnapshotRepository,
    private readonly serviceAreas: ServiceAreaRepository,
    private readonly addressChanges?: AddressChangeRepository,
  ) {}

  async shipperOf(context: TransactionContext, driverId: string): Promise<ShipperIdentity | undefined> {
    const driver = await this.drivers.findById(context, driverId);
    if (driver === undefined) {
      return undefined;
    }
    const user = await this.users.findById(context, driver.userId);
    return { driver, phone: user?.phoneNormalized ?? null };
  }

  #fee(d: DeliveryRow, agreement: Agreement | undefined, readerDriverId: string | null = null): JsonObject {
    return {
      mode: d.feeMode,
      payer: d.feePayer,
      amount_vnd: d.feeVnd,
      status: feeStatusOf({ feeVnd: d.feeVnd, agreementStatus: agreement?.status ?? null }),
      distance_m: d.routeDistanceM,
      // How the amount was found: a measured route, a band the shop chose for an address without a map point (an ESTIMATE, never a verified distance), or neither.
      basis: d.routeDistanceM !== null ? 'ROUTE' : d.feeMode === 'STANDARD' && d.feeVnd !== null ? 'ESTIMATED_BAND' : null,
      decider: feeDeciderOf(d),
      agreement: agreementView(agreement),
      // A Shipper's proposal to change a final fee, waiting for the payer (null when none).
      negotiation: negotiationView(agreement, feeDeciderOf(d), readerDriverId),
    };
  }

  #search(d: DeliveryRow, nowMs: number): JsonObject {
    return {
      started_at: iso(d.searchStartedAtMs),
      expires_at: iso(d.searchExpiresAtMs),
      server_now: iso(nowMs),
      stopped_at: iso(d.searchStoppedAtMs),
    };
  }

  #result(d: DeliveryRow, incident: IncidentRow | undefined): JsonObject | null {
    if (d.endedAtMs === null) {
      return null;
    }
    const outcome = d.state === 'completed' ? 'completed' : d.state === 'failed' ? 'failed' : d.state === 'cancelled_by_merchant' ? 'cancelled' : 'search_stopped';
    return { outcome, at: iso(d.endedAtMs), reason: humanDeliveryReason(d.endReason) ?? humanDeliveryReason(incident?.reasonNote) ?? null, goods_condition: incident?.goodsCondition ?? null };
  }

  #incident(incident: IncidentRow | undefined): JsonObject | null {
    return incident === undefined
      ? null
      : {
          incident_id: incident.incidentId,
          status: incident.status,
          custody: incident.custody,
          // The goods card of the shop and of the Shipper: a failure code is read as its sentence, never as the code (the Admin view keeps the raw code and note).
          reason: incidentReasonText(incident.reasonCode, incident.reasonNote),
          opened_at: iso(incident.openedAtMs),
        };
  }

  /** One call as the story builder reads it: its events and, when it failed, the failure as a sentence. */
  async storyOf(context: TransactionContext, d: DeliveryRow, known?: IncidentRow): Promise<StoryDelivery> {
    const incident = known ?? (d.state === 'failed' ? await this.deliveries.findIncident(context, d.deliveryId) : undefined);
    return {
      deliveryId: d.deliveryId,
      source: d.source,
      previousDeliveryId: d.previousDeliveryId,
      events: await this.deliveries.listEvents(context, d.deliveryId, 200),
      failText: d.state === 'failed' && incident !== undefined ? failReasonText(incident.reasonCode, incident.reasonNote) : null,
    };
  }

  /** The shop's full view of one of its deliveries. `detail` adds the timeline. */
  async forShop(context: TransactionContext, d: DeliveryRow, nowMs: number, detail: boolean): Promise<JsonObject> {
    const activeAssignment = await this.deliveries.findActiveAssignment(context, d.deliveryId);
    const assignment = activeAssignment ?? ((d.state === 'completed' || d.state === 'failed') ? await this.deliveries.findExecutingAssignment(context, d.deliveryId) : undefined);
    const incident = await this.deliveries.findIncident(context, d.deliveryId);
    const agreement = await this.agreements.readByDelivery(context, d.deliveryId);
    let assignmentView: JsonObject | null = null;
    let location: JsonObject | null = null;
    if (assignment !== undefined) {
      const shipper = await this.shipperOf(context, assignment.driverId);
      assignmentView = {
        assignment_id: assignment.assignmentId,
        // An ended assignment identifies the rated Shipper but does not restore contact/tracking privacy.
        shipper: { name: shipper?.driver.fullName ?? '—', phone: activeAssignment === undefined ? null : shipper?.phone ?? null, plate_number: activeAssignment === undefined ? null : shipper?.driver.plateNumber ?? null },
        accepted_at: iso(assignment.acceptedAtMs),
        picked_up_at: iso(assignment.pickedUpAtMs),
        destination_confirmed: assignment.destinationConfirmedAtMs !== null || d.feeVnd !== null,
      };
      // Tracking is readable only while this shipper HOLDS the delivery (an active assignment of a running delivery).
      // A DIRECT call has no map point to deliver to and is followed by its STATUS only, never by the Shipper's route (Owner decision 2026-10-23).
      if (activeAssignment !== undefined && RUNNING_STATES.includes(d.state) && d.source === 'ORDER') {
        if (d.pickupLat !== null && d.dropoffLat !== null) {
        location = await this.#location(context, assignment.driverId);
      }
      }
    }
    const decider = feeDeciderOf(d);
    const feeQuestionOpen = agreement !== undefined && ((agreement.feeMode === 'AGREED' && (agreement.status === 'COUNTERED' || agreement.status === 'AWAITING_CUSTOMER')) || revisionIsPending(agreement));
    let activeAddressChange = this.addressChanges ? await this.addressChanges.findActiveByDeliveryId(context, d.deliveryId) : undefined;
    if (activeAddressChange === undefined && d.orderId !== null && this.addressChanges) {
      activeAddressChange = await this.addressChanges.findActiveByOrderId(context, d.orderId);
    }
    let latestAddressChange = activeAddressChange ?? (this.addressChanges ? (await this.addressChanges.listByDeliveryId(context, d.deliveryId, 1))[0] : undefined);
    if (latestAddressChange === undefined && d.orderId !== null && this.addressChanges) {
      latestAddressChange = (await this.addressChanges.listByOrderId(context, d.orderId, 1))[0];
    }
    const view: JsonObject = {
      delivery_id: d.deliveryId,
      code: d.code,
      display_code: d.displayCode ?? d.code,
      source: d.source,
      order_id: d.orderId,
      previous_delivery_id: d.previousDeliveryId,
      state: d.state,
      version: d.version,
      pickup: { shop_name: d.shopName, phone: d.shopPhone, address_text: d.pickupAddressText, lat: d.pickupLat, lng: d.pickupLng },
      recipient: { name: d.recipientName, phone: d.recipientPhone, address_text: d.dropoffAddressText, lat: d.dropoffLat, lng: d.dropoffLng },
      goods: {
        description: d.goodsDescription,
        value_vnd: d.goodsValueVnd,
        paid_vnd: d.paidVnd,
        cod_vnd: d.codVnd ?? 0,
        recipient_pays_vnd: d.source === 'CUSTOMER'
          ? (d.feePayer === 'RECIPIENT' || d.feePayer === 'CUSTOMER' ? (d.feeVnd !== null ? d.codVnd + d.feeVnd : null) : d.codVnd)
          : (d.feePayer === 'CUSTOMER' && d.feeVnd === null ? null : d.goodsValueVnd - d.paidVnd + (d.feePayer === 'CUSTOMER' && d.feeVnd !== null ? d.feeVnd : 0)),
      },
      fee: this.#fee(d, agreement),
      search: this.#search(d, nowMs),
      note: d.note,
      dropoff_note: d.dropoffNote,
      address_change_request: addressChangeView(latestAddressChange, nowMs),
      assignment: assignmentView,
      location,
      result: this.#result(d, incident),
      incident: this.#incident(incident),
      can: {
        cancel: shopMayCancel(d.state) || creatorMayCancelAfterPickup(d.state, d.source, 'SHOP'),
        // After pickup: the shop that CREATED a DIRECT call (not the shop of a customer's order) is the only one who may cancel; the goods stay with the Shipper.
        cancel_after_pickup: creatorMayCancelAfterPickup(d.state, d.source, 'SHOP'),
        recall: mayRecall(d.state, incident?.status === 'OPEN'),
        resolve_custody: incident?.status === 'OPEN',
        // The shop answers a fee proposal only when it is the payer or stands in for a payer without an app (DIRECT).
        decide_fee: feeQuestionOpen && decider === 'SHOP',
        wait_customer_fee: feeQuestionOpen && decider === 'CUSTOMER',
        decide_address_change: !['accepted', 'location_confirmed', 'delivering', 'picked_up'].includes(d.state) && activeAddressChange !== undefined && activeAddressChange.status === 'PENDING' && nowMs < activeAddressChange.expiresAtMs,
      },
    };
    if (detail) {
      // P6-3: the shop of the delivery sees its drop-off (`recipient`), so it sees the road of the same call. The list passes detail=false.
      Object.assign(view, await routeFieldsOf(this.snapshots, context, d.routeSnapshotId, true, d.source !== 'DIRECT'));
      view.timeline = (await this.deliveries.listEvents(context, d.deliveryId, 200)).map(eventView);
      view.story = buildDeliveryStory(await this.storyOf(context, d, incident), 'shop').map((entry) => ({ at: entry.at, text: entry.text }));
    }
    return view;
  }

  /**
   * The ordering CUSTOMER's view of a delivery of their Order (M10): the state, the fee, the search clock, and, only while a Shipper holds the delivery, who
   * it is and the Shipper's LATEST position with its age. Nothing about the shop's other deliveries, the fee agreement or the commission. Once the delivery
   * has ended (or the Shipper gave it back) there is no Shipper and no position: tracking stops with the right to see it.
   */
  async forCustomer(context: TransactionContext, d: DeliveryRow, nowMs: number, withRoute = true): Promise<JsonObject> {
    const activeAssignment = await this.deliveries.findActiveAssignment(context, d.deliveryId);
    const isRunning = activeAssignment !== undefined && RUNNING_STATES.includes(d.state);
    const assignment = isRunning
      ? activeAssignment
      : (d.source === 'CUSTOMER' && (d.state === 'completed' || d.state === 'failed'))
        ? await this.deliveries.findExecutingAssignment(context, d.deliveryId)
        : undefined;
    const incident = await this.deliveries.findIncident(context, d.deliveryId);
    const agreement = await this.agreements.readByDelivery(context, d.deliveryId);
    let assignmentView: JsonObject | null = null;
    let shipper: JsonObject | null = null;
    let location: JsonObject | null = null;
    if (assignment !== undefined) {
      const identity = await this.shipperOf(context, assignment.driverId);
      shipper = {
        name: identity?.driver.fullName ?? '—',
        phone: isRunning ? identity?.phone ?? null : null,
        plate_number: isRunning ? identity?.driver.plateNumber ?? null : null,
        accepted_at: iso(assignment.acceptedAtMs),
        picked_up_at: iso(assignment.pickedUpAtMs),
      };
      assignmentView = {
        assignment_id: assignment.assignmentId,
        shipper,
        accepted_at: iso(assignment.acceptedAtMs),
        picked_up_at: iso(assignment.pickedUpAtMs),
        destination_confirmed: assignment.destinationConfirmedAtMs !== null || d.feeVnd !== null,
      };
      if (isRunning && d.pickupLat !== null && d.dropoffLat !== null) {
        location = await this.#location(context, assignment.driverId);
      }
    } else if (d.source === 'CUSTOMER' && (agreement?.revisionBy || agreement?.counterBy || agreement?.boundDriverId)) {
      const pendingDriverId = agreement.revisionBy ?? agreement.counterBy ?? agreement.boundDriverId!;
      const identity = await this.shipperOf(context, pendingDriverId);
      const hasContact = pendingDriverId === agreement.counterBy || pendingDriverId === agreement.boundDriverId;
      if (identity !== undefined) {
        shipper = {
          name: identity.driver.fullName ?? '—',
          phone: hasContact ? identity.phone ?? null : null,
          plate_number: hasContact ? identity.driver.plateNumber ?? null : null,
          accepted_at: null,
          picked_up_at: null,
        };
      }
    }
    const decider = feeDeciderOf(d);
    const feeQuestion = BEFORE_PICKUP_STATES.includes(d.state) && !searchExpired(nowMs, d.searchExpiresAtMs)
      && (agreement?.answerExpiresAtMs == null || nowMs < agreement.answerExpiresAtMs)
      ? feeDecisionView(agreement)
      : null;
    const feeView = this.#fee(d, agreement);
    let activeAddressChange = this.addressChanges ? await this.addressChanges.findActiveByDeliveryId(context, d.deliveryId) : undefined;
    if (activeAddressChange === undefined && d.orderId !== null && this.addressChanges) {
      activeAddressChange = await this.addressChanges.findActiveByOrderId(context, d.orderId);
    }
    let latestAddressChange = activeAddressChange ?? (this.addressChanges ? (await this.addressChanges.listByDeliveryId(context, d.deliveryId, 1))[0] : undefined);
    if (latestAddressChange === undefined && d.orderId !== null && this.addressChanges) {
      latestAddressChange = (await this.addressChanges.listByOrderId(context, d.orderId, 1))[0];
    }
    if (feeQuestion !== null && decider === 'CUSTOMER') {
      feeView.status = 'AWAITING_CUSTOMER';
    }
    // P6-3: the customer of the delivery sees its drop-off (below), so the road of the same call. Lists pass withRoute=false and get no `route` key.
    const routeFields: Partial<RouteFields> = withRoute ? await routeFieldsOf(this.snapshots, context, d.routeSnapshotId, true, d.source !== 'DIRECT') : {};
    return {
      delivery_id: d.deliveryId,
      code: d.code,
      display_code: d.displayCode ?? d.code,
      state: d.state,
      version: d.version,
      ...routeFields,
      fee: feeView,
      search: this.#search(d, nowMs),
      assignment: assignmentView,
      shipper,
      location,
      result: this.#result(d, incident),
      goods_custody: d.state === 'failed' || incident !== undefined ? (incident?.custody ?? null) : null,
      fee_decision: decider === 'CUSTOMER' ? feeQuestion : null,
      source: d.source,
      cod_vnd: d.codVnd ?? 0,
      recipient_pays_vnd: d.source === 'CUSTOMER'
        ? (d.feePayer === 'RECIPIENT' || d.feePayer === 'CUSTOMER' ? (d.feeVnd !== null ? d.codVnd + d.feeVnd : null) : d.codVnd)
        : (d.feePayer === 'CUSTOMER' && d.feeVnd === null ? null : d.goodsValueVnd - d.paidVnd + (d.feePayer === 'CUSTOMER' && d.feeVnd !== null ? d.feeVnd : 0)),
      goods: { description: d.goodsDescription, value_vnd: d.goodsValueVnd, paid_vnd: d.paidVnd, cod_vnd: d.codVnd ?? 0 },
      note: d.note,
      dropoff_note: d.dropoffNote,
      address_change_request: addressChangeView(latestAddressChange, nowMs),
      recipient: { name: d.recipientName, phone: d.recipientPhone, address_text: d.dropoffAddressText, lat: d.dropoffLat, lng: d.dropoffLng },
      can: {
        cancel: shopMayCancel(d.state) || creatorMayCancelAfterPickup(d.state, d.source, 'CUSTOMER'),
        cancel_after_pickup: creatorMayCancelAfterPickup(d.state, d.source, 'CUSTOMER'),
        decide_fee: feeQuestion !== null && decider === 'CUSTOMER',
        wait_shipper_fee: feeQuestion !== null && decider !== 'CUSTOMER',
        request_address_change: d.source === 'CUSTOMER' && ['waiting_driver', 'accepted', 'location_confirmed'].includes(d.state) && d.pickedUpAtMs === null && (activeAddressChange === undefined || nowMs >= activeAddressChange.expiresAtMs),
        cancel_address_change: activeAddressChange !== undefined && activeAddressChange.status === 'PENDING' && nowMs < activeAddressChange.expiresAtMs,
      },
      // The points of the call as they were when it was made (snapshots): the map draws these; they say nothing about where anybody is NOW.
      pickup: { shop_name: d.shopName, phone: d.shopPhone, address_text: d.pickupAddressText, lat: d.pickupLat, lng: d.pickupLng },
      dropoff: d.dropoffLat === null || d.dropoffLng === null ? null : { lat: d.dropoffLat, lng: d.dropoffLng },
      created_at: iso(d.createdAtMs),
    };
  }

  /**
   * The view of a delivery for a Shipper who took it. While the assignment is ACTIVE the Shipper has the contacts and the map points; once it ended
   * (given back, completed, failed) the view is the LIMITED projection: no phone, no street address, no position of the drop-off.
   */
  async forShipper(context: TransactionContext, d: DeliveryRow, assignment: AssignmentRow, nowMs: number, withRoute = true): Promise<JsonObject> {
    const incident = await this.deliveries.findIncident(context, d.deliveryId);
    const agreement = await this.agreements.readByDelivery(context, d.deliveryId);
    let activeAddressChange = this.addressChanges ? await this.addressChanges.findActiveByDeliveryId(context, d.deliveryId) : undefined;
    if (activeAddressChange === undefined && d.orderId !== null && this.addressChanges) {
      activeAddressChange = await this.addressChanges.findActiveByOrderId(context, d.orderId);
    }
    let latestAddressChange = activeAddressChange ?? (this.addressChanges ? (await this.addressChanges.listByDeliveryId(context, d.deliveryId, 1))[0] : undefined);
    if (latestAddressChange === undefined && d.orderId !== null && this.addressChanges) {
      latestAddressChange = (await this.addressChanges.listByOrderId(context, d.orderId, 1))[0];
    }
    const active = assignment.status === 'ACTIVE' &&
      (await this.deliveries.findActiveAssignment(context, d.deliveryId))?.assignmentId === assignment.assignmentId;
    // P6-3: the road only while this Shipper HOLDS the delivery, the same condition under which the drop-off point is given (`active` below).
    const routeFields: Partial<RouteFields> = withRoute ? await routeFieldsOf(this.snapshots, context, d.routeSnapshotId, active, d.source !== 'DIRECT') : {};
    const running = active && RUNNING_STATES.includes(d.state);
    const before = d.state === 'accepted' || d.state === 'location_confirmed';
    return {
      delivery_id: d.deliveryId,
      code: d.code,
      display_code: d.displayCode ?? d.code,
      source: d.source,
      order_id: null,
      previous_delivery_id: null,
      state: active ? d.state : assignment.status === 'COMPLETED' ? 'completed' : assignment.status === 'FAILED' ? 'failed' : 'cancelled_by_merchant',
      // How THIS Shipper's part ended, so the history can say "Đã hủy nhận" rather than the delivery's own state.
      own_outcome: active ? null : assignment.status === 'CANCELLED_BY_SHIPPER' ? 'released' : assignment.status === 'RELEASED_BY_ADMIN' ? 'released_by_admin' : assignment.status === 'CANCELLED_BY_SHOP' ? 'cancelled_by_shop' : assignment.status === 'CANCELLED_BY_SYSTEM' && (assignment.endReason === FEE_NOT_AGREED_REASON || assignment.endReason === FEE_EXPIRED_REASON) ? 'fee_not_agreed' : assignment.status.toLowerCase(),
      version: d.version,
      // Additive (Owner-approved contract change): the commission THIS Shipper's assignment locked when they accepted it. 0 for a free-commission delivery.
      commission_vnd: Number(assignment.commissionVnd),
      pickup: { shop_name: d.shopName, phone: active ? d.shopPhone : null, address_text: active ? d.pickupAddressText : null, lat: active ? d.pickupLat : null, lng: active ? d.pickupLng : null },
      recipient: {
        name: d.recipientName,
        phone: active ? d.recipientPhone : null,
        address_text: active ? d.dropoffAddressText : null,
        lat: active ? d.dropoffLat : null,
        lng: active ? d.dropoffLng : null,
      },
      goods: {
        description: d.goodsDescription,
        value_vnd: d.goodsValueVnd,
        paid_vnd: d.paidVnd,
        cod_vnd: d.codVnd ?? 0,
        recipient_pays_vnd: d.source === 'CUSTOMER'
          ? (d.feePayer === 'RECIPIENT' || d.feePayer === 'CUSTOMER' ? (d.feeVnd !== null ? d.codVnd + d.feeVnd : null) : d.codVnd)
          : (d.feePayer === 'CUSTOMER' && d.feeVnd === null ? null : d.goodsValueVnd - d.paidVnd + (d.feePayer === 'CUSTOMER' && d.feeVnd !== null ? d.feeVnd : 0)),
      },
      fee: this.#fee(d, agreement, assignment.driverId),
      search: this.#search(d, nowMs),
      note: active ? d.note : null,
      assignment: {
        assignment_id: assignment.assignmentId,
        shipper: { name: '', phone: null, plate_number: null },
        accepted_at: iso(assignment.acceptedAtMs),
        picked_up_at: iso(assignment.pickedUpAtMs),
        destination_confirmed: assignment.destinationConfirmedAtMs !== null || d.feeVnd !== null,
      },
      ...routeFields,
      location: null,
      result: active ? null : { outcome: assignment.status === 'COMPLETED' ? 'completed' : assignment.status === 'FAILED' ? 'failed' : 'cancelled', at: iso(assignment.endedAtMs), reason: humanDeliveryReason(assignment.endReason), goods_condition: incident?.goodsCondition ?? null },
      incident: incident !== undefined && incident.assignmentId === assignment.assignmentId ? this.#incident(incident) : null,
      address_change_request: addressChangeView(latestAddressChange, nowMs, active),
      can: {
        release: active && shipperMayRelease(d.state),
        // Asked only when the fee really is empty and the Shipper is the one who may fill it (a never-priced call); never because a point or an amount is "null".
        confirm_fee: active && before && d.feeVnd === null && agreement?.feeMode !== 'AGREED',
        confirm_destination: active && before && d.feeVnd === null && agreement?.feeMode !== 'AGREED',
        // One step: the fee is settled, nothing else (no drop-off pin) is required to take the goods. A proposal still waiting for the payer is not settled.
        pickup: active && before && d.feeVnd !== null && !(agreement !== undefined && revisionIsPending(agreement)),
        // The Shipper who holds the delivery may still propose another fee until they pick the goods up (the payer answers; the pickup waits).
        propose_fee: active && before && agreement !== undefined && agreement.status === 'ACCEPTED' && agreement.revisionFeeVnd === null && !searchExpired(nowMs, d.searchExpiresAtMs),
        complete: running && d.state === 'delivering',
        // Kept as false so an older app never offers it: after pickup the Shipper only completes, or calls the shop.
        fail: false,
        decide_address_change: active && before && activeAddressChange !== undefined && activeAddressChange.status === 'PENDING' && nowMs < activeAddressChange.expiresAtMs,
      },
    };
  }

  async offerDropoffArea(context: TransactionContext, d: DeliveryRow, canViewContact: boolean): Promise<string | null> {
    if (canViewContact && d.dropoffAreaText !== null) return d.dropoffAreaText;
    if (d.dropoffLat === null || d.dropoffLng === null) return null;
    // With no contact permission, only a configured public area may be shown.
    return (await this.serviceAreas.resolve(context, d.dropoffLat, d.dropoffLng))?.name ?? null;
  }

  async offerPickupArea(context: TransactionContext, d: DeliveryRow): Promise<string | null> {
    // A shop publishes its address, so keep the existing coarse-area projection. A customer's pickup text is private input.
    if (d.source !== 'CUSTOMER') return dropoffAreaOf(d.pickupAddressText);
    if (d.pickupLat === null || d.pickupLng === null) return null;
    return (await this.serviceAreas.resolve(context, d.pickupLat, d.pickupLng))?.name ?? null;
  }

  /** One offer, with the delivery area projected according to the caller's current contact access. */
  async offer(context: TransactionContext, d: DeliveryRow, nowMs: number, decision: { eligible: boolean; reasons: readonly string[]; distanceToShopM: number | null }, driverId: string | null = null, canViewContact = false): Promise<JsonObject> {
    const agreement = await this.agreements.readByDelivery(context, d.deliveryId);
    // Whether this Shipper may propose another fee BEFORE taking it: the shop's agreed proposal still open, or a final fee that is theirs to take (a table fee included).
    const counterable = agreement !== undefined && driverId !== null && !searchExpired(nowMs, d.searchExpiresAtMs) && ((agreement.feeMode === 'AGREED' && agreement.status === 'PROPOSED') || (agreement.status === 'ACCEPTED' && feeAllowsAssignment(agreement, driverId)));
    const recipientPaysVnd = d.source === 'CUSTOMER'
      ? (d.feePayer === 'RECIPIENT' ? (d.feeVnd !== null ? d.codVnd + d.feeVnd : null) : d.codVnd)
      : (d.feePayer === 'CUSTOMER' && d.feeVnd === null ? null : d.goodsValueVnd - d.paidVnd + (d.feePayer === 'CUSTOMER' && d.feeVnd !== null ? d.feeVnd : 0));
    return {
      delivery_id: d.deliveryId,
      code: d.code,
      display_code: d.displayCode ?? d.code,
      shop: { name: d.source === 'CUSTOMER' ? (d.shopName || 'Khách gửi hàng') : d.shopName, area_text: await this.offerPickupArea(context, d) },
      distance_to_shop_m: decision.distanceToShopM,
      // Shop → drop-off route length in metres (null until a route exists). A number only: no coordinates, street address or phone.
      route_distance_m: d.routeDistanceM,
      dropoff_area_text: await this.offerDropoffArea(context, d, canViewContact),
      destination_known: d.dropoffLat !== null && d.dropoffLng !== null,
      goods_value_vnd: d.goodsValueVnd,
      unpaid_vnd: d.goodsValueVnd - d.paidVnd,
      cod_vnd: d.codVnd ?? 0,
      recipient_pays_vnd: recipientPaysVnd,
      fee_vnd: d.feeVnd,
      fee_status: feeStatusOf({ feeVnd: d.feeVnd, agreementStatus: agreement?.status ?? null }),
      fee_payer: d.feePayer,
      fee_decider: feeDeciderOf(d),
      source: d.source,
      search_expires_at: iso(d.searchExpiresAtMs),
      server_now: iso(nowMs),
      eligible: decision.eligible,
      reasons: [...decision.reasons],
      agreement: agreementView(agreement),
      fee_counter_allowed: counterable,
      negotiation: negotiationView(agreement, feeDeciderOf(d), driverId),
    };
  }

  /** The Admin's view. The contact is filled only when the caller was allowed to see it. */
  async forAdmin(context: TransactionContext, d: DeliveryRow, canContact: boolean, can: readonly string[], withRoute = false): Promise<JsonObject> {
    const nowMs = await freshClockMs(context);
    const assignments = await this.deliveries.listAssignments(context, d.deliveryId);
    const incident = await this.deliveries.findIncident(context, d.deliveryId);
    const agreement = await this.agreements.readByDelivery(context, d.deliveryId);
    const active = assignments.find((a) => a.status === 'ACTIVE');
    const assignmentViews: JsonObject[] = [];
    for (const assignment of assignments) {
      const shipper = await this.shipperOf(context, assignment.driverId);
      assignmentViews.push({
        assignment_id: assignment.assignmentId,
        shipper_name: shipper?.driver.fullName ?? '—',
        status: assignment.status,
        accepted_at: iso(assignment.acceptedAtMs),
        ended_at: iso(assignment.endedAtMs),
        end_reason: assignment.endReason,
        end_actor: assignment.endActor,
        shipper_driver_id: assignment.driverId,
      });
    }
    const shipper = active === undefined ? undefined : await this.shipperOf(context, active.driverId);
    const running = active !== undefined && RUNNING_STATES.includes(d.state);
    const location = running ? await this.#location(context, active.driverId) : null;
    const recall = await this.deliveries.findRecallOf(context, d.deliveryId);
    return {
      delivery_id: d.deliveryId,
      code: d.code,
      display_code: d.displayCode ?? d.code,
      source: d.source,
      order_id: d.orderId,
      previous_delivery_id: d.previousDeliveryId,
      state: d.state,
      version: d.version,
      shop: { shop_id: d.shopId, name: d.shopName },
      shipper: shipper === undefined ? null : { driver_id: shipper.driver.driverId, name: shipper.driver.fullName },
      recipient: { name: canContact ? d.recipientName : null, phone: canContact ? d.recipientPhone : null, address_text: canContact ? d.dropoffAddressText : null },
      goods: {
        description: d.goodsDescription,
        value_vnd: d.goodsValueVnd,
        paid_vnd: d.paidVnd,
        cod_vnd: d.codVnd ?? 0,
        recipient_pays_vnd: d.source === 'CUSTOMER'
          ? (d.feePayer === 'RECIPIENT' || d.feePayer === 'CUSTOMER' ? (d.feeVnd !== null ? d.codVnd + d.feeVnd : null) : d.codVnd)
          : (d.feePayer === 'CUSTOMER' && d.feeVnd === null ? null : d.goodsValueVnd - d.paidVnd + (d.feePayer === 'CUSTOMER' && d.feeVnd !== null ? d.feeVnd : 0)),
      },
      fee: { mode: d.feeMode, payer: d.feePayer, amount_vnd: d.feeVnd, status: feeStatusOf({ feeVnd: d.feeVnd, agreementStatus: agreement?.status ?? null }) },
      search: this.#search(d, nowMs),
      location,
      // Why there is no position, said apart so the Admin map never mistakes "not tracked" for "tracking failed" (M12-B): NO_SHIPPER / NOT_RUNNING (the delivery
      // is not on the way, so nothing is tracked) / NO_POSITION (running, but the Shipper's phone never sent one) / AVAILABLE (see `location.freshness`).
      location_state: active === undefined ? 'NO_SHIPPER' : !running ? 'NOT_RUNNING' : location === null ? 'NO_POSITION' : 'AVAILABLE',
      pickup: { address_text: d.pickupAddressText, lat: d.pickupLat, lng: d.pickupLng },
      dropoff: {
        area_text: d.dropoffAreaText,
        address_text: canContact ? d.dropoffAddressText : null,
        lat: canContact ? d.dropoffLat : null,
        lng: canContact ? d.dropoffLng : null,
        pinned: d.dropoffPinnedBy !== null,
      },
      links: {
        shop_id: d.shopId,
        shipper_driver_id: shipper === undefined ? null : shipper.driver.driverId,
        order_id: d.orderId,
        previous_delivery_id: d.previousDeliveryId,
        next_delivery: recall === undefined ? null : { delivery_id: recall.deliveryId, code: recall.code },
      },
      assignments: assignmentViews,
      // P6-3: only the Admin delivery detail asks for the route (withRoute). Other Admin readers, such as the complaint detail, get no route key and read no snapshot.
      // The road follows the same rule as the drop-off above (`canContact`), so the Admin scope is unchanged.
      ...(withRoute ? await routeFieldsOf(this.snapshots, context, d.routeSnapshotId, canContact, d.source !== 'DIRECT') : {}),
      timeline: (await this.deliveries.listEvents(context, d.deliveryId, 300)).map(eventView),
      incident:
        incident === undefined
          ? null
          : {
              incident_id: incident.incidentId,
              status: incident.status,
              custody: incident.custody,
              reason: incident.reasonNote ?? incident.reasonCode,
              opened_at: iso(incident.openedAtMs),
              closed_at: iso(incident.closedAtMs),
              m11_referred_at: iso(incident.m11ReferredAtMs),
            },
      policy: {
        search_radius_m: SHIPPER_SEARCH_RADIUS_M,
        commission_vnd: assignments[assignments.length - 1] === undefined ? null : Number(assignments[assignments.length - 1]?.commissionVnd),
        fee_policy_version_no: agreement?.basePolicyVersionNo ?? null,
      },
      can: [...can],
    };
  }

  async #location(context: TransactionContext, driverId: string): Promise<JsonObject | null> {
    const stored = await this.locations.find(context, driverId);
    if (stored === undefined) {
      return null;
    }
    // Issue #265: a Shipper who switched Online off no longer shares. The last point is history by its time, never drawn as live, whatever its age.
    const driver = await this.drivers.findById(context, driverId);
    const sharing = driver !== undefined && driver.acceptingDeliveries && driver.status === 'ACTIVE';
    const measured = freshnessOf(stored.ageSeconds, locationValid(stored.lat, stored.lng, stored.accuracyM));
    return {
      lat: stored.lat,
      lng: stored.lng,
      recorded_at: iso(stored.recordedAtMs),
      age_seconds: stored.ageSeconds,
      freshness: !sharing && measured === 'LIVE' ? 'STALE' : measured,
      sharing,
    };
  }
}
