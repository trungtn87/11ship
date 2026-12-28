import { hasMarketOrdersTable, requireMarketStorage } from '../../platform/database/market-storage';
import { Injectable } from '@nestjs/common';
import { DriverEligibilityReader } from '../../orders-delivery/driver/driver-eligibility-reader';
import { ShopEligibilityReader } from '../../merchants/shop/shop-eligibility-reader';
import { ShopRepository } from '../../merchants/shop/shop-repository';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { ShopWalletsOpen, WalletAccountActivityReader } from '../../finance/wallet/wallet-account-activity-reader';

const ACTIVE_ORDER_STATUSES = ['PENDING_CONFIRMATION', 'PREPARING'] as const;
const ACTIVE_DELIVERY_STATES = ['waiting_driver', 'accepted', 'location_confirmed', 'picked_up', 'delivering'] as const;

const PURGED_WITH_ACCOUNT: ReadonlySet<string> = new Set([
  'sessions',
  'user_consents',
  'customer_profiles',
  'user_roles',
  'client_device_bindings',
  'client_device_key_links',
]);
const READ_BY_EXPLICIT_CHECKS: ReadonlySet<string> = new Set([
  'shop_members',
  'drivers',
  'orders',
  'order_chat_messages',
  'deliveries',
  'reviews',
  'complaints',
  'business_finance_requests',
]);
const SAFE_IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;

interface Who {
  readonly shopIds: string[];
  readonly driverId: string | undefined;
}

@Injectable()
export class AccountRecordReader {
  #linkedColumns: Promise<readonly { table: string; column: string }[]> | undefined;

  constructor(
    private readonly shops: ShopEligibilityReader,
    private readonly shopRows: ShopRepository,
    private readonly drivers: DriverEligibilityReader,
    private readonly wallets: WalletAccountActivityReader,
  ) {}

