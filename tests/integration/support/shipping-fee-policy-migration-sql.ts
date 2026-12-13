import { readFileSync } from 'node:fs';
import path from 'node:path';

export const FEE_POLICY_MIGRATION_NAME = '1793750400000_create-shipping-fee-policy';
const file = path.resolve(__dirname, '..', '..', '..', '..', 'database', 'migrations', `${FEE_POLICY_MIGRATION_NAME}.sql`);
const sql = readFileSync(file, 'utf8');
export const FEE_POLICY_UP_SQL = (sql.split('-- Down Migration')[0] as string).replace('-- Up Migration', '');
export const FEE_POLICY_DOWN_SQL = sql.split('-- Down Migration')[1] as string;
