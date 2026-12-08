import { readFileSync } from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './test-helpers';

const DIR = path.join(REPO_ROOT, 'database', 'migrations');
const FILES = [
  '1792281600000_create-admin-activation.sql',
  '1792368000000_extend-admin-auth-limits-activation.sql',
  '1792454400000_create-admin-membership-origin-guard.sql',
  '1792627200000_allow-staging-fixture-account-origin.sql',
  '1792713600000_allow-test-unverified-account-origin.sql',
  '1792800000000_add-admin-activation-phone-verification-mode.sql',
] as const;

const parts = FILES.map((file) => {
  const sql = readFileSync(path.join(DIR, file), 'utf8');
  return { up: (sql.split('-- Down Migration')[0] as string).replace('-- Up Migration', ''), down: sql.split('-- Down Migration')[1] as string };
});

export const ACTIVATION_DOWN_SQL: readonly string[] = [...parts].reverse().map((part) => part.down);
export const ACTIVATION_UP_SQL: readonly string[] = parts.map((part) => part.up);
