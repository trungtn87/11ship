import { readFileSync } from 'node:fs';
import path from 'node:path';

export const SHIPPER_MIGRATION_NAME = '1793318400000_create-shipper-management';
const file = path.resolve(__dirname, '..', '..', '..', '..', 'database', 'migrations', `${SHIPPER_MIGRATION_NAME}.sql`);
const sql = readFileSync(file, 'utf8');
export const SHIPPER_UP_SQL = (sql.split('-- Down Migration')[0] as string).replace('-- Up Migration', '');
export const SHIPPER_DOWN_SQL = sql.split('-- Down Migration')[1] as string;
