import { describe, expect, it } from '@jest/globals';
import {
  ArgumentsHost,
  BadRequestException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import {
  ActivationStateError,
  AdminAuthRateLimitError,
  APP_ERROR_DEFINITIONS,
  AppError,
  AppErrorCode,
  TechnicalError,
} from '../common/app-errors';
import { PublicRateLimitedError } from './public-rate-limited-error';
import { CryptoError } from '../crypto/crypto-error';
import { JsonLogger, LOG_META_WHITELIST } from '../logging/json-logger';
import { JsonValidationError } from '../shared/json/safe-json';
import { TransactionError } from '../transaction/transaction-error';
import { AllExceptionsFilter } from './all-exceptions.filter';

const SECRET = 'SECRET_MARKER_FILTER_91c2';
const REQUEST_ID = '11111111-2222-4333-8444-555555555555';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface Reply {
  body: { error: { code: string; message: string; request_id: string; details: object } };
  status: number;
}

function run(exception: unknown, request: { requestId?: string; method?: string; originalUrl?: string; route?: { path?: unknown } } = {
  requestId: REQUEST_ID,
  method: 'GET',
}): { reply: Reply; logs: string[]; headers: Array<[string, string]> } {
  const logs: string[] = [];
  const headers: Array<[string, string]> = [];
  const replies: Reply[] = [];
  const adapterHost = {
    httpAdapter: {
      setHeader: (_response: unknown, name: string, value: string) => {
        headers.push([name, value]);
      },
      reply: (_response: unknown, body: Reply['body'], status: number) => {
        replies.push({ body, status });
      },
    },
  } as unknown as HttpAdapterHost;
  const host = {
    switchToHttp: () => ({ getRequest: () => request, getResponse: () => ({}) }),
  } as unknown as ArgumentsHost;
  const logger = new JsonLogger((line) => {
    logs.push(line);
  });

  new AllExceptionsFilter(adapterHost, logger).catch(exception, host);

  const reply = replies[0];
  if (reply === undefined) {
    throw new Error('the filter did not reply');
  }
  return { reply, logs, headers };
}

describe('AllExceptionsFilter — Retry-After (administration rate limit)', () => {
  it('sends Retry-After only for the typed AdminAuthRateLimitError, with its integer seconds', () => {
    const { reply, headers } = run(new AdminAuthRateLimitError(42));
    expect(reply.status).toBe(429);
    expect(reply.body.error.code).toBe('ADMIN_AUTH_RATE_LIMITED');
    expect(reply.body.error.message).toBe(APP_ERROR_DEFINITIONS.ADMIN_AUTH_RATE_LIMITED.message);
    expect(reply.body.error.details).toEqual({});
    expect(headers).toEqual([['Retry-After', '42']]);
  });

  it('floors an invalid value to 1 second instead of emitting a malformed header', () => {
    for (const value of [0, -5, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(run(new AdminAuthRateLimitError(value)).headers).toEqual([['Retry-After', '1']]);
    }
  });

  it('never sends Retry-After for a plain AppError of the same code or for an impostor', () => {
    expect(run(new AppError('ADMIN_AUTH_RATE_LIMITED')).headers).toEqual([]);
    expect(run(new AppError('OTP_RATE_LIMITED')).headers).toEqual([]);
    const impostor = Object.assign(new Error('x'), { status: 429, retryAfterSeconds: 99, headers: { 'Retry-After': '99' } });
    const { reply, headers } = run(impostor);
    expect(reply.status).toBe(429);
    expect(headers).toEqual([]);
  });
});

describe('AllExceptionsFilter — Retry-After (public per-address limit)', () => {
  it('sends Retry-After with the typed integer seconds and keeps the standard 429 envelope', () => {
    const { reply, headers } = run(new PublicRateLimitedError(17));
    expect(reply.status).toBe(429);
    expect(reply.body).toEqual({
      error: { code: 'TOO_MANY_REQUESTS', message: 'Too many requests', request_id: REQUEST_ID, details: {} },
    });
    expect(headers).toEqual([['Retry-After', '17']]);
  });

  it('a plain 429 HttpException (not the typed class) still has the same envelope and no Retry-After', () => {
    const { reply, headers } = run(new HttpException('Too Many Requests', 429));
    expect(reply.status).toBe(429);
    expect(reply.body.error.code).toBe('TOO_MANY_REQUESTS');
    expect(headers).toEqual([]);
  });
});

describe('AllExceptionsFilter', () => {
  it('returns 503 SERVICE_UNAVAILABLE in the documented envelope', () => {
    const { reply } = run(new ServiceUnavailableException());
    expect(reply.status).toBe(503);
    expect(reply.body).toEqual({
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: 'Service unavailable',
        request_id: REQUEST_ID,
        details: {},
      },
    });
  });

  it('returns 404 NOT_FOUND without echoing the exception message', () => {
    const { reply, logs } = run(new NotFoundException(`Cannot GET /${SECRET}`));
    expect(reply.status).toBe(404);
    expect(reply.body.error.code).toBe('NOT_FOUND');
    expect(reply.body.error.message).toBe('Not found');
    expect(reply.body.error.request_id).toBe(REQUEST_ID);
    expect(JSON.stringify(reply.body)).not.toContain(SECRET);
    expect(logs.join('\n')).not.toContain(SECRET);
  });

  it('maps an unexpected error to 500 INTERNAL_ERROR and never leaks its message', () => {
    const databaseError = Object.assign(
      new Error(`password authentication failed for user "x" at 10.0.0.5 ${SECRET}`),
      { code: '28P01' },
    );
    const { reply, logs } = run(databaseError);
    expect(reply.status).toBe(500);
    expect(reply.body).toEqual({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
        request_id: REQUEST_ID,
        details: {},
      },
    });
    expect(JSON.stringify(reply.body)).not.toContain(SECRET);
    expect(logs.join('\n')).not.toContain(SECRET);
    expect(logs.join('\n')).not.toContain('10.0.0.5');
  });

  it('treats a thrown non-Error value as 500 without leaking it', () => {
    const { reply, logs } = run(`connection string postgres://u:${SECRET}@h/db`);
    expect(reply.status).toBe(500);
    expect(JSON.stringify(reply.body)).not.toContain(SECRET);
    expect(logs.join('\n')).not.toContain(SECRET);
  });

  it('replaces a custom HttpException message with a fixed one', () => {
    const { reply } = run(new BadRequestException(`bad value ${SECRET}`));
    expect(reply.status).toBe(400);
    expect(reply.body.error.code).toBe('BAD_REQUEST');
    expect(JSON.stringify(reply.body)).not.toContain(SECRET);
  });

  it('honours 4xx statuses raised by the HTTP layer but never a 5xx one', () => {
    expect(run({ status: 400, message: SECRET }).reply.status).toBe(400);
    expect(run({ statusCode: 413 }).reply.body.error.code).toBe('CLIENT_ERROR');
    expect(run({ status: 502, message: SECRET }).reply.status).toBe(500);
  });

  it('generates a UUID request id when none was assigned', () => {
    const { reply } = run(new NotFoundException(), { method: 'GET' });
    expect(reply.body.error.request_id).toMatch(UUID);
  });

  it('logs only whitelisted metadata', () => {
    const { logs } = run(new Error(SECRET));
    expect(logs).toHaveLength(1);
    const entry = JSON.parse(logs[0] ?? '{}') as Record<string, unknown>;
    const allowed = new Set<string>(['time', 'level', 'event', ...LOG_META_WHITELIST]);
    for (const key of Object.keys(entry)) {
      expect(allowed.has(key)).toBe(true);
    }
    expect(entry.event).toBe('request_failed');
    expect(entry.level).toBe('error');
    expect(entry.request_id).toBe(REQUEST_ID);
    expect(entry.status).toBe(500);
    expect(entry.code).toBe('INTERNAL_ERROR');
  });

  it('logs the fixed reason and SQLSTATE of a transaction failure, and never the message of any other error', () => {
    const tx = JSON.parse(run(new TransactionError('DEADLINE_EXCEEDED', '57014')).logs[0] ?? '{}') as Record<string, unknown>;
    expect(tx.status).toBe(503);
    expect(tx.cause).toBe('DEADLINE_EXCEEDED');
    expect(tx.sql_state).toBe('57014');

    for (const other of [new Error(SECRET), new CryptoError('rng_failure'), new TechnicalError('unavailable', SECRET)]) {
      const entry = run(other).logs[0] ?? '';
      expect(entry).not.toContain('"cause"');
      expect(entry).not.toContain(SECRET);
    }
  });

  describe('typed error registry', () => {
    const codes = Object.keys(APP_ERROR_DEFINITIONS) as AppErrorCode[];

    it('registers exactly the foundation codes (six idempotency + unknown transaction outcome), the Auth Core codes, the Shop onboarding codes, the Driver onboarding codes, the Shipper management codes (M03), the shipping fee policy codes (M06-A), the Shop management codes, the administration login codes the ADMIN invitation codes, the administration activation codes, the administration account read code, the USER lock/unlock codes, the staging-fixture registration code and the client registration codes', () => {
      expect([...codes].sort()).toEqual([
        'ACCOUNT_DELETE_BALANCE_REMAINS',
        'ACCOUNT_DELETE_PENDING',
        'ACCOUNT_DELETE_RATE_LIMITED',
        'ACCOUNT_DISABLED',
        'ACCOUNT_ERASURE_BLOCKED',
        'ACCOUNT_ERASURE_CONSENT_REQUIRED',
        'ACCOUNT_RECOVERY_AVAILABLE',
        'ADDRESS_CHANGE_ALREADY_PENDING',
        'ADDRESS_CHANGE_NOT_FOUND',
        'ADDRESS_CHANGE_NOT_PENDING',
        'ADDRESS_CHANGE_NOT_PERMITTED',
        'ADJUSTMENT_HISTORY_REVIEW_REQUIRED',
        'ADMIN_ACCESS_NOT_FOUND',
        'ADMIN_ACCESS_STATE_CONFLICT',
        'ADMIN_ACCESS_VERSION_CONFLICT',
        'ADMIN_ACTION_NOT_ALLOWED',
        'ADMIN_ACTIVATION_LINK_INVALID',
        'ADMIN_ACTIVATION_SESSION_INVALID',
        'ADMIN_ACTIVATION_STEP_INVALID',
        'ADMIN_AUTH_RATE_LIMITED',
        'ADMIN_CSRF_INVALID',
        'ADMIN_ENROLLMENT_NOT_ALLOWED',
        'ADMIN_FORBIDDEN',
        'ADMIN_INPUT_INVALID',
        'ADMIN_INVITATION_NOT_FOUND',
        'ADMIN_INVITATION_NOT_PENDING',
        'ADMIN_INVITATION_NOT_REPLAYABLE',
        'ADMIN_INVITATION_PENDING_EXISTS',
        'ADMIN_PHONE_CONFLICT',
        'ADMIN_PREAUTH_INVALID',
        'ADMIN_SESSION_INVALID',
        'ADMIN_STEP_UP_REQUIRED',
        'ADMIN_TOTP_INVALID',
        'ADMIN_VERSION_CONFLICT',
        'AFTER_PICKUP_NO_CANCEL',
        'ANOMALY_CASE_NOT_FOUND',
        'AUTH_REGISTRATION_UNAVAILABLE',
        'AUTH_RESULT_NOT_REPLAYABLE',
        'BACKUP_RUN_OPEN',
        'BANK_OTP_MISMATCH',
        'BANK_SNAPSHOT_STALE',
        'BANK_TRANSACTION_ALREADY_RECORDED',
        'BUSINESS_CHAT_RATE_LIMITED',
        'BUSINESS_PUSH_NOT_CONFIGURED',
        'BUSINESS_REQUEST_CLOSED',
        'BUSINESS_REQUEST_NOT_FOUND',
        'CANCEL_NOT_ALLOWED',
        'CANNOT_CHANGE_AFTER_PICKUP',
        'COMMISSION_POLICY_VERSION_CONFLICT',
        'COMPLAINT_ATTACHMENT_INVALID',
        'COMPLAINT_ATTACHMENT_LIMIT',
        'COMPLAINT_ATTACHMENT_NOT_FOUND',
        'COMPLAINT_FORBIDDEN',
        'COMPLAINT_NOT_FOUND',
        'COMPLAINT_STATE_CONFLICT',
        'COMPLAINT_TARGET_NOT_FOUND',
        'CONSENT_VERSION_UNSUPPORTED',
        'CURRENT_PASSWORD_INVALID',
        'CUSTOMER_ADDRESS_NOT_FOUND',
        'DELIVERY_ALREADY_TAKEN',
        'DELIVERY_DIRECT_CREATE_DISABLED',
        'DELIVERY_INPUT_INVALID',
        'DELIVERY_NOT_ELIGIBLE',
        'DELIVERY_NOT_FOUND',
        'DELIVERY_SEARCH_EXPIRED',
        'DELIVERY_STATE_CONFLICT',
        'DESTINATION_NOT_CONFIRMED',
        'DEVICE_PROOF_EXPIRED',
        'DEVICE_PROOF_INVALID',
        'DEVICE_PROOF_REQUIRED',
        'DEVICE_PROOF_UNSUPPORTED',
        'DEVICE_RATE_LIMITED',
        'DRIVER_BANK_NOT_VERIFIED',
        'DRIVER_FUNDING_REQUIRED',
        'DRIVER_HAS_ACTIVE_WORK',
        'DRIVER_LOCATION_NOT_READY',
        'DRIVER_NOT_ACTIVE',
        'DRIVER_NOT_FOUND',
        'DRIVER_PENDING_APPROVAL',
        'DRIVER_PROFILE_EXISTS',
        'DRIVER_PROFILE_INCOMPLETE',
        'DRIVER_PROFILE_LOCKED',
        'DRIVER_SELF_ACTION_FORBIDDEN',
        'DRIVER_STATE_CONFLICT',
        'DRIVER_WALLET_NOT_READY',
        'DRIVER_WALLET_NOT_SETTLED',
        'DROPOFF_PIN_MISSING',
        'EINVOICE_ALREADY_AT_PROVIDER',
        'EINVOICE_DAY_PASSED',
        'EINVOICE_JOB_NOT_FOUND',
        'EINVOICE_JOB_STATE_CONFLICT',
        'EINVOICE_NOT_READY',
        'EINVOICE_NUMBER_DUPLICATE',
        'EINVOICE_PROVIDER_UNREACHABLE',
        'EINVOICE_SWITCH_OFF',
        'FEE_ANSWER_EXPIRED',
        'FEE_LOCKED',
        'FEE_NOT_CONFIRMED',
        'FEE_REQUIRED',
        'FINANCE_ADMIN_NOT_FOUND',
        'FINANCE_BANK_ACCOUNT_EXISTS',
        'FINANCE_BANK_ACCOUNT_NOT_FOUND',
        'FINANCE_BANK_ACCOUNT_STATE_CONFLICT',
        'FINANCE_GRANT_STATE_CONFLICT',
        'FINANCE_VERSION_CONFLICT',
        'GATEWAY_ACK_CONFLICT',
        'GATEWAY_CLAIM_CONFLICT',
        'GATEWAY_JOB_NOT_FOUND',
        'GATEWAY_UNAUTHORIZED',
        'IDEMPOTENCY_BUSY',
        'IDEMPOTENCY_KEY_REQUIRED',
        'IDEMPOTENCY_KEY_REUSED',
        'IDEMPOTENCY_KEY_UNAVAILABLE',
        'IDEMPOTENCY_REPLAY_EXPIRED',
        'INVALID_BUSINESS_HOURS',
        'INVALID_CREDENTIALS',
        'INVALID_IDEMPOTENCY_KEY',
        'INVALID_MENU_IMAGE',
        'INVALID_PHONE',
        'INVALID_SERVICE_AREA',
        'INVALID_SHOP_BANNER',
        'INVALID_SHOP_LOGO',
        'INVOICE_BUYER_INVALID',
        'LOGIN_RATE_LIMITED',
        'MARKET_ADDRESS',
        'MARKET_BANNED_TERM',
        'MARKET_BLOCKED',
        'MARKET_CLOSED',
        'MARKET_LIMIT',
        'MARKET_STORAGE_UNAVAILABLE',
        'MARKET_UNAVAILABLE',
        'MARKET_USE_BY',
        'MENU_CATEGORY_NAME_TAKEN',
        'MENU_CATEGORY_NAME_TAKEN_INACTIVE',
        'MENU_CATEGORY_NOT_AVAILABLE',
        'MENU_CATEGORY_NOT_FOUND',
        'MENU_CATEGORY_VERSION_CONFLICT',
        'MENU_IMAGE_NOT_FOUND',
        'MENU_ITEM_NOT_FOUND',
        'MENU_LIMIT_REACHED',
        'MENU_REVIEW_NOT_PENDING',
        'MENU_TERM_NOT_FOUND',
        'MENU_VISIBLE_LIMIT_REACHED',
        'NOTIFICATION_NOT_FOUND',
        'OPS_ARTIFACT_INVALID',
        'OPS_ARTIFACT_UNAVAILABLE',
        'OPS_DEPLOY_NOT_FOUND',
        'OPS_DEPLOY_STATE_CONFLICT',
        'OPS_DISCORD_NOT_CONFIGURED',
        'OPS_INCIDENT_NOT_FOUND',
        'OPS_INCIDENT_STATE_CONFLICT',
        'OPS_INGEST_UNAUTHORIZED',
        'OPS_MAINTENANCE_INVALID',
        'OPS_MAINTENANCE_NOT_FOUND',
        'OPS_RELEASE_CONFLICT',
        'OPS_RELEASE_NOT_FOUND',
        'OPS_RELEASE_WITHDRAW_BLOCKED',
        'OPS_SECRET_UNAVAILABLE',
        'OPS_SETTINGS_INVALID',
        'OPS_TARGET_NOT_FOUND',
        'OPS_UPDATE_NOT_READY',
        'OPS_WEBHOOK_INVALID',
        'ORDER_ADDRESS_INVALID',
        'ORDER_CART_CHANGED',
        'ORDER_CART_OTHER_SHOP',
        'ORDER_CHANGE_REASON_REQUIRED',
        'ORDER_CHAT_CLOSED',
        'ORDER_CHAT_EXPIRED',
        'ORDER_CHAT_NOT_PARTICIPANT',
        'ORDER_CHAT_RATE_LIMITED',
        'ORDER_EDIT_LOCKED',
        'ORDER_EMPTY',
        'ORDER_INPUT_INVALID',
        'ORDER_NOT_CONFIRMED',
        'ORDER_NOT_FOUND',
        'ORDER_OPEN_LIMIT_REACHED',
        'ORDER_OWN_SHOP',
        'ORDER_PARAMETER_VERSION_CONFLICT',
        'ORDER_PAYMENT_INVALID',
        'ORDER_PAYMENT_LOCKED',
        'ORDER_QUOTE_CHANGED',
        'ORDER_QUOTE_REQUIRED',
        'ORDER_RATE_LIMITED',
        'ORDER_SCHEDULE_INVALID',
        'ORDER_SHOP_NOT_OPEN',
        'ORDER_STATE_CONFLICT',
        'OTP_ALREADY_USED',
        'OTP_EXPIRED',
        'OTP_INVALID',
        'OTP_LOCKED',
        'OTP_POLICY_VERSION_CONFLICT',
        'OTP_RATE_LIMITED',
        'OUT_OF_PRICE_RANGE',
        'PASSWORD_RESET_DISABLED',
        'PHONE_ALREADY_REGISTERED',
        'PHONE_VERIFICATION_NOT_REQUIRED',
        'PHONE_VERIFICATION_REQUIRED',
        'PICKUP_OUTSIDE_SERVICE_AREA',
        'PICKUP_PIN_MISSING',
        'POLICY_NOT_CONFIGURED',
        'RECALL_BLOCKED_GOODS_OUT',
        'RECONSIDERATION_EXPIRED',
        'RECONSIDERATION_NOT_AVAILABLE',
        'REPORT_EXPORT_EXPIRED',
        'REPORT_EXPORT_LIMIT',
        'REPORT_EXPORT_NOT_FOUND',
        'REPORT_EXPORT_NOT_READY',
        'RESTORE_BACKUP_NOT_FOUND',
        'RESTORE_BACKUP_NOT_USABLE',
        'RESTORE_REQUEST_NOT_FOUND',
        'RESTORE_REQUEST_OPEN',
        'RESTORE_REQUEST_STATE_CONFLICT',
        'REVIEW_ALREADY_EXISTS',
        'REVIEW_NOT_ELIGIBLE',
        'REVIEW_NOT_FOUND',
        'REVIEW_TARGET_NOT_FOUND',
        'ROLE_NOT_AVAILABLE',
        'ROUTE_TIMEOUT',
        'ROUTE_UNAVAILABLE',
        'SERVICE_AREA_CODE_CONFLICT',
        'SERVICE_AREA_IMPACT_CONFIRM_REQUIRED',
        'SERVICE_AREA_NOT_FOUND',
        'SESSION_EXPIRED',
        'SESSION_INVALID',
        'SESSION_REVOKED',
        'SHIPPER_FAIL_NOT_ALLOWED',
        'SHIPPING_DRAFT_EMPTY',
        'SHIPPING_DRAFT_VERSION_CONFLICT',
        'SHIPPING_ELIGIBILITY_VERSION_CONFLICT',
        'SHIPPING_POLICY_INVALID',
        'SHIPPING_POLICY_UNCHANGED',
        'SHOP_BANK_NOT_FOUND',
        'SHOP_BANNER_TOO_LARGE',
        'SHOP_DISABLED',
        'SHOP_HAS_OPEN_WORK',
        'SHOP_LOGO_TOO_LARGE',
        'SHOP_NOT_FOUND',
        'SHOP_ONBOARDING_EXISTS',
        'SHOP_PROFILE_INCOMPLETE',
        'SHOP_ROLE_REQUIRED',
        'SHOP_STATE_CONFLICT',
        'SHOP_UNAVAILABLE',
        'SHOP_WALLET_DEBT_BLOCKED',
        'SHOP_WALLET_NOT_SETTLED',
        'SHOP_WITHDRAWAL_OPEN',
        'SYSTEM_SETTING_VERSION_CONFLICT',
        'TOPUP_ACCOUNT_NOT_RECEIVING',
        'TOPUP_AMOUNT_BELOW_MINIMUM',
        'TOPUP_NOT_ALLOWED_WHEN_CLOSING',
        'TOPUP_RECEIVING_ACCOUNT_NOT_CONFIGURED',
        'TOPUP_REQUEST_NOT_FOUND',
        'TOPUP_REQUEST_STATE_CONFLICT',
        'TOPUP_WALLET_LIMIT_EXCEEDED',
        'TRANSACTION_OUTCOME_UNKNOWN',
        'USER_ACCOUNT_ACTIVITY_UNVERIFIED',
        'USER_ACCOUNT_ALREADY_IN_STATE',
        'USER_ACCOUNT_ANONYMIZED',
        'USER_ACCOUNT_HAS_ACTIVE_WORK',
        'USER_ACCOUNT_IMPACT_REVIEW_REQUIRED',
        'USER_ACCOUNT_VERSION_CONFLICT',
        'USER_NOT_AVAILABLE',
        'VERIFICATION_PROOF_INVALID',
        'VERIFICATION_PROOF_USED',
        'VERIFICATION_PURPOSE_MISMATCH',
        'VERSION_CONFLICT',
        'WALLET_FEE_PARAMETER_VERSION_CONFLICT',
        'WALLET_PARAMETER_VERSION_CONFLICT',
        'WITHDRAWAL_AMOUNT_BELOW_MINIMUM',
        'WITHDRAWAL_BANK_NOT_VERIFIED',
        'WITHDRAWAL_EVIDENCE_MISMATCH',
        'WITHDRAWAL_INSUFFICIENT_AVAILABLE',
        'WITHDRAWAL_NOT_FOUND',
        'WITHDRAWAL_NOT_OWNER',
        'WITHDRAWAL_ONLY_WHEN_CLOSING',
        'WITHDRAWAL_STATE_CONFLICT',
        'ZALO_LINK_CONFLICT',
        'ZALO_LINK_PASSWORD_REQUIRED',
        'ZALO_NOT_CONFIGURED',
        'ZALO_ORDERING_DISABLED',
        'ZALO_SESSION_FORBIDDEN',
        'ZALO_TOKEN_INVALID',
        'ZALO_UNAVAILABLE',
      ]);
    });

    it.each(codes)('preserves %s with its fixed status and message', (code) => {
      const { reply, logs } = run(new AppError(code));
      expect(reply.status).toBe(APP_ERROR_DEFINITIONS[code].status);
      expect(reply.body).toEqual({
        error: {
          code,
          message: APP_ERROR_DEFINITIONS[code].message,
          request_id: REQUEST_ID,
          details: {},
        },
      });
      const entry = JSON.parse(logs[0] ?? '{}') as Record<string, unknown>;
      expect(entry.code).toBe(code);
      expect(entry.error_class).toBe('AppError');
    });

    it('puts the safe state details of the typed activation state error in the envelope, and only those', () => {
      const { reply } = run(new ActivationStateError({ state: 'OTP_VERIFIED', restartRequired: true }));
      expect(reply.status).toBe(409);
      expect(reply.body.error.code).toBe('ADMIN_ACTIVATION_STEP_INVALID');
      expect(reply.body.error.details).toEqual({ state: 'OTP_VERIFIED', restartRequired: true });
      const impostor = Object.assign(new AppError('ADMIN_ACTIVATION_STEP_INVALID'), { details: { leaked: SECRET } });
      expect(run(impostor).reply.body.error.details).toEqual({});
    });

    it('uses the documented statuses', () => {
      expect(APP_ERROR_DEFINITIONS.IDEMPOTENCY_KEY_REQUIRED.status).toBe(400);
      expect(APP_ERROR_DEFINITIONS.INVALID_IDEMPOTENCY_KEY.status).toBe(400);
      expect(APP_ERROR_DEFINITIONS.IDEMPOTENCY_KEY_REUSED.status).toBe(409);
      expect(APP_ERROR_DEFINITIONS.IDEMPOTENCY_BUSY.status).toBe(409);
      expect(APP_ERROR_DEFINITIONS.IDEMPOTENCY_REPLAY_EXPIRED.status).toBe(409);
      expect(APP_ERROR_DEFINITIONS.IDEMPOTENCY_KEY_UNAVAILABLE.status).toBe(503);
      expect(APP_ERROR_DEFINITIONS.TRANSACTION_OUTCOME_UNKNOWN.status).toBe(503);
    });

    it('never reflects a code, message or details supplied by an arbitrary exception', () => {
      const impostor = Object.assign(new Error(`message ${SECRET}`), {
        code: 'IDEMPOTENCY_BUSY',
        status: 409,
        statusCode: 409,
        details: { leaked: SECRET },
        response: { code: 'IDEMPOTENCY_KEY_REUSED', message: SECRET },
      });
      const { reply, logs } = run(impostor);
      expect(reply.body.error.code).toBe('CONFLICT');
      expect(reply.body.error.message).toBe('Conflict');
      expect(reply.body.error.details).toEqual({});
      expect(JSON.stringify(reply.body)).not.toContain(SECRET);
      expect(logs.join('\n')).not.toContain(SECRET);
      expect(JSON.parse(logs[0] ?? '{}')).toMatchObject({ code: 'CONFLICT' });
    });

    it('does not trust an object that only imitates AppError', () => {
      const fake = { code: 'IDEMPOTENCY_KEY_REUSED', status: 409, message: SECRET };
      expect(run(fake).reply.body.error.code).toBe('CONFLICT');
      const fakeError = Object.assign(new Error(SECRET), { name: 'AppError', code: 'IDEMPOTENCY_BUSY' });
      const { reply } = run(fakeError);
      expect(reply.status).toBe(500);
      expect(reply.body.error.code).toBe('INTERNAL_ERROR');
    });

    it('does not let an HttpException choose its own public code or message', () => {
      const exception = new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REUSED',
        message: SECRET,
        details: { leaked: SECRET },
      });
      const { reply } = run(exception);
      expect(reply.body.error.code).toBe('BAD_REQUEST');
      expect(JSON.stringify(reply.body)).not.toContain(SECRET);
    });

    it('collapses infrastructure failures into the generic envelopes', () => {
      const unavailable = run(new TransactionError('DEADLINE_EXCEEDED', '57014'));
      expect(unavailable.reply.status).toBe(503);
      expect(unavailable.reply.body.error.code).toBe('SERVICE_UNAVAILABLE');
      expect(unavailable.reply.body.error.message).toBe('Service unavailable');

      for (const failure of [
        new TransactionError('CONTEXT_CLOSED'),
        new CryptoError('authentication_failed'),
        new JsonValidationError('secret_key'),
        new TechnicalError('internal', SECRET),
      ]) {
        const { reply, logs } = run(failure);
        expect(reply.status).toBe(500);
        expect(reply.body.error.code).toBe('INTERNAL_ERROR');
        expect(JSON.stringify(reply.body)).not.toContain('authentication_failed');
        expect(JSON.stringify(reply.body)).not.toContain(SECRET);
        expect(logs.join('\n')).not.toContain(SECRET);
      }
    });

    it('logs only allow-listed error classes, never an arbitrary class name', () => {
      class SECRET_MARKER_CLASS_NAME extends Error {}
      const { logs } = run(new SECRET_MARKER_CLASS_NAME('x'));
      const entry = JSON.parse(logs[0] ?? '{}') as Record<string, unknown>;
      expect(entry.error_class).toBe('UnknownError');
      expect(logs.join('\n')).not.toContain('SECRET_MARKER_CLASS_NAME');
    });
  });
});


describe('M13 safe registered route correlation', () => {
  it('records the route template without actual path IDs, query, or exception text', () => {
    const { logs } = run(new Error(SECRET), { requestId: REQUEST_ID, method: 'POST',
      originalUrl: '/v1/driver/wallet/topup-requests/' + SECRET + '?token=' + SECRET,
      route: { path: '/v1/driver/wallet/topup-requests/:id' } });
    const entry = JSON.parse(logs[0]!) as Record<string, unknown>;
    expect(entry).toMatchObject({ route: '/v1/driver/wallet/topup-requests/:id', app: 'SHIP', module: 'M04', request_id: REQUEST_ID });
    expect(logs.join('')).not.toContain(SECRET);
    const unmatched = run(new Error(SECRET), { requestId: REQUEST_ID, originalUrl: '/v1/' + SECRET });
    expect(JSON.parse(unmatched.logs[0]!).route).toBeUndefined();
  });
});
