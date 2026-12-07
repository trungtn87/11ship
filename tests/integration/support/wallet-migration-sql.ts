import { readFileSync } from 'node:fs';
import path from 'node:path';

export const WALLET_MIGRATION_NAME = '1793404800000_create-driver-wallet-core';
const file = path.resolve(__dirname, '..', '..', '..', '..', 'database', 'migrations', `${WALLET_MIGRATION_NAME}.sql`);
const sql = readFileSync(file, 'utf8');
export const WALLET_UP_SQL = (sql.split('-- Down Migration')[0] as string).replace('-- Up Migration', '');
export const WALLET_DOWN_SQL = sql.split('-- Down Migration')[1] as string;

export const TOPUP_MIGRATION_NAME = '1793577600000_create-wallet-topup-sources';
const topupFile = path.resolve(__dirname, '..', '..', '..', '..', 'database', 'migrations', `${TOPUP_MIGRATION_NAME}.sql`);
const topupSql = readFileSync(topupFile, 'utf8');
export const TOPUP_UP_SQL = (topupSql.split('-- Down Migration')[0] as string).replace('-- Up Migration', '');
export const TOPUP_DOWN_SQL = topupSql.split('-- Down Migration')[1] as string;

export const FINANCE_MIGRATION_NAME = '1793923200000_create-admin-finance-grants';
const financeFile = path.resolve(__dirname, '..', '..', '..', '..', 'database', 'migrations', `${FINANCE_MIGRATION_NAME}.sql`);
const financeSql = readFileSync(financeFile, 'utf8');
export const FINANCE_UP_SQL = (financeSql.split('-- Down Migration')[0] as string).replace('-- Up Migration', '');
export const FINANCE_DOWN_SQL = financeSql.split('-- Down Migration')[1] as string;

export const POSTING_MIGRATION_NAME = '1794009600000_open-topup-ledger-gate';
const postingFile = path.resolve(__dirname, '..', '..', '..', '..', 'database', 'migrations', `${POSTING_MIGRATION_NAME}.sql`);
const postingSql = readFileSync(postingFile, 'utf8');
export const POSTING_UP_SQL = (postingSql.split('-- Down Migration')[0] as string).replace('-- Up Migration', '');
export const POSTING_DOWN_SQL = postingSql.split('-- Down Migration')[1] as string;
