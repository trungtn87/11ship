import { hasMarketOrdersTable, marketStorageReady, requireMarketStorage } from '../../platform/database/market-storage';
import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AuthPrincipal, AuthenticatedRequest } from '../../accounts/auth/auth-principal';
import { CustomersRepository } from '../../accounts/customers/customers-repository';
import { SystemSettingsRepository } from '../../admin/system-settings/system-settings-repository';
import { ServiceAreaRepository } from '../../merchants/shop/service-area-repository';
import { MarketAlerts } from './market-alerts';
import { AppError } from '../../platform/common/app-errors';
import { IdempotencyExecutor, JsonObject } from '../../platform/idempotency/idempotency-executor';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import { DeliveryActors } from '../delivery/delivery-actors';
import { MAX_COD_VND, parseDeliveryId, shaped, text } from '../delivery/delivery-validation';
import { MarketOrder, MarketShipping, Stop } from './market-shipping';
import { choice, integer, listingInput, purchaseInput } from './market-validation';

const active = `l.state='active' AND l.expires_at>clock_timestamp() AND l.area_status='ACTIVE'
  AND u.status='ACTIVE' AND u.delete_requested_at IS NULL`;
const columns = `l.id,l.title,l.description,l.price,l.category,l.unit,l.version,l.seller_name,l.area,
  l.expires_at,l.use_by,s.available,l.stock,l.state,l.area_id,clock_timestamp() AS server_time`;
const listings = `app.market_catalog l JOIN app.market_stock s ON s.id=l.id
  JOIN app.users u ON u.user_id=l.seller`;
type Tx = TransactionContext;
type Work = (tx: Tx, actor: AuthPrincipal, requestId: string) => Promise<JsonObject>;
function principal(req: AuthenticatedRequest) {
  if (!req.auth) throw new AppError('SESSION_INVALID');
  return req.auth;
}

