import { readFileSync } from 'node:fs';
import path from 'node:path';

const sql = readFileSync(path.resolve(__dirname, '..', '..', '..', '..', 'database', 'migrations', '1796428800000_create-otp-policy.sql'), 'utf8');
export const OTP_POLICY_UP_SQL = (sql.split('-- Down Migration')[0] as string).replace('-- Up Migration', '');
export const OTP_POLICY_DOWN_SQL = 'DROP TABLE app.otp_ip_requests; DROP TABLE app.otp_policy_changes; DROP TABLE app.otp_policy;';
