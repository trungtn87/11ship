import { businessHoursRefreshMs } from '../../merchants/shop/business-hours-refresh';
import { randomUUID } from 'node:crypto';
import { Injectable, Optional } from '@nestjs/common';
import { CUSTOMER_ROLE } from '../../accounts/auth/auth-constants';
import { AuthPrincipal } from '../../accounts/auth/auth-principal';
import { UserRepository } from '../../accounts/auth/user-repository';
import { ClientActor, ClientSessionAuthority } from '../../accounts/client-auth/client-session-authority';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { CustomersService } from '../../accounts/customers/customers-service';
import { M14RouteClient, RouteLeg, RouteResult } from '../delivery/m14-route-client';
import { RouteSnapshotRepository, routeSnapshotMatchesLeg } from './route-snapshot-repository';
import { routeView } from './route-snapshot-view';
import { ShopSetupGate } from '../../merchants/shop-setup/shop-setup-gate';
import { IdempotencyExecutor, IdempotentOutcome, JsonObject } from '../../platform/idempotency/idempotency-executor';
import { freshClockMs } from '../../platform/idempotency/idempotency-repository';
import { MenuRepository, MenuItemRow } from '../../merchants/menu/menu-repository';
import { ShippingFeeAgreementService } from '../shipping-policy/shipping-fee-agreement-service';
import { MAX_FEE_VND } from '../shipping-policy/shipping-fee-policy';
import { ShopAvailabilityReader, ShopSnapshot } from '../../merchants/shop/shop-availability-reader';
import { ShopRepository } from '../../merchants/shop/shop-repository';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { CUSTOMER_CANCEL_UNSHIPPED_NOTE, DISPATCH_ESCALATION_AFTER_MS, IssueCode, MAX_LINE_QUANTITY, ORDER_OPERATIONS, ORDER_PLACEMENT_LIMITS, ORDER_SCOPE_TYPE } from './order-constants';
import { ZALO_ORDERING_ENABLED } from '../../admin/system-settings/system-settings-constants';
import { SystemSettingsReader } from '../../admin/system-settings/system-settings-reader';
import { OrderRecorder } from './order-recorder';
import { NewItem, OrderRepository, OrderRow } from './order-repository';
import { customerMayCancel, customerMayCancelUnshipped, mergeCartLines, newOrderCode, scheduleInWindow, totalOf } from './order-rules';
import { CancelInput, CartInput, CheckoutInput, CustomerEditInput, CustomerListQuery, LineInput, PlaceInput, ReorderInput } from './order-validation';
import { OrderViews } from './order-views';
import { AddressChangeRepository } from '../address-change/address-change-repository';

interface ResolvedLine {
  readonly itemId: string;
  readonly name: string | null;
  readonly note: string | null;
  readonly quantity: number;
  readonly priceVnd: number | null;
  readonly issue: IssueCode | null;
}

interface PreparedCheckout {
  readonly pickup: { readonly lat: number; readonly lng: number } | null;
  readonly point: { readonly lat: number; readonly lng: number } | null;
}

type CheckedAddress = { text: string; lat: number | null; lng: number | null; sourceId: string | null };

type QuoteReason = 'PICKUP_PIN_MISSING' | 'DROPOFF_PIN_MISSING' | 'ROUTE_UNAVAILABLE' | 'ROUTE_TIMEOUT' | 'POLICY_NOT_CONFIGURED' | 'OUT_OF_PRICE_RANGE';
interface CheckoutQuote { readonly status: 'PRICED' | 'UNAVAILABLE'; readonly distanceM: number | null; readonly feeVnd: number | null; readonly reason: QuoteReason | null; readonly policyVersion: number | null; readonly snapshot: string; readonly quotedAtMs: number;  readonly leg: RouteLeg | null }

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

