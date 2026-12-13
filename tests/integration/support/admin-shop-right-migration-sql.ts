import { readFileSync } from 'node:fs';
import path from 'node:path';

const sql = readFileSync(path.resolve(__dirname, '..', '..', '..', '..', 'database', 'migrations', '1796256000000_admin-shop-manage-right.sql'), 'utf8');
export const SHOP_RIGHT_UP_SQL = (sql.split('-- Down Migration')[0] as string).replace('-- Up Migration', '');
export const SHOP_RIGHT_DOWN_SQL = sql.split('-- Down Migration')[1] as string;
