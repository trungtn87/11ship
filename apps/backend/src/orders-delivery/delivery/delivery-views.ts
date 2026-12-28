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

const NEGOTIATING_STATUSES: readonly string[] = ['PROPOSED', 'COUNTERED', 'AWAITING_CUSTOMER'];

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

export function agreementView(agreement: Agreement | undefined): JsonObject | null {
  if (agreement === undefined || agreement.feeMode !== 'AGREED' || agreement.proposedFeeVnd === null || agreement.reasonCode === null) {
    return null;
  }
  return {
    state: agreement.status,
    proposed_vnd: agreement.proposedFeeVnd,
    counter_vnd: agreement.counterFeeVnd,
    ...(agreement.status === 'AWAITING_CUSTOMER' ? { pending_vnd: agreement.pendingFeeVnd } : {}),
    reason_code: agreement.reasonCode,
    reason_note: agreement.reasonNote,
    expires_at: new Date(agreement.expiresAtMs).toISOString(),
    answer_expires_at: agreement.answerExpiresAtMs === null ? null : new Date(agreement.answerExpiresAtMs).toISOString(),
  };
}

export function feeDeciderOf(d: Pick<DeliveryRow, 'source' | 'feePayer' | 'market'>): 'CUSTOMER' | 'SHOP' {
  if (d.market && d.feePayer === 'SENDER') return 'SHOP';
  if (d.source === 'CUSTOMER') {
    return 'CUSTOMER';
  }
  return d.source === 'ORDER' && (d.feePayer === 'CUSTOMER' || d.feePayer === 'RECIPIENT') ? 'CUSTOMER' : 'SHOP';
}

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
    can_decline: agreement.status === 'COUNTERED' || agreement.pendingSource === 'COUNTER',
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

