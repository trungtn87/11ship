import { readFileSync } from 'node:fs';
import path from 'node:path';

export const V11_MIGRATION_NAME = '1793836800000_m06-v1-1-three-tiers-agreement';
const file = path.resolve(__dirname, '..', '..', '..', '..', 'database', 'migrations', `${V11_MIGRATION_NAME}.sql`);
const sql = readFileSync(file, 'utf8');
export const V11_UP_SQL = (sql.split('-- Down Migration')[0] as string).replace('-- Up Migration', '');
export const V11_DOWN_SQL = sql.split('-- Down Migration')[1] as string;
