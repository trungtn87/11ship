import { readFileSync } from 'node:fs';
import path from 'node:path';

const sql = readFileSync(path.resolve(__dirname, '..', '..', '..', '..', 'database', 'migrations', '1795651200000_password-client-sessions.sql'), 'utf8');
export const PASSWORD_SESSION_UP_SQL = (sql.split('-- Down Migration')[0] as string).replace('-- Up Migration', '');
export const PASSWORD_SESSION_DOWN_SQL = sql.split('-- Down Migration')[1] as string;
