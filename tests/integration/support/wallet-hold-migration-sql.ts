import { readFileSync } from 'node:fs';
import path from 'node:path';

export const WALLET_HOLD_MIGRATION_NAME = '1793491200000_create-wallet-holds';
const file = path.resolve(__dirname, '..', '..', '..', '..', 'database', 'migrations', `${WALLET_HOLD_MIGRATION_NAME}.sql`);
const sql = readFileSync(file, 'utf8');
export const WALLET_HOLD_UP_SQL = (sql.split('-- Down Migration')[0] as string).replace('-- Up Migration', '');
export const WALLET_HOLD_DOWN_SQL = sql.split('-- Down Migration')[1] as string;