@Injectable()
export class MarketService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly executor: IdempotencyExecutor,
    private readonly actors: DeliveryActors,
    private readonly settings: SystemSettingsRepository,
    private readonly customers: CustomersRepository,
    private readonly areas: ServiceAreaRepository,
    private readonly shipping: MarketShipping,
    private readonly alerts: MarketAlerts,
  ) {}

  private async enabled(tx: Tx) {
    if (!(await this.settings.readSharedState(tx, 'market_enabled')).value) throw new AppError('MARKET_CLOSED');
  }

  config() {
    return this.transactions.withTransaction(async (tx) => ({ enabled: (await this.settings.readOne(tx, 'market_enabled')) && (await marketStorageReady(tx)) }));
  }

  private async write(req: AuthenticatedRequest, operation: string, body: unknown, work: Work) {
    const actor = principal(req);
    const outcome = await this.executor.execute(
      {
        operationId: `market.${operation}.v1`,
        scopeType: 'user',
        scopeId: actor.userId,
        logicalRequest: body,
        idempotencyKey: req.headers['idempotency-key'],
        replay: {
          kind: 'sensitive',
          authorize: async (tx, guard): Promise<true> => {
            if (guard.user_id !== actor.userId) throw new AppError('SESSION_INVALID');
            await this.actors.customer(tx, actor, 'share');
            return true;
          },
        },
      },
      async (tx) => {
        await this.actors.customer(tx, actor, 'update');
        await requireMarketStorage(tx);
        const payload = await work(tx, actor, req.requestId ?? randomUUID());
        return { status: 200, payload, replayGuard: { user_id: actor.userId } };
      },
    );
    return outcome.payload;
  }

  private async stop(tx: Tx, user: string, id: string): Promise<Stop> {
    const a = await this.customers.findActiveAddressOfUser(tx, user, id);
    if (!a || a.latitude === null || a.longitude === null) throw new AppError('MARKET_ADDRESS');
    const profile = await this.customers.findCustomer(tx, user);
    return {
      lat: a.latitude,
      lng: a.longitude,
      name: text(a.recipientName || profile?.fullName || 'Khách 11Food', 1, 80),
      address: text(a.addressDescription, 1, 300),
      phone: a.contactPhone,
      version: a.version,
    };
  }

  async feed(query: unknown, req?: AuthenticatedRequest) {
    const input = shaped(query, [], ['q', 'category', 'sort', 'area_id', 'address_id', 'saved', 'page']);
    const q = text(input.q ?? '', 0, 60)
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replaceAll('đ', 'd')
      .replace(/\s+/gu, ' ');
    const category = choice(input.category ?? 'all', ['all', 'produce', 'food', 'household']);
    const sort = choice(input.sort ?? 'near', ['near', 'price', 'expiry']);
    const area = input.area_id ? parseDeliveryId(input.area_id) : null;
    const offset = integer(Number(input.page ?? 0), 0, 10000) * 24;
    const saved = choice(input.saved ?? '0', ['0', '1']) === '1';
    return this.transactions.withTransaction(async (tx) => {
      await this.enabled(tx);
      await requireMarketStorage(tx);
      const actor = req ? principal(req) : null;
      if (actor) await this.actors.customer(tx, actor, 'share');
      const point = actor && input.address_id ? await this.stop(tx, actor.userId, parseDeliveryId(input.address_id)) : null;
      const result = await tx.query(
        `SELECT ${columns},COALESCE(m.saved,false) AS saved,COALESCE(l.seller=$1,false) AS own,
          CASE WHEN $2::float8 IS NOT NULL THEN round(6371*acos(least(1,greatest(-1,
            sin(radians($2))*sin(radians((l.pickup->>'lat')::float8))+
            cos(radians($2))*cos(radians((l.pickup->>'lat')::float8))*cos(radians((l.pickup->>'lng')::float8-$3::float8))))))::integer END AS approx_km
        FROM ${listings} LEFT JOIN app.market_marks m ON m.user_id=$1 AND m.listing_id=l.id
        WHERE ${active} AND s.available>0 AND ($4::uuid IS NULL OR l.area_id=$4)
          AND ($5='all' OR l.category=$5) AND (NOT $6::boolean OR m.saved)
          AND strpos(l.search_text,$7)>0
        ORDER BY ${sort === 'price' ? 'l.price' : sort === 'expiry' ? 'l.expires_at' : 'approx_km'} ASC NULLS LAST,l.created_at DESC,l.id LIMIT 25 OFFSET $8`,
        [actor?.userId ?? null, point?.lat ?? null, point?.lng ?? null, area, category, saved, q, offset],
      );
      return { items: result.rows.slice(0, 24), more: result.rows.length > 24 };
    });
  }

  image(id: string) {
    return this.transactions.withTransaction(async (tx) => {
      await this.enabled(tx);
      await requireMarketStorage(tx);
      const image = (
        await tx.query<{ image: Buffer }>(`SELECT l.image FROM ${listings} WHERE l.id=$1 AND ${active} AND s.available>0`, [
          parseDeliveryId(id),
        ])
      ).rows[0];
      if (!image) throw new AppError('MARKET_UNAVAILABLE');
      return image.image;
    });
  }

  async history(req: AuthenticatedRequest) {
    const actor = principal(req);
    return this.transactions.withTransaction(async (tx) => {
      await this.actors.customer(tx, actor, 'share');
      if (!(await hasMarketOrdersTable(tx))) return { exists: false };
      const result = await tx.query('SELECT 1 FROM app.market_orders WHERE seller=$1 OR buyer=$1 LIMIT 1', [actor.userId]);
      return { exists: result.rows.length > 0 };
    });
  }

  async mine(req: AuthenticatedRequest) {
    const actor = principal(req);
    return this.transactions.withTransaction(async (tx) => {
      await this.actors.customer(tx, actor, 'share');
      await requireMarketStorage(tx);
      return {
        items: (await tx.query(`SELECT ${columns} FROM ${listings} WHERE l.seller=$1 ORDER BY l.created_at DESC LIMIT 100`, [actor.userId]))
          .rows,
      };
    });
  }

  publish(req: AuthenticatedRequest, body: unknown) {
    const { values: v, image } = listingInput(body);
    return this.write(req, 'publish', v, async (tx, actor) => {
      await this.enabled(tx);
      await this.actors.assertNewWorkAllowed(tx, actor.userId);
      const pickup = await this.stop(tx, actor.userId, v.address);
      const area = await this.areas.resolve(tx, pickup.lat, pickup.lng);
      if (!area) throw new AppError('MARKET_ADDRESS');
      const profile = await this.customers.findCustomer(tx, actor.userId);
      const recent = await tx.query(
        `SELECT 1 FROM app.market_listings WHERE seller=$1 AND created_at>clock_timestamp()-interval '1 day' LIMIT 1 OFFSET 29`,
        [actor.userId],
      );
      if (recent.rows.length) throw new AppError('MARKET_LIMIT');
      let photo = image;
      if (v.copy) {
        const original = (
          await tx.query<{ image: Buffer }>(
            `SELECT image FROM app.market_listings WHERE id=$1 AND seller=$2 AND state<>'blocked'
          AND (state='sold' OR expires_at<=clock_timestamp()) FOR UPDATE`,
            [v.copy, actor.userId],
          )
        ).rows[0];
        if (!original) throw new AppError('MARKET_UNAVAILABLE');
        photo = original.image;
      }
      const id = randomUUID();
      const result = await tx.query(
        `INSERT INTO app.market_listings
        (id,seller,seller_name,area_id,pickup,title,category,description,unit,price,stock,image,state,expires_at,use_by)
        SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'active',clock_timestamp()+$13::int*interval '1 hour',$14
        WHERE $14::timestamptz IS NULL OR $14::timestamptz>clock_timestamp()+$13::int*interval '1 hour'+interval '1 hour'`,
        [
          id,
          actor.userId,
          profile?.fullName?.split(' ').at(-1) || 'Người bán',
          area.serviceAreaId,
          pickup,
          v.title,
          v.category,
          v.description,
          v.unit,
          v.price,
          v.quantity,
          photo,
          v.hours,
          v.useBy,
        ],
      );
      if (!result.rowCount) throw new AppError('MARKET_USE_BY');
      return { id };
    });
  }

  modify(req: AuthenticatedRequest, listingId: string, body: unknown) {
    const id = parseDeliveryId(listingId);
    const b = shaped(body, ['action', 'version']);
    const action = choice(b.action, ['hide', 'show', 'sold', 'save', 'unsave', 'report']);
    const version = integer(b.version);
    return this.write(req, 'listing', { id, action, version }, async (tx, actor) => {
      if (!['hide', 'sold', 'report', 'unsave'].includes(action)) await this.enabled(tx);
      if (action === 'hide' || action === 'show' || action === 'sold') {
        const result = await tx.query(
          `UPDATE app.market_listings SET state=$3,version=version+1
          WHERE id=$1 AND seller=$2 AND version=$4 AND expires_at>clock_timestamp()
          AND state IN ('active','hidden') AND ($3='sold' OR state<>$3)`,
          [id, actor.userId, { hide: 'hidden', show: 'active', sold: 'sold' }[action], version],
        );
        if (!result.rowCount) throw new AppError('MARKET_UNAVAILABLE');
      } else {
        const result = await tx.query(
          `INSERT INTO app.market_marks (user_id,listing_id,saved,report)
          SELECT $1,id,$3='save',CASE WHEN $3='report' THEN 'review' END FROM app.market_listings
          WHERE id=$2 AND seller<>$1 AND state='active' AND expires_at>clock_timestamp()
          ON CONFLICT(user_id,listing_id) DO UPDATE SET
          saved=CASE WHEN $3='report' THEN app.market_marks.saved ELSE EXCLUDED.saved END,
          report=coalesce(EXCLUDED.report,app.market_marks.report)`,
          [actor.userId, id, action],
        );
        if (!result.rowCount) throw new AppError('MARKET_UNAVAILABLE');
      }
      return { id };
    });
  }

  private async purchase(tx: Tx, actor: AuthPrincipal, input: ReturnType<typeof purchaseInput>, commit: boolean) {
    await this.enabled(tx);
    await this.actors.assertNewWorkAllowed(tx, actor.userId);
    const destination = await this.stop(tx, actor.userId, input.address);
    if (commit) await tx.query('SELECT id FROM app.market_listings WHERE id=$1 FOR UPDATE', [input.id]);
    const item = (
      await tx.query<{ seller: string; pickup: Stop; price: number; version: number; available: number }>(
        `SELECT l.seller,l.pickup,l.price,l.version,s.available FROM ${listings} WHERE l.id=$1 AND ${active}`,
        [input.id],
      )
    ).rows[0];
    if (!item || item.seller === actor.userId || item.available < input.quantity) throw new AppError('MARKET_UNAVAILABLE');
    const subtotal = integer(input.quantity * item.price, 1, MAX_COD_VND);
    const { fee, distance } = await this.shipping.quote(tx, item.pickup, destination);
    if (!commit) return { fee, subtotal, distance, version: item.version, address_version: destination.version };
    if (item.version !== input.version || input.fee !== fee || destination.version !== input.addressVersion)
      throw new AppError('VERSION_CONFLICT');
    const id = randomUUID();
    const inserted = await tx.query(
      `INSERT INTO app.market_orders
      (id,listing_id,seller,buyer,destination,quantity,subtotal,fee,distance_m,note,state,deadline)
      SELECT $1,l.id,l.seller,$2,$3,$4,$5,$6,$7,$8,'pending',clock_timestamp()+interval '10 minutes'
      FROM app.market_listings l WHERE l.id=$9 AND l.expires_at>clock_timestamp()`,
      [id, actor.userId, destination, input.quantity, subtotal, fee, distance, input.note, input.id],
    );
    if (!inserted.rowCount) throw new AppError('MARKET_UNAVAILABLE');
    await this.event(tx, id, 1, actor.userId, 'authorize_shipping', fee);
    await this.alerts.notify(tx, item.seller, 'sell', id, 1, 'Bạn có đơn mới. Mở Đơn hàng → Chợ → Tôi bán để xác nhận.');
    return { id };
  }

  quote(req: AuthenticatedRequest, body: unknown) {
    const actor = principal(req);
    const input = purchaseInput(body, false);
    return this.transactions.withTransaction(async (tx) => {
      await this.actors.customer(tx, actor, 'share');
      await requireMarketStorage(tx);
      return this.purchase(tx, actor, input, false);
    });
  }

  order(req: AuthenticatedRequest, body: unknown) {
    const input = purchaseInput(body, true);
    return this.write(req, 'order', input, async (tx, actor) => {
      const result = await this.purchase(tx, actor, input, true);
      return { id: result.id! };
    });
  }

  orders(req: AuthenticatedRequest, query: unknown) {
    const actor = principal(req);
    const b = shaped(query, ['side'], ['page', 'id']);
    const id = b.id === undefined ? null : parseDeliveryId(b.id);
    const side = choice(b.side, ['buy', 'sell']);
    const offset = integer(Number(b.page ?? 0), 0, 10000) * 30;
    return this.transactions.withTransaction(async (tx) => {
      await this.actors.customer(tx, actor, 'share');
      await requireMarketStorage(tx);
      const result = await tx.query(
        `SELECT o.id,o.quantity,o.subtotal,coalesce(o.actual_fee,o.fee)::integer AS fee,o.stage,
        o.note,o.reason,o.version,o.created_at,o.deadline,o.retry_until,l.title,l.unit,l.price,l.seller_name,l.area,
        CASE WHEN o.buyer=$1 THEN o.delivery_id END AS delivery_id,
        CASE WHEN o.buyer=$1 THEN o.destination->>'address' ELSE l.pickup->>'address' END AS address
        FROM app.market_order_state o JOIN app.market_catalog l ON l.id=o.listing_id
        WHERE o.${side === 'buy' ? 'buyer' : 'seller'}=$1 AND ($3::uuid IS NULL OR o.id=$3)
        ORDER BY o.created_at DESC,o.id LIMIT 31 OFFSET $2`,
        [actor.userId, offset, id],
      );
      return { items: result.rows.slice(0, 30), more: result.rows.length > 30 };
    });
  }

  transition(req: AuthenticatedRequest, orderId: string, body: unknown) {
    const id = parseDeliveryId(orderId);
    const b = shaped(body, ['action', 'version'], ['reason']);
    const action = choice(b.action, ['accept', 'reject', 'cancel', 'dispatch', 'approve']);
    const version = integer(b.version);
    const reason = action === 'reject' ? text(b.reason, 1, 160) : null;
    return this.write(req, 'transition', { id, action, version, reason }, async (tx, actor, requestId) => {
      const seller = ['accept', 'reject', 'dispatch'].includes(action);
      const locked = await tx.query(`SELECT id FROM app.market_orders WHERE id=$1 AND ${seller ? 'seller' : 'buyer'}=$2 FOR UPDATE`, [
        id,
        actor.userId,
      ]);
      if (!locked.rowCount) throw new AppError('MARKET_UNAVAILABLE');
      await tx.query('SELECT id FROM app.market_listings WHERE id=(SELECT listing_id FROM app.market_orders WHERE id=$1) FOR UPDATE', [id]);
      const order = (
        await tx.query<MarketOrder>(
          `SELECT o.*,l.pickup,l.title,l.unit,
        (l.state<>'blocked' AND (l.use_by IS NULL OR l.use_by>clock_timestamp()+interval '1 hour')) AS usable
        FROM app.market_order_state o JOIN app.market_listings l ON l.id=o.listing_id WHERE o.id=$1`,
          [id],
        )
      ).rows[0]!;
      if (version !== order.version) throw new AppError('VERSION_CONFLICT');
      let state: string;
      let message: string;
      let fee = order.fee;
      let distance = order.distance_m;
      if (action === 'cancel' || action === 'reject') {
        if (!['pending', 'confirmed', 'retry', 'reprice'].includes(order.stage)) throw new AppError('DELIVERY_STATE_CONFLICT');
        state = 'cancelled';
        message = seller ? 'Người bán đã từ chối đơn Chợ.' : 'Người mua đã hủy đơn Chợ.';
      } else {
        if (!order.usable) throw new AppError('MARKET_USE_BY');
        if (action === 'dispatch') {
          if (!['confirmed', 'retry'].includes(order.stage)) throw new AppError('DELIVERY_STATE_CONFLICT');
          await this.actors.assertNewWorkAllowed(tx, actor.userId);
          await this.actors.assertNewWorkAllowed(tx, order.buyer);
          const valid = await tx.query(
            `SELECT user_id FROM app.users WHERE user_id=$1 AND status='ACTIVE' AND delete_requested_at IS NULL`,
            [order.buyer],
          );
          if (!valid.rowCount) throw new AppError('MARKET_UNAVAILABLE');
          const quote = await this.shipping.quote(tx, order.pickup, order.destination);
          fee = quote.fee;
          distance = quote.distance;
          if (fee !== order.fee) {
            state = 'reprice';
            message = 'Phí giao đã thay đổi. Vui lòng xác nhận lại trong Đơn hàng → Chợ.';
          } else {
            await this.shipping.dispatch(tx, { ...order, distance_m: distance }, requestId);
            state = 'dispatched';
            message = 'Người bán đã gọi shipper cho đơn Chợ.';
          }
        } else {
          if (order.stage !== (action === 'approve' ? 'reprice' : 'pending')) throw new AppError('DELIVERY_STATE_CONFLICT');
          state = 'confirmed';
          message = seller ? 'Người bán đã xác nhận đơn Chợ.' : 'Khách đã đồng ý phí giao. Bạn có thể gọi shipper.';
        }
      }
      const updated = await tx.query(
        `UPDATE app.market_orders SET state=$2,version=version+1,fee=$3,reason=$4,distance_m=$5,alerted_stage=NULL,
        deadline=clock_timestamp()+interval '15 minutes' WHERE id=$1 AND
        CASE WHEN state='dispatched' THEN $6::timestamptz>clock_timestamp() ELSE deadline>clock_timestamp() END`,
        [id, state, fee, reason, distance, order.retry_until],
      );
      if (!updated.rowCount) throw new AppError('DELIVERY_STATE_CONFLICT');
      await this.event(tx, id, version + 1, actor.userId, state === 'reprice' ? 'reprice' : action, fee);
      await this.alerts.notify(tx, seller ? order.buyer : order.seller, seller ? 'buy' : 'sell', id, version + 1, message);
      return { id, state };
    });
  }

  private async event(tx: Tx, id: string, version: number, actor: string, action: string, fee: number) {
    await tx.query('INSERT INTO app.market_events(order_id,version,actor,action,fee) VALUES ($1,$2,$3,$4,$5)', [
      id,
      version,
      actor,
      action,
      fee,
    ]);
  }
}
