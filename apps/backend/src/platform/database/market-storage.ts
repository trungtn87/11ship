import { AppError } from '../common/app-errors';
import { TransactionContext } from '../transaction/transaction-context';

export async function marketStorageReady(tx: TransactionContext): Promise<boolean> {
  const result = await tx.query<{ ready: boolean }>(`
    SELECT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'app.deliveries'::regclass AND conname = 'deliveries_market_source_ck' AND convalidated
    ) AND NOT EXISTS (
      SELECT 1 FROM (VALUES
        ('app.market_listings', 'SELECT,INSERT,UPDATE'),
        ('app.market_orders', 'SELECT,INSERT,UPDATE'),
        ('app.market_marks', 'SELECT,INSERT,UPDATE'),
        ('app.market_events', 'SELECT,INSERT'),
        ('app.market_delivery_links', 'SELECT,INSERT'),
        ('app.market_catalog', 'SELECT'),
        ('app.market_order_state', 'SELECT'),
        ('app.market_stock', 'SELECT')
      ) AS required(relation_name, permissions)
      CROSS JOIN LATERAL unnest(string_to_array(permissions, ',')) AS grants(permission)
      WHERE has_table_privilege(to_regclass(relation_name), permission) IS NOT TRUE
    ) AS ready`);
  return result.rows[0]?.ready === true;
}

export async function requireMarketStorage(tx: TransactionContext): Promise<void> {
  if (!(await marketStorageReady(tx))) throw new AppError('MARKET_STORAGE_UNAVAILABLE');
}

export async function hasMarketOrdersTable(tx: TransactionContext): Promise<boolean> {
  const result = await tx.query<{ installed: boolean; readable: boolean }>(`
    SELECT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'app.deliveries'::regclass AND conname = 'deliveries_market_source_ck'
    ) OR to_regclass('app.market_orders') IS NOT NULL AS installed,
      has_table_privilege(to_regclass('app.market_orders'), 'SELECT') IS TRUE AS readable`);
  const state = result.rows[0]!;
  if (state.installed && !state.readable) throw new AppError('MARKET_STORAGE_UNAVAILABLE');
  return state.readable;
}
