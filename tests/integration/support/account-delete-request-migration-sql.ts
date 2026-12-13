import { readFileSync } from 'node:fs';
import path from 'node:path';

const sql = readFileSync(path.resolve(__dirname, '..', '..', '..', '..', 'database', 'migrations', '1797724800000_account-delete-request.sql'), 'utf8');
export const ACCOUNT_DELETE_REQUEST_UP_SQL = (sql.split('-- Down Migration')[0] as string).replace('-- Up Migration', '');
export const ACCOUNT_DELETE_REQUEST_DOWN_SQL = sql.split('-- Down Migration')[1] as string;
