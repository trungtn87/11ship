import { readFileSync } from 'node:fs';
import path from 'node:path';

const sql = readFileSync(path.resolve(__dirname, '..', '..', '..', '..', 'database', 'migrations', '1798156800000_sepay-auto-topup-inbox.sql'), 'utf8');
export const SEPAY_UP_SQL = (sql.split('-- Down Migration')[0] as string).replace('-- Up Migration', '');
export const SEPAY_DOWN_SQL = sql.split('-- Down Migration')[1] as string;
