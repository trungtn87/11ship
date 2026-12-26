import { readFileSync } from 'node:fs';
import path from 'node:path';

export const WITHDRAWAL_MIGRATION_NAME = '1795132800000_create-wallet-withdrawals';
export const CORRECTION_MIGRATION_NAME = '1801180800000_withdrawal-evidence-correction';
const read = (name: string): string => readFileSync(path.resolve(__dirname, '..', '..', '..', '..', 'database', 'migrations', `${name}.sql`), 'utf8');
const sql = read(WITHDRAWAL_MIGRATION_NAME);
const correction = read(CORRECTION_MIGRATION_NAME);
export const WITHDRAWAL_UP_SQL = (sql.split('-- Down Migration')[0] as string).replace('-- Up Migration', '') + '\n' + (correction.split('-- Down Migration')[0] as string).replace('-- Up Migration', '');
export const WITHDRAWAL_DOWN_SQL = (correction.split('-- Down Migration')[1] as string) + '\n' + (sql.split('-- Down Migration')[1] as string);