@Injectable()
export class OrderCustomerService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly executor: IdempotencyExecutor,
    private readonly authority: ClientSessionAuthority,
    private readonly users: UserRepository,
    private readonly orders: OrderRepository,
    private readonly recorder: OrderRecorder,
    private readonly views: OrderViews,
    private readonly menu: MenuRepository,
    private readonly shopRepo: ShopRepository,
    private readonly shopReader: ShopAvailabilityReader,
    private readonly customers: CustomersService,
    private readonly agreements: ShippingFeeAgreementService,
    private readonly routes: M14RouteClient,
    private readonly snapshots: RouteSnapshotRepository,
    private readonly setupGate: ShopSetupGate,
    private readonly addressChanges?: AddressChangeRepository,
    @Optional() private readonly settings?: SystemSettingsReader,
  ) {}

  async #customer(context: TransactionContext, principal: AuthPrincipal, mode: 'update' | 'share'): Promise<ClientActor> {
    const actor = await this.authority.lock(context, principal, mode);
    if (actor.app !== 'FOOD' || !(await this.users.hasRole(context, actor.userId, CUSTOMER_ROLE))) {
      throw new AppError('ROLE_NOT_AVAILABLE');
    }
    return actor;
  }

  async #assertNotOwnShop(context: TransactionContext, shopId: string, userId: string): Promise<void> {
    if (await this.shopRepo.isOwnerOfShop(context, shopId, userId)) {
      throw new AppError('ORDER_OWN_SHOP');
    }
  }

  async #assertWithinPlacementLimits(context: TransactionContext, userId: string, scheduled: boolean): Promise<void> {
    const counts = await this.orders.placementCounts(context, userId, ORDER_PLACEMENT_LIMITS.windowMs);
    if (counts.recent >= ORDER_PLACEMENT_LIMITS.maxNewOrdersPerWindow) {
      throw new AppError('ORDER_RATE_LIMITED');
    }
    if (!scheduled && counts.open >= ORDER_PLACEMENT_LIMITS.maxOpenOrders) {
      throw new AppError('ORDER_OPEN_LIMIT_REACHED');
    }
  }

  #replay(principal: AuthPrincipal) {
    return {
      kind: 'sensitive' as const,
      authorize: async (context: TransactionContext, guard: JsonObject): Promise<true> => {
        if (!isCanonicalUuid(guard.user_id) || guard.user_id !== principal.userId) {
          throw new TechnicalError('internal', 'Invalid replay guard');
        }
        await this.#customer(context, principal, 'update');
        return true;
      },
    };
  }

  async readCart(principal: AuthPrincipal): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const actor = await this.#customer(context, principal, 'share');
      const cart = await this.orders.findCart(context, actor.userId);
      if (cart === undefined) {
        return { cart: null };
      }
      return { cart: await this.#cartView(context, cart.shopId, cart.lines, cart.note, cart.version) };
    });
  }

  async #cartView(context: TransactionContext, shopId: string, lines: readonly { itemId: string; quantity: number; note: string | null; name: string }[], note: string | null, version: number): Promise<JsonObject> {
    const snapshot = await this.shopReader.snapshotOfShop(context, shopId);
    const gate = snapshot === undefined ? undefined : await this.setupGate.evaluate(context, snapshot);
    const dishes = new Map((await this.menu.listPublicItems(context, shopId)).map((d) => [d.itemId, d]));
    const out: JsonObject[] = [];
    let total = 0;
    const baseQuote = await this.agreements.estimate(context, 0);
    for (const line of lines) {
      const dish = gate?.publicVisible === true ? dishes.get(line.itemId) : undefined;
      if (dish !== undefined) {
        total += dish.priceVnd * line.quantity;
      }
      out.push({
        item_id: line.itemId,
        name: dish?.name ?? line.name,
        price_vnd: dish?.priceVnd ?? null,
        quantity: line.quantity,
        note: line.note,
        available: dish !== undefined,
        issue: dish === undefined ? 'ITEM_UNAVAILABLE' : null,
      });
    }
    return {
      next_refresh_ms: snapshot === undefined ? null : businessHoursRefreshMs(snapshot.hours, snapshot.availability.evaluatedAt),
      shop: { shop_id: shopId, name: snapshot?.name ?? null, online: gate?.acceptsOrders === true, reason: snapshot === undefined || gate === undefined ? 'SHOP_NOT_FOUND' : snapshot.status === 'ACTIVE' ? gate.availability.reason : 'SHOP_DISABLED' },
      lines: out,
      note,
      items_total_vnd: total,
      fee_estimate_vnd: baseQuote.status === 'PRICED' ? baseQuote.feeVnd : null,
      version,
    };
  }

  async replaceCart(principal: AuthPrincipal, input: CartInput): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const actor = await this.#customer(context, principal, 'update');
      await this.#assertNotOwnShop(context, input.shopId, actor.userId);
      const snapshot = await this.shopReader.snapshotOfShop(context, input.shopId);
      if (snapshot === undefined || snapshot.status !== 'ACTIVE' || !(await this.setupGate.evaluate(context, snapshot)).publicVisible) {
        throw new AppError('ORDER_SHOP_NOT_OPEN');
      }
      const merged = this.#merge(input.lines);
      const dishes = new Map((await this.menu.listPublicItems(context, input.shopId)).map((d) => [d.itemId, d]));
      const stored = merged.map((line) => {
        const dish = dishes.get(line.itemId);
        if (dish === undefined) {
          throw new AppError('ORDER_CART_CHANGED');
        }
        return { itemId: line.itemId, quantity: line.quantity, note: line.note, name: dish.name };
      });
      const row = await this.orders.upsertCart(context, actor.userId, input.shopId, stored, input.note);
      return { cart: await this.#cartView(context, row.shopId, row.lines, row.note, row.version) };
    });
  }

  async clearCart(principal: AuthPrincipal): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const actor = await this.#customer(context, principal, 'update');
      await this.orders.deleteCart(context, actor.userId);
      return { cart: null };
    });
  }

  #merge(lines: readonly LineInput[]) {
    const merged = mergeCartLines(lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity, note: l.note })));
    if (merged.some((l) => l.quantity > MAX_LINE_QUANTITY)) {
      throw new AppError('ORDER_INPUT_INVALID');
    }
    return merged;
  }

  async #prepare(principal: AuthPrincipal, input: CheckoutInput, publicOnly = false): Promise<PreparedCheckout> {
    return this.transactions.withTransaction(async (context) => {
      const actor = await this.#customer(context, principal, 'share');
      if (publicOnly) {
        await this.#assertNotOwnShop(context, input.shopId, actor.userId);
      }
      const snapshot = await this.shopReader.snapshotOfShop(context, input.shopId);
      if (publicOnly && (snapshot === undefined || !(await this.setupGate.evaluate(context, snapshot)).publicVisible)) {
        return { pickup: null, point: null };
      }
      let point: { lat: number; lng: number } | null = null;
      if (input.address.addressId !== null) {
        const found = await this.customers.findAddressForOrder(context, actor.userId, input.address.addressId);
        point = found?.latitude != null && found.longitude != null ? { lat: found.latitude, lng: found.longitude } : null;
      } else if (input.address.lat !== null && input.address.lng !== null) {
        point = { lat: input.address.lat, lng: input.address.lng };
      }
      const pickup = snapshot?.pickupLat != null && snapshot.pickupLng != null ? { lat: snapshot.pickupLat, lng: snapshot.pickupLng } : null;
      return { pickup, point };
    });
  }

  async #route(prepared: PreparedCheckout): Promise<RouteResult | null> {
    return prepared.pickup === null || prepared.point === null ? null : this.routes.routeResult(prepared.pickup, prepared.point);
  }

  async preview(principal: AuthPrincipal, input: CheckoutInput): Promise<JsonObject> {
    const prepared = await this.#prepare(principal, input, true);
    const leg = await this.#route(prepared);
    return this.transactions.withTransaction(async (context) => {
      const actor = await this.#customer(context, principal, 'share');
      const checked = await this.#check(context, actor, input, null, false);
      const estimate = await this.#estimate(context, checked.shop, checked.address, prepared, leg);
      const routeSnapshotId = estimate.leg === null ? null : await this.snapshots.create(context, estimate.leg);
      const quoteRoute = routeSnapshotId === null ? null : routeView(await this.snapshots.read(context, routeSnapshotId), true);
      const lines = checked.lines.map((l) => ({ item_id: l.itemId, name: l.name, note: l.note, quantity: l.quantity, unit_price_vnd: l.priceVnd, issue: l.issue }));
      const total = totalOf(checked.lines.filter((l) => l.priceVnd !== null).map((l) => ({ unitPriceVnd: l.priceVnd as number, quantity: l.quantity })));
      const proposedFee = this.#proposedFee(estimate.feeVnd, input.tipVnd);
      return {
        next_refresh_ms: checked.shop === undefined ? null : businessHoursRefreshMs(checked.shop.hours, checked.shop.availability.evaluatedAt),
        ok: checked.blockers.length === 0 && checked.lines.every((l) => l.issue === null),
        blockers: checked.blockers,
        shop: { shop_id: input.shopId, name: checked.shop?.name ?? null, online: checked.shop?.status === 'ACTIVE' && checked.shop.availability.online },
        lines,
        items_total_vnd: total,
        fee: this.#quoteView(estimate, routeSnapshotId, { withRoute: true, route: quoteRoute }),
        tip_vnd: input.tipVnd,
        expected_total_vnd: proposedFee === null ? null : total + proposedFee,
        server_now: iso(await freshClockMs(context)),
      };
    });
  }

  async #estimate(context: TransactionContext, shop: ShopSnapshot | undefined, address: CheckedAddress | null, prepared: PreparedCheckout, route: RouteResult | null): Promise<CheckoutQuote> {
    const quotedAtMs = await freshClockMs(context);
    const currentPickup = shop?.pickupLat != null && shop.pickupLng != null ? { lat: shop.pickupLat, lng: shop.pickupLng } : null;
    const currentPoint = address?.lat != null && address.lng != null ? { lat: address.lat, lng: address.lng } : null;
    const snapshot = `${currentPickup?.lat ?? 'x'},${currentPickup?.lng ?? 'x'}>${currentPoint?.lat ?? 'x'},${currentPoint?.lng ?? 'x'}`;
    const unavailable = (reason: QuoteReason | null, distanceM: number | null = null, policyVersion: number | null = null, leg: RouteLeg | null = null): CheckoutQuote => ({ status: 'UNAVAILABLE', distanceM, feeVnd: null, reason, policyVersion, snapshot, quotedAtMs, leg });
    if (currentPickup === null) return unavailable('PICKUP_PIN_MISSING');
    if (currentPoint === null) return unavailable('DROPOFF_PIN_MISSING');
    if (!this.#samePoint(prepared.pickup, currentPickup) || !this.#samePoint(prepared.point, currentPoint)) return unavailable(null);
    if (route === null || route.status === 'UNAVAILABLE') return unavailable(route?.reason === 'ROUTE_TIMEOUT' ? 'ROUTE_TIMEOUT' : 'ROUTE_UNAVAILABLE');
    const quote = await this.agreements.estimate(context, route.leg.distanceM);
    if (quote.status === 'PRICED') return { status: 'PRICED', feeVnd: quote.feeVnd, distanceM: route.leg.distanceM, reason: null, policyVersion: quote.policyVersionNo, snapshot, quotedAtMs, leg: route.leg };
    return unavailable(quote.reason === 'POLICY_NOT_CONFIGURED' ? 'POLICY_NOT_CONFIGURED' : quote.reason === 'OUT_OF_PRICE_RANGE' ? 'OUT_OF_PRICE_RANGE' : 'ROUTE_UNAVAILABLE', route.leg.distanceM, null, route.leg);
  }

  async #snapshotForPlace(context: TransactionContext, seenId: string | null, leg: RouteLeg | null): Promise<string | null> {
    if (leg === null) {
      if (seenId !== null) throw new AppError('ORDER_QUOTE_CHANGED');
      return null;
    }
    if (seenId === null) return this.snapshots.create(context, leg);
    const row = await this.snapshots.find(context, seenId);
    if (row === undefined || !routeSnapshotMatchesLeg(row, leg)) throw new AppError('ORDER_QUOTE_CHANGED');
    return seenId;
  }

  #samePoint(left: { readonly lat: number; readonly lng: number } | null, right: { readonly lat: number; readonly lng: number } | null): boolean {
    return left !== null && right !== null && left.lat === right.lat && left.lng === right.lng;
  }

  #quoteView(q: CheckoutQuote, routeSnapshotId: string | null, road: { readonly withRoute: boolean; readonly route: JsonObject | null }): JsonObject {
    const base: JsonObject = { status: q.status, distance_m: q.distanceM, fee_vnd: q.feeVnd, estimate_vnd: q.feeVnd, reason: q.reason, version: q.policyVersion, policy_version: q.policyVersion, snapshot: q.snapshot, route_snapshot_id: routeSnapshotId, quoted_at: iso(q.quotedAtMs) };
    return road.withRoute ? { ...base, route: road.route } : base;
  }

  #proposedFee(baseFeeVnd: number | null, tipVnd: number): number | null {
    if (baseFeeVnd === null) {
      if (tipVnd !== 0) throw new AppError('ORDER_INPUT_INVALID');
      return null;
    }
    const total = baseFeeVnd + tipVnd;
    if (!Number.isSafeInteger(total) || total > MAX_FEE_VND) throw new AppError('ORDER_INPUT_INVALID');
    return total;
  }

  async #check(
    context: TransactionContext,
    actor: ClientActor,
    input: CheckoutInput,
    expected: ReadonlyMap<string, number> | null,
    lockAddress: boolean,
  ): Promise<{ shop: ShopSnapshot | undefined; lines: ResolvedLine[]; blockers: string[]; address: CheckedAddress | null }> {
    const blockers: string[] = [];
    const nowMs = await freshClockMs(context);
    const shop = await this.shopReader.snapshotOfShop(context, input.shopId);
    const gate = shop === undefined ? undefined : await this.setupGate.evaluate(context, shop);
    const publicVisible = shop?.status === 'ACTIVE' && gate?.publicVisible === true;
    if (shop === undefined || gate === undefined || !publicVisible) {
      blockers.push('SHOP_NOT_OPEN');
    } else if (input.scheduledForMs === null) {
      if (!gate.availability.online) {
        blockers.push('SHOP_NOT_OPEN');
      }
    } else {
      const window = scheduleInWindow(input.scheduledForMs, nowMs);
      const at = window === 'OK' ? await this.shopReader.snapshotOfShopAt(context, input.shopId, input.scheduledForMs) : undefined;
      if (window !== 'OK') {
        blockers.push(window === 'TOO_SOON' ? 'SCHEDULE_TOO_SOON' : 'SCHEDULE_TOO_FAR');
      } else if (at === undefined || !at.availability.online) {
        blockers.push('SCHEDULE_OUTSIDE_HOURS');
      }
    }
    const merged = this.#merge(input.lines);
    const dishes: MenuItemRow[] = shop === undefined || (!lockAddress && !publicVisible) ? [] : await this.menu.lockItemsShared(context, input.shopId, [...new Set(merged.map((l) => l.itemId))]);
    const byId = new Map(dishes.map((d) => [d.itemId, d]));
    const lines: ResolvedLine[] = merged.map((line) => {
      const dish = byId.get(line.itemId);
      if (dish === undefined || dish.status !== 'VISIBLE') {
        return { itemId: line.itemId, name: lockAddress ? dish?.name ?? null : null, note: line.note, quantity: line.quantity, priceVnd: null, issue: 'ITEM_UNAVAILABLE' };
      }
      const seen = expected?.get(line.itemId);
      return { itemId: line.itemId, name: dish.name, note: line.note, quantity: line.quantity, priceVnd: dish.priceVnd, issue: seen !== undefined && seen !== dish.priceVnd ? 'ITEM_PRICE_CHANGED' : null };
    });
    let address: CheckedAddress | null = null;
    if (input.address.addressId !== null) {
      const found = lockAddress
        ? await this.customers.lockAddressForOrder(context, actor.userId, input.address.addressId)
        : await this.customers.findAddressForOrder(context, actor.userId, input.address.addressId);
      if (found === undefined) {
        blockers.push('ADDRESS_NOT_FOUND');
      } else {
        address = { text: found.addressDescription, lat: found.latitude, lng: found.longitude, sourceId: found.id };
      }
    } else if (input.address.addressText !== null) {
      address = { text: input.address.addressText, lat: input.address.lat, lng: input.address.lng, sourceId: null };
    }
    return { shop: lockAddress || publicVisible ? shop : undefined, lines, blockers, address };
  }

  async place(principal: AuthPrincipal, input: PlaceInput, key: string | readonly string[] | undefined, requestId: string): Promise<IdempotentOutcome> {
    const prepared = await this.#prepare(principal, input);
    const leg = await this.#route(prepared);
    return this.executor.execute(
      {
        scopeType: ORDER_SCOPE_TYPE,
        scopeId: principal.userId,
        operationId: ORDER_OPERATIONS.place,
        idempotencyKey: key,
        logicalRequest: {
          client_ref: input.clientRef,
          shop_id: input.shopId,
          lines: input.lines.map((l) => ({ item_id: l.itemId, quantity: l.quantity, note: l.note, price: l.expectedPriceVnd })),
          items_total_vnd: input.expectedItemsTotalVnd,
          tip_vnd: input.tipVnd,
          expected_quote: input.expectedQuote,
          note: input.note,
          delivery_note: input.deliveryNote,
          recipient_name: input.recipientName,
          recipient_phone: input.recipientPhone,
          address_id: input.address.addressId,
          address_text: input.address.addressText,
          lat: input.address.lat,
          lng: input.address.lng,
          scheduled_for: iso(input.scheduledForMs),
        },
        replay: this.#replay(principal),
      },
      async (context) => {
        const actor = await this.#customer(context, principal, 'update');
        const existing = await this.orders.findByClientRef(context, actor.userId, input.clientRef);
        if (existing !== undefined) {
          return { status: 200, replayGuard: { user_id: actor.userId }, payload: await this.views.forCustomer(context, existing, true) };
        }
        if (principal.authMethod === 'ZALO_MINIAPP' && (this.settings === undefined || !(await this.settings.isEnabledIn(context, ZALO_ORDERING_ENABLED)))) {
          throw new AppError('ZALO_ORDERING_DISABLED');
        }
        await this.authority.assertNewWorkAllowed(context, actor);
        await this.#assertNotOwnShop(context, input.shopId, actor.userId);
        await this.#assertWithinPlacementLimits(context, actor.userId, input.scheduledForMs !== null);
        const lockedShop = await this.shopRepo.lockShopShared(context, input.shopId);
        if (lockedShop === undefined) {
          throw new AppError('ORDER_SHOP_NOT_OPEN');
        }
        const expected = new Map<string, number>();
        for (const line of input.lines) {
          if (line.expectedPriceVnd !== null) {
            expected.set(line.itemId, line.expectedPriceVnd);
          }
        }
        const checked = await this.#check(context, actor, input, expected, true);
        if (checked.lines.some((l) => l.issue !== null)) {
          throw new AppError('ORDER_CART_CHANGED');
        }
        for (const blocker of checked.blockers) {
          if (blocker === 'SHOP_NOT_OPEN') throw new AppError('ORDER_SHOP_NOT_OPEN');
          if (blocker === 'ADDRESS_NOT_FOUND') throw new AppError('ORDER_ADDRESS_INVALID');
          throw new AppError('ORDER_SCHEDULE_INVALID');
        }
        const shop = checked.shop as ShopSnapshot;
        if (checked.address === null) {
          throw new AppError('ORDER_ADDRESS_INVALID');
        }
        if (input.expectedQuote === null || !input.expectedQuote.complete) {
          throw new AppError('ORDER_QUOTE_REQUIRED');
        }
        const priced = checked.lines.map((l) => ({ ...l, priceVnd: l.priceVnd as number }));
        const total = totalOf(priced.map((l) => ({ unitPriceVnd: l.priceVnd, quantity: l.quantity })));
        if (total !== input.expectedItemsTotalVnd) {
          throw new AppError('ORDER_CART_CHANGED');
        }
        const currentPickup = shop.pickupLat != null && shop.pickupLng != null ? { lat: shop.pickupLat, lng: shop.pickupLng } : null;
        const currentPoint = checked.address.lat != null && checked.address.lng != null ? { lat: checked.address.lat, lng: checked.address.lng } : null;
        if (
          ((prepared.pickup !== null || currentPickup !== null) && !this.#samePoint(prepared.pickup, currentPickup)) ||
          ((prepared.point !== null || currentPoint !== null) && !this.#samePoint(prepared.point, currentPoint))
        ) {
          throw new AppError('ORDER_QUOTE_CHANGED');
        }
        const estimate = await this.#estimate(context, shop, checked.address, prepared, leg);
        if (input.expectedQuote.status !== estimate.status || input.expectedQuote.distanceM !== estimate.distanceM || input.expectedQuote.feeVnd !== estimate.feeVnd || input.expectedQuote.reason !== estimate.reason || input.expectedQuote.policyVersion !== estimate.policyVersion || input.expectedQuote.snapshot !== estimate.snapshot) {
          throw new AppError('ORDER_QUOTE_CHANGED');
        }
        const routeSnapshotId = await this.#snapshotForPlace(context, input.expectedQuote.routeSnapshotId, estimate.leg);
        const proposedFee = this.#proposedFee(estimate.feeVnd, input.tipVnd);
        const items: NewItem[] = priced.map((l, index) => ({ lineId: randomUUID(), lineNo: index + 1, menuItemId: l.itemId, name: l.name as string, note: l.note, unitPriceVnd: l.priceVnd, quantity: l.quantity }));
        const orderId = randomUUID();
        let inserted = false;
        for (let attempt = 0; attempt < 6 && !inserted; attempt += 1) {
          inserted = await this.orders.insert(
            context,
            {
              orderId,
              source: principal.authMethod === 'ZALO_MINIAPP' ? 'ZALO' : 'APP',
              code: newOrderCode(),
              clientRef: input.clientRef,
              customerUserId: actor.userId,
              shopId: shop.shopId,
              shopName: shop.name,
              shopPhone: shop.contactPhoneNormalized,
              shopAddressText: shop.addressText,
              recipientName: input.recipientName,
              recipientPhone: input.recipientPhone,
              addressText: checked.address.text,
              addressLat: checked.address.lat,
              addressLng: checked.address.lng,
              sourceAddressId: checked.address.sourceId,
              note: input.note,
              deliveryNote: input.deliveryNote,
              scheduledForMs: input.scheduledForMs,
              itemsTotalVnd: total,
              feeEstimateVnd: proposedFee,
              feeEstimateDistanceM: estimate.distanceM,
              routeSnapshotId,
            },
            items,
          );
        }
        if (!inserted) {
          throw new TechnicalError('internal', 'Could not allocate an order code');
        }
        let order = await this.#reread(context, orderId);
        if (principal.authMethod !== 'ZALO_MINIAPP') {
          const cart = await this.orders.findCart(context, actor.userId);
          if (cart?.shopId === input.shopId) {
            await this.orders.deleteCart(context, actor.userId);
          }
        }
        await this.recorder.record(context, {
          order,
          type: 'placed',
          actorType: 'CUSTOMER',
          actorId: actor.userId,
          operation: ORDER_OPERATIONS.place,
          requestId,
          details: {
            items: items.map((i) => ({ name: i.name, quantity: i.quantity, unit_price_vnd: i.unitPriceVnd, note: i.note })),
            items_total_vnd: total,
            quote_fee_vnd: estimate.feeVnd,
            tip_vnd: input.tipVnd,
            quote_reason: estimate.status === 'UNAVAILABLE' ? estimate.reason : null,
          },
          metadata: { scheduled: input.scheduledForMs !== null },
        });
        order = await this.#reread(context, orderId);
        return { status: 201, replayGuard: { user_id: actor.userId }, payload: await this.views.forCustomer(context, order, true) };
      },
    );
  }

  async lookup(principal: AuthPrincipal, clientRef: string): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const actor = await this.#customer(context, principal, 'share');
      const order = await this.orders.findByClientRef(context, actor.userId, clientRef);
      if (order === undefined) {
        throw new AppError('ORDER_NOT_FOUND');
      }
      return this.views.forCustomer(context, order, true);
    });
  }

  async list(principal: AuthPrincipal, query: CustomerListQuery): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const actor = await this.#customer(context, principal, 'share');
      const nowMs = await freshClockMs(context);
      const rows = await this.orders.listForCustomer(context, actor.userId, query.scope, query.limit, query.offset);
      return { orders: rows.map((row) => this.views.summary(row, false, nowMs)), limit: query.limit, offset: query.offset };
    });
  }

  async read(principal: AuthPrincipal, orderId: string): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const actor = await this.#customer(context, principal, 'share');
      const order = await this.orders.findOfCustomer(context, orderId, actor.userId);
      if (order === undefined) {
        throw new AppError('ORDER_NOT_FOUND');
      }
      return this.views.forCustomer(context, order, true);
    });
  }

  async cancel(principal: AuthPrincipal, orderId: string, input: CancelInput, key: string | readonly string[] | undefined, requestId: string): Promise<IdempotentOutcome> {
    return this.executor.execute(
      {
        scopeType: ORDER_SCOPE_TYPE,
        scopeId: principal.userId,
        operationId: ORDER_OPERATIONS.customerCancel,
        idempotencyKey: key,
        logicalRequest: { order_id: orderId, expected_version: input.expectedVersion, reason: input.reason },
        replay: this.#replay(principal),
      },
      async (context) => {
        const actor = await this.#customer(context, principal, 'update');
        const locked = await this.orders.lockById(context, orderId);
        if (locked === undefined || locked.customerUserId !== actor.userId) {
          throw new AppError('ORDER_NOT_FOUND');
        }
        if (locked.version !== input.expectedVersion) {
          throw new AppError('VERSION_CONFLICT');
        }
        const unshipped = !customerMayCancel(locked.status) && customerMayCancelUnshipped(locked.status, await this.orders.awaitingDispatchOver(context, locked.orderId, DISPATCH_ESCALATION_AFTER_MS));
        if (!customerMayCancel(locked.status) && !unshipped) {
          throw new AppError('ORDER_STATE_CONFLICT');
        }
        const after = await this.#update(context, locked, { status: 'CANCELLED_BY_CUSTOMER', endedNow: 'CUSTOMER', endReason: unshipped ? (input.reason ?? CUSTOMER_CANCEL_UNSHIPPED_NOTE) : input.reason });
        await this.recorder.record(context, { order: after, type: 'cancelled_by_customer', actorType: 'CUSTOMER', actorId: actor.userId, note: unshipped ? CUSTOMER_CANCEL_UNSHIPPED_NOTE : input.reason, operation: ORDER_OPERATIONS.customerCancel, requestId, cancelUnshipped: unshipped });
        if (unshipped) {
          await this.addressChanges?.expirePendingForDelivery(context, null, after.orderId, 'Khách đã hủy đơn');
        }
        return { status: 200, replayGuard: { user_id: actor.userId }, payload: await this.views.forCustomer(context, after, true) };
      },
    );
  }

  async editMenu(principal: AuthPrincipal, orderId: string): Promise<JsonObject> {
    return this.transactions.withTransaction(async (context) => {
      const actor = await this.#customer(context, principal, 'share');
      const order = await this.orders.findById(context, orderId);
      if (order === undefined || order.customerUserId !== actor.userId) {
        throw new AppError('ORDER_NOT_FOUND');
      }
      if (order.status !== 'PENDING_CONFIRMATION') {
        throw new AppError('ORDER_EDIT_LOCKED');
      }
      const dishes = await this.menu.listPublicItems(context, order.shopId);
      return { items: dishes.map((d) => ({ item_id: d.itemId, name: d.name, price_vnd: d.priceVnd })) };
    });
  }

  async edit(principal: AuthPrincipal, orderId: string, input: CustomerEditInput, key: string | readonly string[] | undefined, requestId: string): Promise<IdempotentOutcome> {
    const target = await this.transactions.withTransaction(async (context) => {
      const actor = await this.#customer(context, principal, 'share');
      const order = await this.orders.findById(context, orderId);
      if (order === undefined || order.customerUserId !== actor.userId) {
        throw new AppError('ORDER_NOT_FOUND');
      }
      return order;
    });
    const checkout: CheckoutInput = { ...input, shopId: target.shopId, scheduledForMs: null };
    const prepared = await this.#prepare(principal, checkout);
    const leg = await this.#route(prepared);
    return this.executor.execute(
      {
        scopeType: ORDER_SCOPE_TYPE,
        scopeId: principal.userId,
        operationId: ORDER_OPERATIONS.customerEdit,
        idempotencyKey: key,
        logicalRequest: {
          order_id: orderId,
          expected_version: input.expectedVersion,
          lines: input.lines.map((l) => ({ item_id: l.itemId, quantity: l.quantity, note: l.note, price: l.expectedPriceVnd })),
          items_total_vnd: input.expectedItemsTotalVnd,
          tip_vnd: input.tipVnd,
          expected_quote: input.expectedQuote,
          note: input.note,
          delivery_note: input.deliveryNote,
          recipient_name: input.recipientName,
          recipient_phone: input.recipientPhone,
          address_id: input.address.addressId,
          address_text: input.address.addressText,
          lat: input.address.lat,
          lng: input.address.lng,
        },
        replay: this.#replay(principal),
      },
      async (context) => {
        const actor = await this.#customer(context, principal, 'update');
        const locked = await this.orders.lockById(context, orderId);
        if (locked === undefined || locked.customerUserId !== actor.userId) {
          throw new AppError('ORDER_NOT_FOUND');
        }
        await this.#assertNotOwnShop(context, locked.shopId, actor.userId);
        if (locked.status !== 'PENDING_CONFIRMATION') {
          throw new AppError('ORDER_EDIT_LOCKED');
        }
        if (locked.version !== input.expectedVersion) {
          throw new AppError('VERSION_CONFLICT');
        }
        const lockedShop = await this.shopRepo.lockShopShared(context, locked.shopId);
        if (lockedShop === undefined) {
          throw new AppError('ORDER_SHOP_NOT_OPEN');
        }
        const expected = new Map<string, number>();
        for (const line of input.lines) {
          if (line.expectedPriceVnd !== null) {
            expected.set(line.itemId, line.expectedPriceVnd);
          }
        }
        const checked = await this.#check(context, actor, { ...checkout, shopId: locked.shopId }, expected, true);
        if (checked.shop === undefined) {
          throw new AppError('ORDER_SHOP_NOT_OPEN');
        }
        if (checked.blockers.includes('ADDRESS_NOT_FOUND') || checked.address === null) {
          throw new AppError('ORDER_ADDRESS_INVALID');
        }
        if (checked.lines.some((l) => l.issue !== null)) {
          throw new AppError('ORDER_CART_CHANGED');
        }
        if (input.expectedQuote === null || !input.expectedQuote.complete) {
          throw new AppError('ORDER_QUOTE_REQUIRED');
        }
        const priced = checked.lines.map((l) => ({ ...l, priceVnd: l.priceVnd as number }));
        const total = totalOf(priced.map((l) => ({ unitPriceVnd: l.priceVnd, quantity: l.quantity })));
        if (total !== input.expectedItemsTotalVnd) {
          throw new AppError('ORDER_CART_CHANGED');
        }
        const shop = checked.shop;
        const currentPickup = shop.pickupLat != null && shop.pickupLng != null ? { lat: shop.pickupLat, lng: shop.pickupLng } : null;
        const currentPoint = checked.address.lat != null && checked.address.lng != null ? { lat: checked.address.lat, lng: checked.address.lng } : null;
        if (
          ((prepared.pickup !== null || currentPickup !== null) && !this.#samePoint(prepared.pickup, currentPickup)) ||
          ((prepared.point !== null || currentPoint !== null) && !this.#samePoint(prepared.point, currentPoint))
        ) {
          throw new AppError('ORDER_QUOTE_CHANGED');
        }
        const estimate = await this.#estimate(context, shop, checked.address, prepared, leg);
        if (input.expectedQuote.status !== estimate.status || input.expectedQuote.distanceM !== estimate.distanceM || input.expectedQuote.feeVnd !== estimate.feeVnd || input.expectedQuote.reason !== estimate.reason || input.expectedQuote.snapshot !== estimate.snapshot) {
          throw new AppError('ORDER_QUOTE_CHANGED');
        }
        const routeSnapshotId = await this.#snapshotForPlace(context, input.expectedQuote.routeSnapshotId, estimate.leg);
        const proposedFee = this.#proposedFee(estimate.feeVnd, input.tipVnd);
        const before = await this.orders.listItems(context, orderId);
        const base = await this.orders.maxLineNo(context, orderId);
        const items: NewItem[] = priced.map((l, index) => ({ lineId: randomUUID(), lineNo: base + index + 1, menuItemId: l.itemId, name: l.name as string, note: l.note, unitPriceVnd: l.priceVnd, quantity: l.quantity }));
        await this.orders.supersedeLines(context, orderId);
        await this.orders.addLines(context, orderId, items);
        const after = await this.orders.customerEdit(context, orderId, locked.version, {
          recipientName: input.recipientName,
          recipientPhone: input.recipientPhone,
          addressText: checked.address.text,
          addressLat: checked.address.lat,
          addressLng: checked.address.lng,
          sourceAddressId: checked.address.sourceId,
          note: input.note,
          deliveryNote: input.deliveryNote,
          itemsTotalVnd: total,
          feeEstimateVnd: proposedFee,
          feeEstimateDistanceM: estimate.distanceM,
          routeSnapshotId,
        });
        if (after === undefined) {
          throw new AppError('VERSION_CONFLICT');
        }
        await this.recorder.record(context, {
          order: after,
          type: 'customer_edited',
          actorType: 'CUSTOMER',
          actorId: actor.userId,
          operation: ORDER_OPERATIONS.customerEdit,
          requestId,
          details: {
            before: {
              items: before.filter((i) => i.removedAtMs === null).map((i) => ({ name: i.name, quantity: i.quantity, unit_price_vnd: i.unitPriceVnd, note: i.note })),
              items_total_vnd: locked.itemsTotalVnd,
              fee_estimate_vnd: locked.feeEstimateVnd,
              fee_estimate_distance_m: locked.feeEstimateDistanceM,
            },
            items: items.map((i) => ({ name: i.name, quantity: i.quantity, unit_price_vnd: i.unitPriceVnd, note: i.note })),
            items_total_vnd: total,
            quote_fee_vnd: estimate.feeVnd,
            tip_vnd: input.tipVnd,
            quote_reason: estimate.status === 'UNAVAILABLE' ? estimate.reason : null,
            edit_no: after.customerEditCount,
          },
        });
        const reread = await this.#reread(context, orderId);
        return { status: 200, replayGuard: { user_id: actor.userId }, payload: await this.views.forCustomer(context, reread, true) };
      },
    );
  }

  async reorder(principal: AuthPrincipal, orderId: string, input: ReorderInput, key: string | readonly string[] | undefined): Promise<IdempotentOutcome> {
    return this.executor.execute(
      { scopeType: ORDER_SCOPE_TYPE, scopeId: principal.userId, operationId: 'order.reorder.v1', idempotencyKey: key, logicalRequest: { order_id: orderId, replace_cart: input.replaceCart }, replay: this.#replay(principal) },
      async (context) => {
        const actor = await this.#customer(context, principal, 'update');
        await this.authority.assertNewWorkAllowed(context, actor);
        const order = await this.orders.findOfCustomer(context, orderId, actor.userId);
        if (order === undefined) {
          throw new AppError('ORDER_NOT_FOUND');
        }
        await this.#assertNotOwnShop(context, order.shopId, actor.userId);
        const snapshot = await this.shopReader.snapshotOfShop(context, order.shopId);
        if (snapshot === undefined || snapshot.status !== 'ACTIVE' || !(await this.setupGate.evaluate(context, snapshot)).publicVisible) {
          throw new AppError('ORDER_SHOP_NOT_OPEN');
        }
        const existing = await this.orders.findCart(context, actor.userId);
        if (existing !== undefined && existing.shopId !== order.shopId && !input.replaceCart) {
          throw new AppError('ORDER_CART_OTHER_SHOP');
        }
        const dishes = new Map((await this.menu.listPublicItems(context, order.shopId)).map((d) => [d.itemId, d]));
        const lines: { itemId: string; quantity: number; note: string | null; name: string }[] = [];
        const skipped: JsonObject[] = [];
        for (const line of await this.orders.listItems(context, order.orderId)) {
          const dish = dishes.get(line.menuItemId);
          if (dish === undefined) {
            skipped.push({ name: line.name, reason: 'ITEM_UNAVAILABLE' });
          } else {
            lines.push({ itemId: line.menuItemId, quantity: line.origQuantity, note: line.note, name: dish.name });
          }
        }
        if (lines.length === 0) {
          return { status: 200, replayGuard: { user_id: actor.userId }, payload: { cart: null, skipped } };
        }
        const base = existing !== undefined && existing.shopId === order.shopId ? existing.lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity, note: l.note })) : [];
        const merged = mergeCartLines([...base, ...lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity, note: l.note }))]);
        const names = new Map([...(existing?.lines ?? []).map((l) => [l.itemId, l.name] as const), ...lines.map((l) => [l.itemId, l.name] as const)]);
        const stored = merged.map((l) => ({ ...l, quantity: Math.min(l.quantity, MAX_LINE_QUANTITY), name: names.get(l.itemId) ?? '' }));
        const row = await this.orders.upsertCart(context, actor.userId, order.shopId, stored, existing?.shopId === order.shopId ? existing.note : null);
        return { status: 200, replayGuard: { user_id: actor.userId }, payload: { cart: await this.#cartView(context, row.shopId, row.lines, row.note, row.version), skipped } };
      },
    );
  }

  async #update(context: TransactionContext, order: OrderRow, patch: Parameters<OrderRepository['update']>[3]): Promise<OrderRow> {
    const updated = await this.orders.update(context, order.orderId, order.version, patch);
    if (updated === undefined) {
      throw new AppError('VERSION_CONFLICT');
    }
    return updated;
  }

  async #reread(context: TransactionContext, orderId: string): Promise<OrderRow> {
    const row = await this.orders.findById(context, orderId);
    if (row === undefined) {
      throw new TechnicalError('internal', 'Order vanished after insert');
    }
    return row;
  }
}
