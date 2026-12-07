import { readFileSync } from 'node:fs';
import path from 'node:path';

const sql = readFileSync(path.resolve(__dirname, '..', '..', '..', '..', 'database', 'migrations', '1797638400000_admin-order-cancel-right.sql'), 'utf8');
export const ORDER_CANCEL_RIGHT_UP_SQL = (sql.split('-- Down Migration')[0] as string).replace('-- Up Migration', '');
export const ORDER_CANCEL_RIGHT_DOWN_SQL = sql.split('-- Down Migration')[1] as string;