  async ordersExist(context: TransactionContext, userId: string): Promise<boolean> {
    const who = await this.#who(context, userId);
    const market = await hasMarketOrdersTable(context);
    return this.#flag(
      context,
      `SELECT EXISTS (SELECT 1 FROM app.orders WHERE customer_user_id = $1::uuid OR shop_id = ANY($2::uuid[]))
           ${market ? 'OR EXISTS (SELECT 1 FROM app.market_orders WHERE buyer = $1 OR seller = $1)' : ''}
           OR EXISTS (SELECT 1 FROM app.order_chat_messages WHERE sender_user_id = $1::uuid) AS found`,
      [userId, who.shopIds],
    );
  }

  async ordersActive(context: TransactionContext, userId: string): Promise<number> {
    const who = await this.#who(context, userId);
    const market = await hasMarketOrdersTable(context);
    if (market) await requireMarketStorage(context);
    const activeMarket = market ? `(SELECT count(*)::int FROM app.market_order_state m
      WHERE (m.buyer = $1 OR m.seller = $1) AND (m.incident_status='OPEN' OR m.stage NOT IN ('completed','cancelled','expired','incident')))` : '0';
    return this.#count(
      context,
      `SELECT count(*)::int + ${activeMarket} AS n FROM app.orders o
        WHERE o.status = ANY($3::text[]) AND (o.customer_user_id = $1::uuid OR o.shop_id = ANY($2::uuid[]))`,
      [userId, who.shopIds, [...ACTIVE_ORDER_STATUSES]],
    );
  }

  async deliveriesExist(context: TransactionContext, userId: string): Promise<boolean> {
    const who = await this.#who(context, userId);
    return this.#flag(
      context,
      `SELECT EXISTS (SELECT 1 FROM app.deliveries WHERE requested_by = $1::uuid OR shop_id = ANY($2::uuid[]))
           OR EXISTS (SELECT 1 FROM app.delivery_assignments WHERE driver_id = $3::uuid) AS found`,
      [userId, who.shopIds, who.driverId ?? null],
    );
  }

  async deliveriesActive(context: TransactionContext, userId: string): Promise<number> {
    const who = await this.#who(context, userId);
    return this.#count(
      context,
      `SELECT count(*)::int + (SELECT count(*)::int FROM app.delivery_incidents i
           JOIN app.deliveries trip ON trip.delivery_id=i.delivery_id
           WHERE i.status='OPEN' AND i.driver_id=$3::uuid AND trip.source='MARKET') AS n FROM app.deliveries d
        WHERE d.state = ANY($4::text[])
          AND (d.requested_by = $1::uuid
               OR d.shop_id = ANY($2::uuid[])
               OR EXISTS (SELECT 1 FROM app.delivery_assignments a
                           WHERE a.delivery_id = d.delivery_id AND a.status = 'ACTIVE' AND a.driver_id = $3::uuid))`,
      [userId, who.shopIds, who.driverId ?? null, [...ACTIVE_DELIVERY_STATES]],
    );
  }

  async walletExists(context: TransactionContext, userId: string): Promise<boolean> {
    const who = await this.#who(context, userId);
    if (await this.wallets.hasWallet(context, who.driverId)) {
      return true;
    }
    return this.#flag(context, 'SELECT EXISTS (SELECT 1 FROM app.business_finance_requests WHERE owner_user_id = $1::uuid) AS found', [userId]);
  }

  async walletActive(context: TransactionContext, userId: string): Promise<number> {
    const who = await this.#who(context, userId);
    const own = await this.wallets.moneyInProgress(context, who.driverId);
    const others = await this.#count(
      context,
      `SELECT (
          (SELECT count(*) FROM app.complaint_adjustments c WHERE c.status = 'PENDING_FINANCE' AND c.driver_id = $2::uuid)
        + (SELECT count(*) FROM app.business_finance_requests b WHERE b.state = 'PENDING' AND b.owner_user_id = $1::uuid)
        )::int AS n`,
      [userId, who.driverId ?? null],
    );
    return own + others;
  }

  async shopWalletsOpen(context: TransactionContext, userId: string): Promise<ShopWalletsOpen> {
    return this.wallets.shopWalletsOpen(context, await this.shops.ownedShopIds(context, userId));
  }

  async walletBalanceOpen(context: TransactionContext, userId: string): Promise<boolean> {
    const who = await this.#who(context, userId);
    return this.wallets.hasOpenBalance(context, who.driverId);
  }

  async reviewsExist(context: TransactionContext, userId: string): Promise<boolean> {
    const who = await this.#who(context, userId);
    return this.#flag(
      context,
      `SELECT EXISTS (SELECT 1 FROM app.reviews WHERE reviewer_user_id = $1::uuid OR shop_id = ANY($2::uuid[]) OR driver_id = $3::uuid) AS found`,
      [userId, who.shopIds, who.driverId ?? null],
    );
  }

  async complaintsExist(context: TransactionContext, userId: string): Promise<boolean> {
    const who = await this.#who(context, userId);
    return this.#flag(
      context,
      `SELECT EXISTS (SELECT 1 FROM app.complaints WHERE submitter_user_id = $1::uuid OR shop_id = ANY($2::uuid[]) OR driver_id = $3::uuid) AS found`,
      [userId, who.shopIds, who.driverId ?? null],
    );
  }

  async linkedRecords(context: TransactionContext, userId: string): Promise<boolean> {
    const columns = await this.#linkedColumnList(context);
    if (columns.length === 0) {
      return false;
    }
    const probes = columns.map(({ table, column }) => `EXISTS (SELECT 1 FROM app.${table} WHERE ${column} = $1::uuid)`);
    return this.#flag(context, `SELECT ${probes.join(' OR ')} AS found`, [userId]);
  }

  async lockWorkSources(context: TransactionContext, userId: string): Promise<void> {
    const who = await this.#who(context, userId);
    for (const shopId of who.shopIds) {
      await this.shopRows.lockShopForUpdate(context, shopId);
    }
    await this.wallets.lockWallet(context, who.driverId);
    await this.wallets.lockShopWallets(context, await this.shops.ownedShopIds(context, userId));
  }

  async lockShopSources(context: TransactionContext, userId: string): Promise<void> {
    const shopIds = await this.shops.ownedShopIds(context, userId);
    for (const shopId of shopIds) {
      await this.shopRows.lockShopForUpdate(context, shopId);
    }
    await this.wallets.lockShopWallets(context, shopIds);
  }

  async #who(context: TransactionContext, userId: string): Promise<Who> {
    return { shopIds: await this.shops.memberShopIds(context, userId), driverId: await this.drivers.driverIdOf(context, userId) };
  }

  #linkedColumnList(context: TransactionContext): Promise<readonly { table: string; column: string }[]> {
    if (this.#linkedColumns === undefined) {
      const loading = context
        .query<{ table_name: string; column_name: string }>(
          `SELECT c.relname AS table_name, a.attname AS column_name
             FROM pg_constraint k
             JOIN pg_class c ON c.oid = k.conrelid
             JOIN pg_namespace n ON n.oid = c.relnamespace
             JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
            WHERE k.contype = 'f' AND n.nspname = 'app' AND k.confrelid = 'app.users'::regclass AND array_length(k.conkey, 1) = 1
            ORDER BY c.relname, a.attname`,
        )
        .then((result) => {
          const columns: { table: string; column: string }[] = [];
          for (const row of result.rows) {
            if (PURGED_WITH_ACCOUNT.has(row.table_name) || READ_BY_EXPLICIT_CHECKS.has(row.table_name)) {
              continue;
            }
            if (!SAFE_IDENTIFIER.test(row.table_name) || !SAFE_IDENTIFIER.test(row.column_name)) {
              throw new Error('Unexpected identifier in a foreign key that references users');
            }
            columns.push({ table: row.table_name, column: row.column_name });
          }
          return columns;
        });
      loading.catch(() => {
        this.#linkedColumns = undefined;
      });
      this.#linkedColumns = loading;
    }
    return this.#linkedColumns;
  }

  async #flag(context: TransactionContext, sql: string, params: readonly unknown[]): Promise<boolean> {
    const result = await context.query<{ found: boolean }>(sql, [...params]);
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error('Account record check returned no row');
    }
    return row.found === true;
  }

  async #count(context: TransactionContext, sql: string, params: readonly unknown[]): Promise<number> {
    const result = await context.query<{ n: number }>(sql, [...params]);
    const row = result.rows[0];
    if (row === undefined || !Number.isInteger(row.n) || row.n < 0) {
      throw new Error('Account activity check returned no count');
    }
    return row.n;
  }
}