export function withoutShipperContact(view: JsonObject): JsonObject {
  const mask = (value: unknown): unknown => (typeof value === 'object' && value !== null && !Array.isArray(value) ? { ...(value as JsonObject), phone: null, plate_number: null } : value);
  const assignment = view.assignment;
  return {
    ...view,
    shipper: mask(view.shipper),
    assignment: typeof assignment === 'object' && assignment !== null && !Array.isArray(assignment) ? { ...(assignment as JsonObject), shipper: mask((assignment as JsonObject).shipper) } : assignment,
  } as JsonObject;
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
      basis: d.routeDistanceM !== null ? 'ROUTE' : d.feeMode === 'STANDARD' && d.feeVnd !== null ? 'ESTIMATED_BAND' : null,
      decider: feeDeciderOf(d),
      agreement: agreementView(agreement),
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
          reason: incidentReasonText(incident.reasonCode, incident.reasonNote),
          opened_at: iso(incident.openedAtMs),
        };
  }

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
        shipper: { name: shipper?.driver.fullName ?? '—', phone: activeAssignment === undefined ? null : shipper?.phone ?? null, plate_number: activeAssignment === undefined ? null : shipper?.driver.plateNumber ?? null },
        accepted_at: iso(assignment.acceptedAtMs),
        picked_up_at: iso(assignment.pickedUpAtMs),
        destination_confirmed: assignment.destinationConfirmedAtMs !== null || d.feeVnd !== null,
      };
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
      order_source: d.orderSource ?? null,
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
        cancel_after_pickup: creatorMayCancelAfterPickup(d.state, d.source, 'SHOP'),
        recall: mayRecall(d.state, incident?.status === 'OPEN'),
        resolve_custody: incident?.status === 'OPEN',
        decide_fee: feeQuestionOpen && decider === 'SHOP',
        wait_customer_fee: feeQuestionOpen && decider === 'CUSTOMER',
        decide_address_change: !['accepted', 'location_confirmed', 'delivering', 'picked_up'].includes(d.state) && activeAddressChange !== undefined && activeAddressChange.status === 'PENDING' && nowMs < activeAddressChange.expiresAtMs,
      },
    };
    if (detail) {
      Object.assign(view, await routeFieldsOf(this.snapshots, context, d.routeSnapshotId, true, d.source !== 'DIRECT'));
      view.timeline = (await this.deliveries.listEvents(context, d.deliveryId, 200)).map(eventView);
      view.story = buildDeliveryStory(await this.storyOf(context, d, incident), 'shop').map((entry) => ({ at: entry.at, text: entry.text }));
    }
    return view;
  }

  async forCustomer(context: TransactionContext, d: DeliveryRow, nowMs: number, withRoute = true): Promise<JsonObject> {
    const activeAssignment = await this.deliveries.findActiveAssignment(context, d.deliveryId);
    const isRunning = activeAssignment !== undefined && RUNNING_STATES.includes(d.state);
    const earlyIncident = await this.deliveries.findIncident(context, d.deliveryId);
    const customerCustody = d.source === 'CUSTOMER' && d.state === 'cancelled_by_merchant' && earlyIncident?.status === 'OPEN' && earlyIncident.custody === 'SHIPPER';
    const contactOpen = isRunning || customerCustody;
    const assignment = isRunning
      ? activeAssignment
      : customerCustody && earlyIncident !== undefined
        ? await this.deliveries.findAssignment(context, earlyIncident.assignmentId)
      : (d.source === 'CUSTOMER' && (d.state === 'completed' || d.state === 'failed'))
        ? await this.deliveries.findExecutingAssignment(context, d.deliveryId)
        : undefined;
    const incident = earlyIncident;
    const agreement = await this.agreements.readByDelivery(context, d.deliveryId);
    let assignmentView: JsonObject | null = null;
    let shipper: JsonObject | null = null;
    let location: JsonObject | null = null;
    if (assignment !== undefined) {
      const identity = await this.shipperOf(context, assignment.driverId);
      shipper = {
        name: identity?.driver.fullName ?? '—',
        phone: contactOpen ? identity?.phone ?? null : null,
        plate_number: contactOpen ? identity?.driver.plateNumber ?? null : null,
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
      if (isRunning && (!d.market || d.pickedUpAtMs !== null) && d.pickupLat !== null && d.dropoffLat !== null) {
        location = await this.#location(context, assignment.driverId);
      }
    } else if (d.source === 'CUSTOMER' && BEFORE_PICKUP_STATES.includes(d.state) && !searchExpired(nowMs, d.searchExpiresAtMs) && agreement !== undefined && NEGOTIATING_STATUSES.includes(agreement.status) && (agreement.answerExpiresAtMs == null || nowMs < agreement.answerExpiresAtMs) && (agreement.revisionBy || agreement.counterBy || agreement.boundDriverId)) {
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
    if (d.market) feeView.distance_m = null;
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
    const routeFields: Partial<RouteFields> = withRoute && !d.market ? await routeFieldsOf(this.snapshots, context, d.routeSnapshotId, true, d.source !== 'DIRECT') : {};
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
        request_address_change: !d.market && d.source === 'CUSTOMER' && ['waiting_driver', 'accepted', 'location_confirmed'].includes(d.state) && d.pickedUpAtMs === null && (activeAddressChange === undefined || nowMs >= activeAddressChange.expiresAtMs),
        cancel_address_change: activeAddressChange !== undefined && activeAddressChange.status === 'PENDING' && nowMs < activeAddressChange.expiresAtMs,
      },
      pickup: d.market ? { shop_name: 'Người bán trên Chợ', phone: '', address_text: 'Điểm lấy của người bán', lat: null, lng: null } : { shop_name: d.shopName, phone: d.shopPhone, address_text: d.pickupAddressText, lat: d.pickupLat, lng: d.pickupLng },
      dropoff: d.dropoffLat === null || d.dropoffLng === null ? null : { lat: d.dropoffLat, lng: d.dropoffLng },
      created_at: iso(d.createdAtMs),
    };
  }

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
    const routeFields: Partial<RouteFields> = withRoute ? await routeFieldsOf(this.snapshots, context, d.routeSnapshotId, active, d.source !== 'DIRECT') : {};
    const running = active && RUNNING_STATES.includes(d.state);
    const custodyOpen = !active && incident !== undefined && incident.status === 'OPEN' && incident.custody === 'SHIPPER' && incident.assignmentId === assignment.assignmentId;
    const before = d.state === 'accepted' || d.state === 'location_confirmed';
    return {
      delivery_id: d.deliveryId,
      code: d.code,
      display_code: d.displayCode ?? d.code,
      source: d.source,
      order_source: d.orderSource ?? null,
      order_id: null,
      previous_delivery_id: null,
      state: active ? d.state : assignment.status === 'COMPLETED' ? 'completed' : assignment.status === 'FAILED' ? 'failed' : 'cancelled_by_merchant',
      own_outcome: active ? null : assignment.status === 'CANCELLED_BY_SHIPPER' ? 'released' : assignment.status === 'RELEASED_BY_ADMIN' ? 'released_by_admin' : assignment.status === 'CANCELLED_BY_SHOP' ? 'cancelled_by_shop' : assignment.status === 'CANCELLED_BY_SYSTEM' && (assignment.endReason === FEE_NOT_AGREED_REASON || assignment.endReason === FEE_EXPIRED_REASON) ? 'fee_not_agreed' : assignment.status.toLowerCase(),
      version: d.version,
      commission_vnd: Number(assignment.commissionVnd),
      pickup: { shop_name: d.shopName, phone: active || custodyOpen ? d.shopPhone : null, address_text: active || custodyOpen ? d.pickupAddressText : null, lat: active || custodyOpen ? d.pickupLat : null, lng: active || custodyOpen ? d.pickupLng : null },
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
        ...(d.market ? { advance_vnd: d.codVnd } : {}),
        cod_vnd: d.codVnd ?? 0,
        recipient_pays_vnd: d.source === 'CUSTOMER'
          ? (d.feePayer === 'RECIPIENT' || d.feePayer === 'CUSTOMER' ? (d.feeVnd !== null ? d.codVnd + d.feeVnd : null) : d.codVnd)
          : (d.feePayer === 'CUSTOMER' && d.feeVnd === null ? null : d.goodsValueVnd - d.paidVnd + (d.feePayer === 'CUSTOMER' && d.feeVnd !== null ? d.feeVnd : 0)),
      },
      fee: this.#fee(d, agreement, assignment.driverId),
      search: this.#search(d, nowMs),
      note: active ? d.note : null,
      dropoff_note: active ? d.dropoffNote : null,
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
        confirm_fee: active && before && d.feeVnd === null && agreement?.feeMode !== 'AGREED',
        confirm_destination: active && before && d.feeVnd === null && agreement?.feeMode !== 'AGREED',
        pickup: active && before && d.feeVnd !== null && !(agreement !== undefined && revisionIsPending(agreement)),
        propose_fee: active && before && agreement !== undefined && agreement.status === 'ACCEPTED' && agreement.revisionFeeVnd === null && !searchExpired(nowMs, d.searchExpiresAtMs),
        complete: running && d.state === 'delivering',
        fail: false,
        decide_address_change: active && before && activeAddressChange !== undefined && activeAddressChange.status === 'PENDING' && nowMs < activeAddressChange.expiresAtMs,
      },
    };
  }

  async offerDropoffArea(context: TransactionContext, d: DeliveryRow, canViewContact: boolean): Promise<string | null> {
    if (canViewContact && d.dropoffAreaText !== null) return d.dropoffAreaText;
    if (d.dropoffLat === null || d.dropoffLng === null) return null;
    return (await this.serviceAreas.resolve(context, d.dropoffLat, d.dropoffLng))?.name ?? null;
  }

  async offerPickupArea(context: TransactionContext, d: DeliveryRow): Promise<string | null> {
    if (d.source !== 'CUSTOMER') return dropoffAreaOf(d.pickupAddressText);
    if (d.pickupLat === null || d.pickupLng === null) return null;
    return (await this.serviceAreas.resolve(context, d.pickupLat, d.pickupLng))?.name ?? null;
  }

  async offer(context: TransactionContext, d: DeliveryRow, nowMs: number, decision: { eligible: boolean; reasons: readonly string[]; distanceToShopM: number | null }, driverId: string | null = null, canViewContact = false): Promise<JsonObject> {
    const agreement = await this.agreements.readByDelivery(context, d.deliveryId);
    const counterable = agreement !== undefined && driverId !== null && !searchExpired(nowMs, d.searchExpiresAtMs) && ((agreement.feeMode === 'AGREED' && agreement.status === 'PROPOSED') || (agreement.status === 'ACCEPTED' && feeAllowsAssignment(agreement, driverId)));
    const recipientPaysVnd = d.source === 'CUSTOMER'
      ? (d.feePayer === 'RECIPIENT' ? (d.feeVnd !== null ? d.codVnd + d.feeVnd : null) : d.codVnd)
      : (d.feePayer === 'CUSTOMER' && d.feeVnd === null ? null : d.goodsValueVnd - d.paidVnd + (d.feePayer === 'CUSTOMER' && d.feeVnd !== null ? d.feeVnd : 0));
    return {
      delivery_id: d.deliveryId,
      code: d.code,
      display_code: d.displayCode ?? d.code,
      version: d.version,
      shop: { name: d.source === 'CUSTOMER' ? (d.shopName || 'Khách gửi hàng') : d.shopName, area_text: await this.offerPickupArea(context, d) },
      distance_to_shop_m: decision.distanceToShopM,
      route_distance_m: d.routeDistanceM,
      dropoff_area_text: await this.offerDropoffArea(context, d, canViewContact),
      destination_known: d.dropoffLat !== null && d.dropoffLng !== null,
      goods_value_vnd: d.goodsValueVnd,
      unpaid_vnd: d.goodsValueVnd - d.paidVnd,
      cod_vnd: d.codVnd ?? 0,
      ...(d.market ? { advance_vnd: d.codVnd } : {}),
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
