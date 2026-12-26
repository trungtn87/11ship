import { readFileSync } from 'node:fs';
import path from 'node:path';

const sql = readFileSync(path.resolve(__dirname, '..', '..', '..', '..', 'database', 'migrations', '1801180800000_withdrawal-evidence-correction.sql'), 'utf8');
export const CORRECTION_UP_SQL = (sql.split('-- Down Migration')[0] as string).replace('-- Up Migration', '');
export const CORRECTION_DOWN_SQL = sql.split('-- Down Migration')[1] as string;
