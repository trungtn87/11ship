import { readFileSync } from 'node:fs';
import path from 'node:path';

export const WITHDRAWAL_MIGRATION_NAME = '1795132800000_create-wallet-withdrawals';
const file = path.resolve(__dirname, '..', '..', '..', '..', 'database', 'migrations', `${WITHDRAWAL_MIGRATION_NAME}.sql`);
const sql = readFileSync(file, 'utf8');
export const WITHDRAWAL_UP_SQL = (sql.split('-- Down Migration')[0] as string).replace('-- Up Migration', '');
export const WITHDRAWAL_DOWN_SQL = sql.split('-- Down Migration')[1] as string;
