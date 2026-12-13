import { readFileSync } from 'node:fs';
import path from 'node:path';

export const M11_MIGRATION_NAME = '1794355200000_create-m11-reviews-complaints';
const file = path.resolve(__dirname, '..', '..', '..', '..', 'database', 'migrations', `${M11_MIGRATION_NAME}.sql`);
const sql = readFileSync(file, 'utf8');
export const M11_UP_SQL = (sql.split('-- Down Migration')[0] as string).replace('-- Up Migration', '');
export const M11_DOWN_SQL = sql.split('-- Down Migration')[1] as string;
