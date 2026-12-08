
export const TEST_SMS_PURPOSES = ['REGISTER', 'RESET_PASSWORD', 'ADMIN_ACTIVATION'] as const;
export type TestSmsPurpose = (typeof TEST_SMS_PURPOSES)[number];

export function isTestSmsPurpose(value: unknown): value is TestSmsPurpose {
  return typeof value === 'string' && (TEST_SMS_PURPOSES as readonly string[]).includes(value);
}

export const TEST_SMS_CHANNEL = 'SIMULATED_SMS' as const;

export const TEST_SMS_RETENTION_MS = 10 * 60 * 1000;
export const TEST_SMS_CAPACITY = 100;

export const TEST_SMS_LIST_LIMIT_DEFAULT = 20;
export const TEST_SMS_LIST_LIMIT_MAX = 20;

export const TEST_SMS_PROTOCOL_VERSION = 1;

export const TEST_SMS_LOOPBACK_HOST = '127.0.0.1';

export interface TestSmsMessage {
  readonly messageId: string;
  readonly purpose: TestSmsPurpose;
  readonly phoneNormalized: string;
  readonly otp: string;
  readonly receivedAt: string;
  readonly channel: typeof TEST_SMS_CHANNEL;
}

export const TEST_SMS_BUCKET_CAPACITY = 10;
export const TEST_SMS_BUCKET_REFILL_PER_SECOND = 1;

export const TEST_SMS_STARTUP_CODES = [
  'TEST_INBOX_NOT_LOCAL',
  'TEST_INBOX_REPO_UNRESOLVED',
  'TEST_INBOX_STATE_NOT_PRIVATE',
  'TEST_INBOX_STATE_IN_USE',
  'TEST_INBOX_STATE_WRITE_FAILED',
  'TEST_INBOX_LISTENER_FAILED',
  'TEST_INBOX_PLATFORM_UNSUPPORTED',
] as const;
export type TestSmsStartupCode = (typeof TEST_SMS_STARTUP_CODES)[number];

export class TestSmsStartupError extends Error {
  readonly code: TestSmsStartupCode;

  constructor(code: TestSmsStartupCode) {
    super(`The test SMS inbox could not start (${code})`);
    this.name = 'TestSmsStartupError';
    this.code = code;
  }
}
