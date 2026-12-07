import { readFileSync } from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './test-helpers';

export const CUSTOMER_MIGRATION_FILE = '1792540800000_create-customer-profiles-consents.sql';

const sql = readFileSync(path.join(REPO_ROOT, 'database', 'migrations', CUSTOMER_MIGRATION_FILE), 'utf8');

export const CUSTOMER_MIGRATION_SQL = sql;
export const CUSTOMER_UP_SQL = (sql.split('-- Down Migration')[0] as string).replace('-- Up Migration', '');
export const CUSTOMER_DOWN_SQL = sql.split('-- Down Migration')[1] as string;

export const CUSTOMER_BACKFILL_SQL = CUSTOMER_UP_SQL.slice(
  CUSTOMER_UP_SQL.lastIndexOf('DO $$'),
  CUSTOMER_UP_SQL.lastIndexOf('$$;') + 3,
);
