import { randomUUID } from 'node:crypto';
import { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { SystemSettingsReader } from '../../apps/backend/src/admin/system-settings/system-settings-reader';
import { MenuReadinessReader } from '../../apps/backend/src/merchants/menu/menu-readiness-reader';
import { MenuRepository } from '../../apps/backend/src/merchants/menu/menu-repository';
import { DiscoveryService } from '../../apps/backend/src/merchants/menu/discovery-service';
import { ServiceAreaRepository } from '../../apps/backend/src/merchants/shop/service-area-repository';
import { ShopDiscoveryReader } from '../../apps/backend/src/merchants/shop/shop-discovery-reader';
import { ReviewRepository } from '../../apps/backend/src/orders-delivery/feedback/review-repository';
import { OrderSalesReader } from '../../apps/backend/src/orders-delivery/orders/order-sales-reader';
import { TransactionContext } from '../../apps/backend/src/platform/transaction/transaction-context';
import { AuthApp, createServiceArea, startAuthApp } from './support/auth-fixtures';
import { createCategory, createItemWithPicture } from './support/menu-fixtures';
import { createShopOwner, insertHours, ShopOwner } from './support/shop-management-fixtures';

interface Dish {
  readonly id: string;
  readonly shopId: string;
  readonly ownerUserId: string;
}

interface Line {
  readonly dish: Dish;
  readonly quantity: number;
  readonly removed?: boolean;
  readonly superseded?: boolean;
}

interface Ranked {
  readonly item_id: string;
  readonly sold_today: number;
  readonly shop: { readonly shop_id: string };
}

const NOON = '2026-12-08T12:00:00+07:00';

describe('BXH 11Food: day ranking on PostgreSQL', () => {
  let app: AuthApp;
  let area: string;
  let otherArea: string;
  let category: string;
  let first: ShopOwner;
  let second: ShopOwner;
  let far: ShopOwner;
  const dishes: Record<string, Dish> = {};

  const every = [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start_minute: 0, end_minute: 1440, end_day_offset: 0 }));

  async function shop(areaId: string, items: [string, string][]): Promise<ShopOwner> {
    const owner = await createShopOwner(app, { areaId });
    await insertHours(app.pool, owner.shopId, every);
    for (const [key, name] of items) {
      const response = await createItemWithPicture(app, owner.token, { name, price_vnd: 10000, category_id: category });
      expect(response.status).toBe(201);
      const row = await app.pool.query<{ item_id: string }>('SELECT item_id FROM app.menu_items WHERE shop_id = $1::uuid AND name = $2', [owner.shopId, name]);
      dishes[key] = { id: row.rows[0]!.item_id, shopId: owner.shopId, ownerUserId: owner.userId };
    }
    return owner;
  }

  beforeAll(async () => {
    app = await startAuthApp();
    area = await createServiceArea(app.pool);
    otherArea = await createServiceArea(app.pool);
    category = await createCategory(app.pool, `BXH ${randomUUID().slice(0, 8)}`, 'ACTIVE', 1);
    first = await shop(area, [['cake', 'Bánh xèo'], ['noodle', 'Bún bò'], ['hidden', 'Món ẩn'], ['teaOne', 'Trà đá']]);
    second = await shop(area, [['rice', 'Cơm tấm'], ['soup', 'Canh chua'], ['teaTwo', 'Tra Da']]);
    far = await shop(otherArea, [['far', 'Món khu khác']]);
    await app.pool.query(`UPDATE app.menu_items SET status = 'HIDDEN' WHERE item_id = $1::uuid`, [dishes['hidden']!.id]);
  });

  afterAll(async () => {
    await app.close();
  });

  async function inRolledBack(clock: string, run: (tools: { order: (endedAt: string, lines: Line[], status?: 'COMPLETED' | 'PREPARING') => Promise<void>; ranking: (areaId: string, limit?: number) => Promise<Ranked[]> }) => Promise<void>): Promise<void> {
    const client: PoolClient = await app.pool.connect();
    const context: TransactionContext = {
      isActive: true,
      query: (text: string, values?: readonly unknown[]) => client.query(text.replace('clock_timestamp()) * 1000', `'${clock}'::timestamptz) * 1000`), values as unknown[] | undefined),
    } as TransactionContext;
    try {
      await client.query('BEGIN');
      await client.query('ALTER TABLE app.orders DISABLE TRIGGER USER');
      await client.query('ALTER TABLE app.order_items DISABLE TRIGGER USER');
      await client.query(`DELETE FROM app.system_settings WHERE setting_key = 'ranking_enabled'`);
      await client.query(`INSERT INTO app.system_settings (setting_key, bool_value, version, updated_by, updated_at) VALUES ('ranking_enabled', true, 1, $1::uuid, now())`, [first.userId]);

      const transactions = { withTransaction: <T>(work: (c: TransactionContext) => Promise<T>) => work(context) };
      const of = <T>(type: new (...args: never[]) => T): T => app.running.app.get(type, { strict: false });
      const service = new DiscoveryService(
        transactions as never,
        of(ShopDiscoveryReader),
        of(ServiceAreaRepository),
        of(MenuRepository),
        of(OrderSalesReader),
        of(ReviewRepository),
        of(MenuReadinessReader),
        of(SystemSettingsReader),
      );

      const order = async (endedAt: string, lines: Line[], status: 'COMPLETED' | 'PREPARING' = 'COMPLETED'): Promise<void> => {
        const orderId = randomUUID();
        const done = status === 'COMPLETED';
        await client.query(
          `INSERT INTO app.orders (order_id, code, client_ref, customer_user_id, shop_id, status, shop_name, shop_phone, shop_address_text, recipient_name, recipient_phone,
             address_text, items_original_total_vnd, items_total_vnd, paid_vnd, confirmed_at, ended_at, end_actor, version, created_at, updated_at)
           VALUES ($1::uuid, $2, $3::uuid, $4::uuid, $5::uuid, $6, 'Fixture shop', '+84900000001', 'Fixture address', 'Khách', '+84912345678',
             '12 Phố Huế', 10000, 10000, 0, $7::timestamptz, $8::timestamptz, $9, 1, now(), now())`,
          [orderId, `B${orderId.slice(0, 8)}`, randomUUID(), lines[0]!.dish.ownerUserId, lines[0]!.dish.shopId, status, endedAt, done ? endedAt : null, done ? 'SYSTEM' : null],
        );
        for (const [index, line] of lines.entries()) {
          await client.query(
            `INSERT INTO app.order_items (line_id, order_id, line_no, menu_item_id, name, orig_unit_price_vnd, orig_quantity, unit_price_vnd, quantity, removed_at, superseded_at, created_at)
             VALUES ($1::uuid, $2::uuid, $3, $4::uuid, 'Fixture dish', 10000, $5, 10000, $5, $6::timestamptz, $7::timestamptz, now())`,
            [randomUUID(), orderId, index + 1, line.dish.id, line.quantity, line.removed === true ? endedAt : null, line.superseded === true ? endedAt : null],
          );
        }
      };

      const ranking = async (areaId: string, limit = 30): Promise<Ranked[]> => ((await service.rankings({ areaId, limit })) as { dishes: Ranked[] }).dishes;

      await run({ order, ranking });
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  }

  const summary = (ranked: readonly Ranked[]): [string, number][] => ranked.map((row) => [row.item_id, row.sold_today]);
  const sold = (key: string, quantity: number): [string, number] => [dishes[key]!.id, quantity];
  const line = (key: string, quantity: number, extra: Partial<Line> = {}): Line => ({ dish: dishes[key]!, quantity, ...extra });

  it('counts only the shops of the asked area, however much the other area sells', async () => {
    await inRolledBack(NOON, async ({ order, ranking }) => {
      await order('2026-12-08T09:00:00+07:00', [line('cake', 2)]);
      await order('2026-12-08T10:00:00+07:00', [line('rice', 3)]);
      await order('2026-12-08T10:00:00+07:00', [line('far', 99)]);

      expect(summary(await ranking(area))).toEqual([sold('rice', 3), sold('cake', 2)]);
      expect(summary(await ranking(area, 1))).toEqual([sold('rice', 3)]);
      expect(summary(await ranking(otherArea))).toEqual([sold('far', 99)]);
      expect((await ranking(area)).map((row) => row.shop.shop_id)).toEqual([second.shopId, first.shopId]);
      expect((await ranking(otherArea)).map((row) => row.shop.shop_id)).toEqual([far.shopId]);
    });
  });

  it('orders by quantity, then folded name; hidden dishes, dropped lines and unfinished orders never count or take a place', async () => {
    await inRolledBack(NOON, async ({ order, ranking }) => {
      await order('2026-12-08T09:00:00+07:00', [line('noodle', 4), line('hidden', 50)]);
      await order('2026-12-08T09:10:00+07:00', [line('cake', 1), line('noodle', 1)]);
      await order('2026-12-08T09:20:00+07:00', [line('cake', 4), line('cake', 30, { removed: true }), line('cake', 30, { superseded: true })]);
      await order('2026-12-08T09:30:00+07:00', [line('soup', 5)]);
      await order('2026-12-08T09:40:00+07:00', [line('rice', 40)], 'PREPARING');
      await order('2026-12-07T09:40:00+07:00', [line('rice', 40)]);

      expect(summary(await ranking(area))).toEqual([sold('cake', 5), sold('noodle', 5), sold('soup', 5)]);
      expect(summary(await ranking(area, 2))).toEqual([sold('cake', 5), sold('noodle', 5)]);
    });
  });

  it('breaks a tie of quantity and folded name on the item id', async () => {
    await inRolledBack(NOON, async ({ order, ranking }) => {
      await order('2026-12-08T09:00:00+07:00', [line('teaOne', 2)]);
      await order('2026-12-08T09:00:00+07:00', [line('teaTwo', 2)]);

      const ids = [dishes['teaOne']!.id, dishes['teaTwo']!.id].sort();
      expect((await ranking(area)).map((row) => row.item_id)).toEqual(ids);
    });
  });

  it.each([
    ['23:59:59.999500 still belongs to the day that is ending', '2026-12-08T23:59:59.999500+07:00', 'cake'],
    ['00:00:00.000 starts the new day', '2026-12-09T00:00:00.000+07:00', 'rice'],
  ])('around midnight Vietnam time: %s', async (_label, clock, expected) => {
    await inRolledBack(clock, async ({ order, ranking }) => {
      await order('2026-12-08T23:59:59.999+07:00', [line('cake', 1)]);
      await order('2026-12-09T00:00:00.000+07:00', [line('rice', 1)]);

      expect(summary(await ranking(area))).toEqual([sold(expected, 1)]);
    });
  });
});
