import { readFileSync } from 'node:fs';
import path from 'node:path';

export const M07_MIGRATION_NAME = '1794096000000_create-m07-delivery';
const file = path.resolve(__dirname, '..', '..', '..', '..', 'database', 'migrations', `${M07_MIGRATION_NAME}.sql`);
const sql = readFileSync(file, 'utf8');
export const M07_UP_SQL = (sql.split('-- Down Migration')[0] as string).replace('-- Up Migration', '');
export const M07_DOWN_SQL = sql.split('-- Down Migration')[1] as string;
