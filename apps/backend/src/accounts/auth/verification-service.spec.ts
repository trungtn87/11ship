import { describe, expect, it } from '@jest/globals';
import { StandaloneAuditRecorder } from '../../platform/audit/standalone-audit-recorder';
import { AppError, OtpRefusalError, TechnicalError } from '../../platform/common/app-errors';
import { AuthConfig, OtpHmacKey } from '../../platform/config/auth-config';
import { fakeTransactions } from './auth-fakes.fixture';
import { computeOtpDigest } from './otp';
import { OtpProvider } from './otp-provider';
import { OtpPolicy, OtpPolicyRepository } from './otp-policy-repository';
import { SystemSettingsReader } from '../../admin/system-settings/system-settings-reader';
import { ProofRow, VerificationRepository, VerificationRow, VerificationStatus } from './verification-repository';
import { OtpRequestOnce, VerificationService } from './verification-service';
import { DRIVER_BANK_PURPOSE, OTP_QUOTA_PURPOSES, RECOVER_ACCOUNT_PURPOSE, RESET_PASSWORD_ADMIN_PURPOSE, RESET_PASSWORD_PURPOSE, SHOP_BANK_PURPOSE } from './auth-constants';
import { generateToken } from './tokens';

const KEY = new OtpHmacKey(Buffer.alloc(32, 5));
const CONFIG: AuthConfig = {
  otpTtlSeconds: 300,
  otpResendSeconds: 60,
  otpMaxAttempts: 5,
  proofTtlSeconds: 600,
  sessionTtlSeconds: 3600,
  otpHmacKey: KEY,
};
const PHONE = '+84987654321';
const REQUEST_ID = '323e4567-e89b-42d3-a456-426614174000';
const NOW = 1_000_000;
const IP = '203.0.113.7';

const DEFAULT_POLICY: OtpPolicy = {
  values: { cooldown_seconds: 60, max_wrong_attempts: 3, phone_per_hour: 3, phone_per_day: 5, ip_per_hour: 10, global_per_day: 30 },
  quotas: { account_per_day: 100, register_subnet_per_hour: 30 },
  version: 1,
  updatedAtMs: NOW,
  updatedBy: null,
};

interface RequestRig {
  service: VerificationService;
  events: string[];
  inserted: Array<Record<string, unknown>>;
  sent: Array<{ phone: string; otp: string; inTransaction: boolean }>;
  countedPurposes: string[][];
}

function requestRig(
  options: {
    registrationOtpOff?: boolean;
    cooldown?: number;
    phoneHour?: number;
    phoneDay?: number;
    ipHour?: number;
    subnetHour?: number;
    policy?: OtpPolicy;
    providerFails?: boolean;
    providerError?: Error;
    markPending?: boolean;
    readyLanes?: string[];
  } = {},
): RequestRig {
  const { manager, state } = fakeTransactions(NOW);
  const events: string[] = [];
  const inserted: Array<Record<string, unknown>> = [];
  const sent: RequestRig['sent'] = [];
  const ipCounts: number[] = [];
  const countedPurposes: string[][] = [];
  const verifications = {
    lockLane: async () => void events.push('lane.lock'),
    cooldownRemainingSeconds: async (_c: unknown, _phone: string, seconds: number) => {
      events.push(`cooldown:${String(seconds)}`);
      return options.cooldown;
    },
    countPhoneChallenges: async (_c: unknown, _phone: string, window: number, purposes?: readonly string[]) => {
      events.push(`phone.count:${String(window)}`);
      countedPurposes.push([...(purposes ?? [])]);
      return window === 3600 ? (options.phoneHour ?? 0) : (options.phoneDay ?? 0);
    },
    phoneRetryAfter: async () => 120,
    invalidateLive: async () => void events.push('invalidate'),
    insertPendingDelivery: async (_c: unknown, row: Record<string, unknown>) => {
      events.push('insert');
      inserted.push(row);
    },
    markPending: async () => {
      events.push('mark.pending');
      return options.markPending ?? true;
    },
    markDeliveryFailed: async () => void events.push('mark.failed'),
  } as unknown as VerificationRepository;
  const policies = {
    read: async () => {
      events.push('policy');
      return options.policy ?? DEFAULT_POLICY;
    },
    lockIp: async () => void events.push('ip.lock'),
    countIpSince: async () => {
      events.push('ip.count');
      ipCounts.push(ipCounts.length);
      return ipCounts.length === 1 ? (options.ipHour ?? 0) : (options.subnetHour ?? 0);
    },
    ipRetryAfter: async () => 900,
    insertIpRequest: async () => void events.push('ip.insert'),
    pruneIpRequests: async () => void events.push('ip.prune'),
  } as unknown as OtpPolicyRepository;
  const systemSettings = {
    registrationOtpRequired: async () => {
      events.push('setting.registration');
      return options.registrationOtpOff !== true;
    },
  } as unknown as SystemSettingsReader;
  const provider: OtpProvider = {
    sendRegisterOtp: async (phone, otp) => {
      sent.push({ phone, otp, inTransaction: state.inTransaction });
      events.push('send');
      if (options.providerError !== undefined) {
        throw options.providerError;
      }
      if (options.providerFails) {
        throw new Error('SECRET_MARKER_PROVIDER_FAILURE');
      }
    },
    ...(options.readyLanes === undefined
      ? {}
      : {
          assertReady: async (_phone: string, lane: string) => {
            options.readyLanes?.push(lane);
            return { deliverable: true };
          },
          sendResetOtp: async () => undefined,
        }),
  };
  const recorder = { recordBestEffort: async () => undefined } as unknown as StandaloneAuditRecorder;
  return { service: new VerificationService(manager, verifications, recorder, policies, CONFIG, provider, undefined, systemSettings), events, inserted, sent, countedPurposes };
}

async function failureOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('VerificationService.requestOtp (task sections 7 and 11)', () => {
  it('commits the PENDING_DELIVERY row, THEN calls the provider outside any transaction, THEN marks PENDING', async () => {
    const r = requestRig();
    const result = await r.service.requestOtp(PHONE, 'REGISTER', IP);
    expect(r.events).toEqual(['setting.registration', 'lane.lock', 'policy', 'cooldown:60', 'phone.count:3600', 'phone.count:86400', 'ip.lock', 'ip.count', 'ip.lock', 'ip.count', 'ip.insert', 'ip.insert', 'ip.prune', 'invalidate', 'insert', 'send', 'mark.pending']);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.inTransaction).toBe(false);
    expect(result.expires_in_seconds).toBe(300);
    expect(result.resend_after_seconds).toBe(60);
    expect(result.verification_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('stores only the HMAC digest; the plaintext OTP goes to the provider alone', async () => {
    const r = requestRig();
    const result = await r.service.requestOtp(PHONE, 'REGISTER', IP);
    const row = r.inserted[0] as Record<string, unknown>;
    const otp = r.sent[0]?.otp as string;
    expect(otp).toMatch(/^[0-9]{6}$/);
    expect(row.otpDigest).toBe(computeOtpDigest(KEY, result.verification_id, PHONE, 'REGISTER', otp));
    expect(JSON.stringify(row)).not.toContain(otp);
    expect(row).toMatchObject({ phoneNormalized: PHONE, purpose: 'REGISTER', otpTtlSeconds: 300, resendSeconds: 60 });
  });

  it('refuses inside the lane lock while the cooldown holds, calling no provider', async () => {
    const cooling = requestRig({ cooldown: 41 });
    const e2 = await failureOf(() => cooling.service.requestOtp(PHONE, 'REGISTER', IP));
    expect((e2 as AppError).code).toBe('OTP_RATE_LIMITED');
    expect((e2 as OtpRefusalError).details).toEqual({ reason: 'COOLDOWN', retry_after_seconds: 41 });
    expect((e2 as OtpRefusalError).retryAfterSeconds).toBe(41);
    expect(cooling.events).toEqual(['setting.registration', 'lane.lock', 'policy', 'cooldown:60']);
    expect(cooling.sent).toHaveLength(0);
  });

  it('reads the limits from the policy on EVERY request, so a change by SYSTEM applies at once', async () => {
    const changed = requestRig({ policy: { ...DEFAULT_POLICY, values: { ...DEFAULT_POLICY.values, cooldown_seconds: 90 } } });
    const result = await changed.service.requestOtp(PHONE, 'REGISTER', IP);
    expect(changed.events).toContain('cooldown:90');
    expect(result.resend_after_seconds).toBe(90);
    expect(changed.inserted[0]).toMatchObject({ resendSeconds: 90 });
  });

  it.each([
    ['PHONE_HOUR', { phoneHour: 3 }],
    ['PHONE_DAY', { phoneDay: 5 }],
    ['IP_HOUR', { ipHour: 10 }],
  ] as const)('refuses at the %s limit before any challenge is written, with the reason and a retry time', async (reason, options) => {
    const r = requestRig(options);
    const error = await failureOf(() => r.service.requestOtp(PHONE, 'REGISTER', IP));
    expect((error as AppError).code).toBe('OTP_RATE_LIMITED');
    expect((error as OtpRefusalError).details.reason).toBe(reason);
    expect((error as OtpRefusalError).retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(r.events).not.toContain('insert');
    expect(r.events).not.toContain('ip.insert');
    expect(r.sent).toHaveLength(0);
  });

  it('just below every limit is accepted, and the limits come from the policy (a lowered phone hour limit refuses at 1)', async () => {
    const ok = requestRig({ phoneHour: 2, phoneDay: 4, ipHour: 9 });
    await ok.service.requestOtp(PHONE, 'REGISTER', IP);
    expect(ok.sent).toHaveLength(1);
    const lowered = requestRig({ phoneHour: 1, policy: { ...DEFAULT_POLICY, values: { ...DEFAULT_POLICY.values, phone_per_hour: 1 } } });
    expect(((await failureOf(() => lowered.service.requestOtp(PHONE, 'REGISTER', IP))) as OtpRefusalError).details.reason).toBe('PHONE_HOUR');
  });

  it('stores only an HMAC of the client address identity, never the address', async () => {
    const r = requestRig();
    await r.service.requestOtp(PHONE, 'REGISTER', IP);
    expect(JSON.stringify(r.inserted)).not.toContain(IP);
  });

  it('refuses REGISTER at the /24 subnet limit of the policy with the IP_HOUR reason, before any challenge is written', async () => {
    const r = requestRig({ ipHour: 1, subnetHour: 30 });
    const error = await failureOf(() => r.service.requestOtp(PHONE, 'REGISTER', IP));
    expect((error as AppError).code).toBe('OTP_RATE_LIMITED');
    expect((error as OtpRefusalError).details.reason).toBe('IP_HOUR');
    expect(r.events).not.toContain('insert');
    expect(r.events).not.toContain('ip.insert');
    expect(r.sent).toHaveLength(0);
    const lowered = requestRig({ subnetHour: 2, policy: { ...DEFAULT_POLICY, quotas: { ...DEFAULT_POLICY.quotas, register_subnet_per_hour: 2 } } });
    expect(((await failureOf(() => lowered.service.requestOtp(PHONE, 'REGISTER', IP))) as OtpRefusalError).details.reason).toBe('IP_HOUR');
    const below = requestRig({ subnetHour: 29 });
    await below.service.requestOtp(PHONE, 'REGISTER', IP);
    expect(below.sent).toHaveLength(1);
  });

  it('applies the subnet limit to REGISTER only: an account purpose is never counted against the register subnet', async () => {
    const r = requestRig({ subnetHour: 10_000 });
    await r.service.requestOtp(PHONE, DRIVER_BANK_PURPOSE, IP, undefined, 'a'.repeat(64));
    expect(r.sent).toHaveLength(1);
    expect(r.events.filter((event) => event === 'ip.lock')).toHaveLength(1);
    expect(r.events.filter((event) => event === 'ip.insert')).toHaveLength(1);
  });

  it('registration requests count only against registration, so strangers cannot use up the password-reset quota of a number', async () => {
    const reg = requestRig();
    await reg.service.requestOtp(PHONE, 'REGISTER', IP);
    expect(reg.countedPurposes.length).toBeGreaterThanOrEqual(2);
    expect(reg.countedPurposes.every((purposes) => purposes.length === 1 && purposes[0] === 'REGISTER')).toBe(true);
    const reset = requestRig({ readyLanes: [] });
    await reset.service.requestResetOtp(PHONE, async () => true, 'RESET_PASSWORD', IP);
    const bank = requestRig();
    await bank.service.requestOtp(PHONE, DRIVER_BANK_PURPOSE, IP, undefined, 'a'.repeat(64));
    for (const rig of [reset, bank]) {
      expect(rig.countedPurposes.length).toBeGreaterThan(0);
      expect(rig.countedPurposes.every((purposes) => !purposes.includes('REGISTER') && purposes.includes(RESET_PASSWORD_PURPOSE))).toBe(true);
    }
  });

  it('asks the provider for readiness on the REGISTER lane for registration and on the ACCOUNT lane for every other purpose', async () => {
    const lanes: string[] = [];
    await requestRig({ readyLanes: lanes }).service.requestOtp(PHONE, 'REGISTER', IP);
    await requestRig({ readyLanes: lanes }).service.requestOtp(PHONE, DRIVER_BANK_PURPOSE, IP, undefined, 'a'.repeat(64));
    await requestRig({ readyLanes: lanes }).service.requestResetOtp(PHONE, async () => true, 'RESET_PASSWORD', IP);
    expect(lanes).toEqual(['REGISTER', 'ACCOUNT', 'ACCOUNT']);
  });

  it('the whole-gateway daily cap hit at the queue is a 429 (not a 503), the challenge is closed and no code is reported', async () => {
    const r = requestRig({ providerError: new OtpRefusalError('OTP_RATE_LIMITED', { reason: 'GLOBAL_DAY' }) });
    const error = await failureOf(() => r.service.requestOtp(PHONE, 'REGISTER', IP));
    expect((error as OtpRefusalError).details).toEqual({ reason: 'GLOBAL_DAY' });
    expect(r.events).toContain('mark.failed');
    expect(r.events).not.toContain('mark.pending');
  });

  it('SYSTEM turned the registration OTP off: no challenge, no provider call, no row', async () => {
    const off = requestRig({ registrationOtpOff: true });
    const error = await failureOf(() => off.service.requestOtp(PHONE, 'REGISTER', IP));
    expect((error as AppError).code).toBe('PHONE_VERIFICATION_NOT_REQUIRED');
    expect(off.events).toEqual(['setting.registration']);
    expect(off.inserted).toHaveLength(0);
    expect(off.sent).toHaveLength(0);
  });

  it('SYSTEM turned the registration OTP off: a WEB production request (issueWhileOff) still gets its code', async () => {
    const off = requestRig({ registrationOtpOff: true });
    const result = await off.service.requestOtp(PHONE, 'REGISTER', IP, true);
    expect(result).toBeDefined();
    expect(off.inserted).toHaveLength(1);
    expect(off.sent).toHaveLength(1);
  });

  it('SYSTEM turned the registration OTP off: without the flag (ANDROID, IOS, LOCAL_WEB, undeclared) the refusal is unchanged', async () => {
    for (const flag of [undefined, false] as const) {
      const off = requestRig({ registrationOtpOff: true });
      const error = await failureOf(() => off.service.requestOtp(PHONE, 'REGISTER', IP, flag));
      expect((error as AppError).code).toBe('PHONE_VERIFICATION_NOT_REQUIRED');
      expect(off.sent).toHaveLength(0);
    }
  });

  it('a provider failure marks DELIVERY_FAILED and surfaces a sanitized 503 with no provider detail', async () => {
    const r = requestRig({ providerFails: true });
    const error = await failureOf(() => r.service.requestOtp(PHONE, 'REGISTER', IP));
    expect(error).toBeInstanceOf(TechnicalError);
    expect((error as TechnicalError).kind).toBe('unavailable');
    expect((error as TechnicalError).message).not.toContain('SECRET_MARKER_PROVIDER_FAILURE');
    expect(r.events).toEqual(['setting.registration', 'lane.lock', 'policy', 'cooldown:60', 'phone.count:3600', 'phone.count:86400', 'ip.lock', 'ip.count', 'ip.lock', 'ip.count', 'ip.insert', 'ip.insert', 'ip.prune', 'invalidate', 'insert', 'send', 'mark.failed']);
    expect(r.events).not.toContain('mark.pending');
  });

  it('a challenge superseded while the provider worked is not reported as delivered', async () => {
    const r = requestRig({ markPending: false });
    const error = await failureOf(() => r.service.requestOtp(PHONE, 'REGISTER', IP));
    expect((error as TechnicalError).kind).toBe('unavailable');
  });
});

interface VerifyRig {
  service: VerificationService;
  events: string[];
  denials: unknown[];
}

function verifyRig(row: Partial<VerificationRow> | undefined, wrongStatus: VerificationStatus = 'PENDING', wrongCount = 1): VerifyRig {
  const { manager, events } = fakeTransactions(NOW);
  const denials: unknown[] = [];
  const full: VerificationRow | undefined =
    row === undefined
      ? undefined
      : {
          verificationId: '123e4567-e89b-42d3-a456-426614174000',
          phoneNormalized: PHONE,
          purpose: 'REGISTER',
          otpDigest: computeOtpDigest(KEY, '123e4567-e89b-42d3-a456-426614174000', PHONE, 'REGISTER', '123456'),
          status: 'PENDING',
          attemptCount: 0,
          expiresAtMs: NOW + 60_000,
          bindingDigest: null,
          ...row,
        };
  const verifications = {
    lockForVerify: async () => {
      events.push('lock');
      return full;
    },
    recordWrongAttempt: async (_c: unknown, _id: string, max: number) => {
      events.push(`wrong:${String(max)}`);
      return { status: wrongStatus, attemptCount: wrongCount };
    },
    markVerified: async () => void events.push('verified'),
    insertProof: async () => void events.push('proof'),
  } as unknown as VerificationRepository;
  const recorder = { recordBestEffort: async (entry: unknown) => void denials.push(entry) } as unknown as StandaloneAuditRecorder;
  const provider: OtpProvider = { sendRegisterOtp: async () => undefined };
  const policies = { read: async () => DEFAULT_POLICY } as unknown as OtpPolicyRepository;
  return {
    service: new VerificationService(manager, verifications, recorder, policies, CONFIG, provider),
    events,
    denials,
  };
}

const ID = '123e4567-e89b-42d3-a456-426614174000';

async function verifyCode(r: VerifyRig, otp: string): Promise<string> {
  try {
    await r.service.verifyOtp(ID, otp, REQUEST_ID);
  } catch (error) {
    return (error as AppError).code;
  }
  return 'OK';
}

describe('VerificationService.verifyOtp (task section 8)', () => {
  it('a correct OTP verifies and creates the proof in the same transaction', async () => {
    const r = verifyRig({});
    const result = await r.service.verifyOtp(ID, '123456', REQUEST_ID);
    expect(r.events).toEqual(['lock', 'clock', 'verified', 'proof']);
    expect(result.verification_token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(result.purpose).toBe('REGISTER');
    expect(result.expires_in_seconds).toBe(600);
  });

  it('an unknown verification is OTP_INVALID', async () => {
    expect(await verifyCode(verifyRig(undefined), '123456')).toBe('OTP_INVALID');
  });

  it('maps every non-PENDING status to its typed error without counting an attempt', async () => {
    const expected: Array<[VerificationStatus, string]> = [
      ['VERIFIED', 'OTP_ALREADY_USED'],
      ['INVALIDATED', 'OTP_ALREADY_USED'],
      ['LOCKED', 'OTP_LOCKED'],
      ['PENDING_DELIVERY', 'OTP_INVALID'],
      ['DELIVERY_FAILED', 'OTP_INVALID'],
    ];
    for (const [status, code] of expected) {
      const r = verifyRig({ status });
      expect([status, await verifyCode(r, '123456')]).toEqual([status, code]);
      expect(r.events.some((event) => event.startsWith('wrong'))).toBe(false);
      expect(r.events).not.toContain('proof');
    }
  });

  it('an expired OTP (equality counts as expired) is OTP_EXPIRED, even with the right code', async () => {
    for (const expiresAtMs of [NOW, NOW - 1]) {
      const r = verifyRig({ expiresAtMs });
      expect(await verifyCode(r, '123456')).toBe('OTP_EXPIRED');
      expect(r.events).toEqual(['lock', 'clock']);
    }
  });

  it('a wrong OTP counts one attempt and says how many are left (2, then 1); reaching the maximum answers OTP_LOCKED, not the send quota, with a DENIED audit', async () => {
    const wrong = verifyRig({}, 'PENDING', 1);
    expect(await verifyCode(wrong, '000000')).toBe('OTP_INVALID');
    expect(wrong.events).toEqual(['lock', 'clock', 'wrong:3']);
    expect(wrong.denials).toHaveLength(0);
    for (const [count, left] of [[1, 2], [2, 1]] as const) {
      const r = verifyRig({}, 'PENDING', count);
      const error = await r.service.verifyOtp(ID, '000000', REQUEST_ID).catch((e: unknown) => e);
      expect((error as OtpRefusalError).details).toEqual({ attempts_remaining: left });
    }

    const locking = verifyRig({}, 'LOCKED', 3);
    expect(await verifyCode(locking, '000000')).toBe('OTP_LOCKED');
    expect(locking.denials).toHaveLength(1);
    expect(locking.denials[0]).toMatchObject({
      requestId: REQUEST_ID,
      action: 'auth.otp_verify.v1',
      outcome: 'DENIED',
      reasonCode: 'OTP_LOCKED',
      resourceType: 'phone_verification',
      resourceId: ID,
    });
    expect(JSON.stringify(locking.denials)).not.toContain('000000');
  });

  it('a reset-family challenge still waiting for its SMS counts wrong attempts and locks exactly like a delivered one, and never accepts the right code', async () => {
    for (const purpose of [RESET_PASSWORD_PURPOSE, RESET_PASSWORD_ADMIN_PURPOSE, RECOVER_ACCOUNT_PURPOSE]) {
      const otpDigest = computeOtpDigest(KEY, ID, PHONE, purpose, '123456');
      const wrongCode = '000000';
      const waiting = verifyRig({ purpose, status: 'PENDING_DELIVERY', otpDigest }, 'PENDING', 1);
      const wrong = await waiting.service.verifyOtp(ID, wrongCode, REQUEST_ID, purpose).catch((e: unknown) => e);
      expect([purpose, (wrong as OtpRefusalError).code, (wrong as OtpRefusalError).details]).toEqual([purpose, 'OTP_INVALID', { attempts_remaining: 2 }]);
      expect(waiting.events).toEqual(['lock', 'clock', 'wrong:3']);

      const rightOnWaiting = verifyRig({ purpose, status: 'PENDING_DELIVERY', otpDigest }, 'PENDING', 1);
      const refused = await rightOnWaiting.service.verifyOtp(ID, '123456', REQUEST_ID, purpose).catch((e: unknown) => e);
      expect([(refused as OtpRefusalError).code, (refused as OtpRefusalError).details]).toEqual(['OTP_INVALID', { attempts_remaining: 2 }]);
      expect(rightOnWaiting.events).toEqual(['lock', 'clock', 'wrong:3']);
      expect(rightOnWaiting.events).not.toContain('proof');

      const delivered = verifyRig({ purpose, status: 'PENDING', otpDigest }, 'PENDING', 1);
      const sameWrong = await delivered.service.verifyOtp(ID, wrongCode, REQUEST_ID, purpose).catch((e: unknown) => e);
      expect([(sameWrong as OtpRefusalError).code, (sameWrong as OtpRefusalError).details]).toEqual([(wrong as OtpRefusalError).code, (wrong as OtpRefusalError).details]);
      expect(delivered.events).toEqual(waiting.events);

      const accepted = verifyRig({ purpose, status: 'PENDING', otpDigest });
      const result = await accepted.service.verifyOtp(ID, '123456', REQUEST_ID, purpose);
      expect(result.verification_token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(accepted.events).toEqual(['lock', 'clock', 'verified', 'proof']);

      const locking = verifyRig({ purpose, status: 'PENDING_DELIVERY', otpDigest }, 'LOCKED', 3);
      const locked = await locking.service.verifyOtp(ID, wrongCode, REQUEST_ID, purpose).catch((e: unknown) => e);
      expect([(locked as OtpRefusalError).code, (locked as OtpRefusalError).details]).toEqual(['OTP_LOCKED', { attempts_remaining: 0 }]);
    }
  });

  it('a REGISTER challenge still waiting for its SMS is refused without counting an attempt', async () => {
    const r = verifyRig({ purpose: 'REGISTER', status: 'PENDING_DELIVERY' }, 'PENDING', 1);
    expect(await verifyCode(r, '000000')).toBe('OTP_INVALID');
    expect(r.events).toEqual(['lock', 'clock']);
  });

  it('an attempt on an already LOCKED challenge is denied and audited too', async () => {
    const r = verifyRig({ status: 'LOCKED' });
    expect(await verifyCode(r, '123456')).toBe('OTP_LOCKED');
    expect(r.denials[0]).toMatchObject({ reasonCode: 'OTP_ALREADY_LOCKED' });
  });
});

const BANK_PROOF_ID = '423e4567-e89b-42d3-a456-426614174000';
const BANK_TOKEN = generateToken().token;

interface BankRig {
  service: VerificationService;
  consumed: string[];
  manager: ReturnType<typeof fakeTransactions>['manager'];
}

function bankRig(options: { proof?: Partial<ProofRow> | 'MISSING'; owner?: { phoneNormalized: string; purpose: string } }): BankRig {
  const { manager } = fakeTransactions(NOW);
  const consumed: string[] = [];
  const service0 = new VerificationService(
    manager,
    {} as VerificationRepository,
    {} as StandaloneAuditRecorder,
    {} as OtpPolicyRepository,
    CONFIG,
    { sendRegisterOtp: async () => undefined } as OtpProvider,
  );
  const binding = service0.bankBindingDigest('VCB', '0123456789', 'NGUYEN VAN A');
  const proof: ProofRow | undefined =
    options.proof === 'MISSING'
      ? undefined
      : {
          proofId: BANK_PROOF_ID,
          phoneNormalized: PHONE,
          purpose: DRIVER_BANK_PURPOSE,
          expiresAtMs: NOW + 600_000,
          consumed: false,
          invalidated: false,
          bindingDigest: binding,
          ...(options.proof ?? {}),
        };
  const verifications = {
    lockProofByDigest: async () => proof,
    consumeProof: async (_c: unknown, id: string) => void consumed.push(id),
    challengeOwner: async () => options.owner,
  } as unknown as VerificationRepository;
  const service = new VerificationService(
    manager,
    verifications,
    {} as StandaloneAuditRecorder,
    {} as OtpPolicyRepository,
    CONFIG,
    { sendRegisterOtp: async () => undefined } as OtpProvider,
  );
  return { service, consumed, manager };
}

async function spend(rig: BankRig, binding: string, phone = PHONE): Promise<unknown> {
  return failureOf(() => rig.manager.withTransaction((context) => rig.service.spendBankProof(context, BANK_TOKEN, phone, binding)));
}

describe('Shipper bank code proof (DRIVER_BANK)', () => {
  it('DRIVER_BANK counts in the shared OTP quota, and the bank digest follows the exact content', () => {
    expect(OTP_QUOTA_PURPOSES).toContain(DRIVER_BANK_PURPOSE);
    const { service } = bankRig({});
    const base = service.bankBindingDigest('VCB', '0123456789', 'NGUYEN VAN A');
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    expect(service.bankBindingDigest('VCB', '0123456789', 'NGUYEN VAN A')).toBe(base);
    expect(service.bankBindingDigest('VCB', '0123456780', 'NGUYEN VAN A')).not.toBe(base);
    expect(service.bankBindingDigest('VCB', '0123456789', 'NGUYEN VAN B')).not.toBe(base);
    expect(service.bankBindingDigest('ACB', '0123456789', 'NGUYEN VAN A')).not.toBe(base);
  });

  it('a fresh proof of this phone for this exact content is spent once', async () => {
    const rig = bankRig({});
    expect(await spend(rig, rig.service.bankBindingDigest('VCB', '0123456789', 'NGUYEN VAN A'))).toBeUndefined();
    expect(rig.consumed).toEqual([BANK_PROOF_ID]);
  });

  it('a missing or foreign proof is OTP_INVALID: unknown token, another phone, or another purpose', async () => {
    const binding = bankRig({}).service.bankBindingDigest('VCB', '0123456789', 'NGUYEN VAN A');
    expect(((await spend(bankRig({ proof: 'MISSING' }), binding)) as AppError).code).toBe('OTP_INVALID');
    expect(((await spend(bankRig({}), binding, '+84900000001')) as AppError).code).toBe('OTP_INVALID');
    expect(((await spend(bankRig({ proof: { purpose: 'REGISTER' } }), binding)) as AppError).code).toBe('OTP_INVALID');
  });

  it('a spent or invalidated proof is OTP_ALREADY_USED, an expired one is OTP_EXPIRED, and none of them is consumed again', async () => {
    const binding = bankRig({}).service.bankBindingDigest('VCB', '0123456789', 'NGUYEN VAN A');
    const spent = bankRig({ proof: { consumed: true } });
    expect(((await spend(spent, binding)) as AppError).code).toBe('OTP_ALREADY_USED');
    expect(spent.consumed).toEqual([]);
    expect(((await spend(bankRig({ proof: { invalidated: true } }), binding)) as AppError).code).toBe('OTP_ALREADY_USED');
    const expired = bankRig({ proof: { expiresAtMs: NOW } });
    expect(((await spend(expired, binding)) as AppError).code).toBe('OTP_EXPIRED');
    expect(expired.consumed).toEqual([]);
  });

  it('a code issued for other bank content is refused and nothing is spent: changing the account after the code needs a new code', async () => {
    const rig = bankRig({});
    const changed = rig.service.bankBindingDigest('VCB', '0123456789', 'TRAN THI KHAC');
    expect(((await spend(rig, changed)) as AppError).code).toBe('BANK_OTP_MISMATCH');
    expect(rig.consumed).toEqual([]);
    expect(((await spend(bankRig({ proof: { bindingDigest: null } }), changed)) as AppError).code).toBe('BANK_OTP_MISMATCH');
  });

  it('the shop scope has its own digest: a Shipper code cannot be spent on a shop bank account, and a shop code not on a Shipper one', async () => {
    const shipper = bankRig({});
    const driverDigest = shipper.service.bankBindingDigest('VCB', '0123456789', 'NGUYEN VAN A');
    const shopDigest = shipper.service.bankBindingDigest('VCB', '0123456789', 'NGUYEN VAN A', 'SHOP');
    expect(shopDigest).not.toBe(driverDigest);
    expect(shipper.service.bankBindingDigest('VCB', '0123456789', 'NGUYEN VAN A', 'SHOP')).toBe(shopDigest);
    expect(shipper.service.bankBindingDigest('VCB', '0123456789', 'NGUYEN VAN B', 'SHOP')).not.toBe(shopDigest);
    expect(((await spend(shipper, shopDigest)) as AppError).code).toBe('BANK_OTP_MISMATCH');
    expect(shipper.consumed).toEqual([]);
    const shop = bankRig({ proof: { bindingDigest: shopDigest } });
    expect(((await spend(shop, driverDigest)) as AppError).code).toBe('BANK_OTP_MISMATCH');
    expect(await spend(shop, shopDigest)).toBeUndefined();
    expect(shop.consumed).toEqual([BANK_PROOF_ID]);
  });

  it('a code request for the bank content is bound to it and sent only as DRIVER_BANK', async () => {
    const inserted: Array<Record<string, unknown>> = [];
    const { manager } = fakeTransactions(NOW);
    const digestSource = bankRig({}).service;
    const binding = digestSource.bankBindingDigest('VCB', '0123456789', 'NGUYEN VAN A');
    const verifications = {
      lockLane: async () => undefined,
      cooldownRemainingSeconds: async () => undefined,
      countPhoneChallenges: async () => 0,
      invalidateLive: async () => undefined,
      insertPendingDelivery: async (_c: unknown, row: Record<string, unknown>) => void inserted.push(row),
      markPending: async () => true,
      markDeliveryFailed: async () => undefined,
    } as unknown as VerificationRepository;
    const policies = {
      read: async () => DEFAULT_POLICY,
      lockIp: async () => undefined,
      countIpSince: async () => 0,
      insertIpRequest: async () => undefined,
      pruneIpRequests: async () => undefined,
    } as unknown as OtpPolicyRepository;
    const service = new VerificationService(manager, verifications, {} as StandaloneAuditRecorder, policies, CONFIG, {
      sendRegisterOtp: async () => undefined,
    } as OtpProvider);
    const sent = await service.requestBankOtp(PHONE, IP, binding);
    expect(sent.verification_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ phoneNormalized: PHONE, purpose: DRIVER_BANK_PURPOSE, bindingDigest: binding });
  });

  it('the code check refuses a challenge of another phone or another purpose before any code is counted', async () => {
    const otherPhone = bankRig({ owner: { phoneNormalized: '+84900000001', purpose: DRIVER_BANK_PURPOSE } });
    expect(((await failureOf(() => otherPhone.service.verifyBankOtp(PHONE, BANK_PROOF_ID, '123456', REQUEST_ID))) as AppError).code).toBe('OTP_INVALID');
    const otherPurpose = bankRig({ owner: { phoneNormalized: PHONE, purpose: 'REGISTER' } });
    expect(((await failureOf(() => otherPurpose.service.verifyBankOtp(PHONE, BANK_PROOF_ID, '123456', REQUEST_ID))) as AppError).code).toBe('OTP_INVALID');
    const unknown = bankRig({ owner: undefined });
    expect(((await failureOf(() => unknown.service.verifyBankOtp(PHONE, BANK_PROOF_ID, '123456', REQUEST_ID))) as AppError).code).toBe('OTP_INVALID');
  });
});

describe('Shop bank code (SHOP_BANK): its own role, its own challenge, its own Idempotency-Key', () => {
  function requestRig(options: { ready?: boolean; view?: { status: string; expired: boolean } } = {}) {
    const inserted: Array<Record<string, unknown>> = [];
    const invalidated: string[] = [];
    const sentOut: string[] = [];
    const { manager } = fakeTransactions(NOW);
    const verifications = {
      lockLane: async () => undefined,
      cooldownRemainingSeconds: async () => undefined,
      countPhoneChallenges: async () => 0,
      invalidateLive: async (_c: unknown, _phone: string, purpose: string) => void invalidated.push(purpose),
      insertPendingDelivery: async (_c: unknown, row: Record<string, unknown>) => void inserted.push(row),
      markPending: async () => true,
      markDeliveryFailed: async () => undefined,
      deliveryView: async () => (options.view === undefined ? undefined : { purpose: SHOP_BANK_PURPOSE, jobStatus: undefined, ...options.view }),
    } as unknown as VerificationRepository;
    const policies = {
      read: async () => DEFAULT_POLICY,
      lockIp: async () => undefined,
      countIpSince: async () => 0,
      insertIpRequest: async () => undefined,
      pruneIpRequests: async () => undefined,
    } as unknown as OtpPolicyRepository;
    const service = new VerificationService(manager, verifications, {} as StandaloneAuditRecorder, policies, CONFIG, {
      sendRegisterOtp: async () => void sentOut.push('sms'),
      assertReady: async () => ({ deliverable: options.ready !== false }),
    } as unknown as OtpProvider);
    return { service, inserted, invalidated, sentOut, manager };
  }

  it('SHOP_BANK counts in the shared quota; a shop code request is issued and superseded under SHOP_BANK only, so it never touches a live Shipper challenge', async () => {
    expect(OTP_QUOTA_PURPOSES).toContain(SHOP_BANK_PURPOSE);
    const rig = requestRig();
    const binding = rig.service.bankBindingDigest('VCB', '0123456789', 'NGUYEN VAN A', 'SHOP');
    await rig.service.requestBankOtp(PHONE, IP, binding, 'SHOP');
    expect(rig.inserted[0]).toMatchObject({ phoneNormalized: PHONE, purpose: SHOP_BANK_PURPOSE, bindingDigest: binding });
    expect(rig.invalidated).toEqual([SHOP_BANK_PURPOSE]);
    await rig.service.requestBankOtp(PHONE, IP, rig.service.bankBindingDigest('VCB', '0123456789', 'NGUYEN VAN A'));
    expect(rig.invalidated).toEqual([SHOP_BANK_PURPOSE, DRIVER_BANK_PURPOSE]);
  });

  it('a challenge of the other role is the same refusal as an unknown one, in both directions', async () => {
    const shipperChallenge = bankRig({ owner: { phoneNormalized: PHONE, purpose: DRIVER_BANK_PURPOSE } });
    expect(((await failureOf(() => shipperChallenge.service.verifyBankOtp(PHONE, BANK_PROOF_ID, '123456', REQUEST_ID, 'SHOP'))) as AppError).code).toBe('OTP_INVALID');
    const shopChallenge = bankRig({ owner: { phoneNormalized: PHONE, purpose: SHOP_BANK_PURPOSE } });
    expect(((await failureOf(() => shopChallenge.service.verifyBankOtp(PHONE, BANK_PROOF_ID, '123456', REQUEST_ID))) as AppError).code).toBe('OTP_INVALID');
  });

  it('a proof of the other role is refused and left unspent; a proof of the same role is spent', async () => {
    const shopDigest = bankRig({}).service.bankBindingDigest('VCB', '0123456789', 'NGUYEN VAN A', 'SHOP');
    const shipperProof = bankRig({ proof: { bindingDigest: shopDigest } });
    const refused = await failureOf(() => shipperProof.manager.withTransaction((context) => shipperProof.service.spendBankProof(context, BANK_TOKEN, PHONE, shopDigest, 'SHOP')));
    expect((refused as AppError).code).toBe('OTP_INVALID');
    expect(shipperProof.consumed).toEqual([]);
    const shopProof = bankRig({ proof: { purpose: SHOP_BANK_PURPOSE, bindingDigest: shopDigest } });
    const crossed = await failureOf(() => shopProof.manager.withTransaction((context) => shopProof.service.spendBankProof(context, BANK_TOKEN, PHONE, shopDigest)));
    expect((crossed as AppError).code).toBe('OTP_INVALID');
    expect(shopProof.consumed).toEqual([]);
    await shopProof.manager.withTransaction((context) => shopProof.service.spendBankProof(context, BANK_TOKEN, PHONE, shopDigest, 'SHOP'));
    expect(shopProof.consumed).toEqual([BANK_PROOF_ID]);
  });

  it('the same Idempotency-Key replays the first answer: no second challenge row, no second SMS', async () => {
    const rig = requestRig();
    const binding = rig.service.bankBindingDigest('VCB', '0123456789', 'NGUYEN VAN A', 'SHOP');
    const first = { verification_id: '11111111-1111-4111-8111-111111111111', expires_in_seconds: 300, resend_after_seconds: 60 };
    const replay: OtpRequestOnce = { run: async () => ({ replayed: true, result: first }) };
    await expect(rig.service.requestBankOtp(PHONE, IP, binding, 'SHOP', replay)).resolves.toEqual(first);
    expect(rig.inserted).toEqual([]);
    expect(rig.invalidated).toEqual([]);
    expect(rig.sentOut).toEqual([]);
    let runs = 0;
    const fresh: OtpRequestOnce = {
      run: async (prepare) => {
        runs += 1;
        return { replayed: false, result: await rig.manager.withTransaction((context) => prepare(context)) };
      },
    };
    const sent = await rig.service.requestBankOtp(PHONE, IP, binding, 'SHOP', fresh);
    expect(runs).toBe(1);
    expect(rig.inserted).toHaveLength(1);
    expect(sent.verification_id).toBe(rig.inserted[0]?.verificationId);
  });

  const FIRST = { verification_id: '11111111-1111-4111-8111-111111111111', expires_in_seconds: 300, resend_after_seconds: 60 };
  const bindingOf = (rig: ReturnType<typeof requestRig>) => rig.service.bankBindingDigest('VCB', '0123456789', 'NGUYEN VAN A', 'SHOP');

  const storingOnce = (rig: ReturnType<typeof requestRig>): OtpRequestOnce => {
    let stored: typeof FIRST | undefined;
    return {
      run: async (prepare) => {
        if (stored !== undefined) {
          return { replayed: true, result: stored };
        }
        stored = (await rig.manager.withTransaction((context) => prepare(context))) as typeof FIRST;
        return { replayed: false, result: stored };
      },
    };
  };
  const queueingProvider = { sendRegisterOtp: async () => ({ queued: true }), assertReady: async () => ({ deliverable: true }) };

  it('the first acknowledgement carries delivery_status and is what the idempotency record stores', async () => {
    const rig = requestRig();
    (rig.service as unknown as { provider: unknown }).provider = queueingProvider;
    let stored: unknown;
    const once: OtpRequestOnce = { run: async (prepare) => ({ replayed: false, result: (stored = await rig.manager.withTransaction((context) => prepare(context))) as typeof FIRST }) };
    const first = await rig.service.requestBankOtp(PHONE, IP, bindingOf(rig), 'SHOP', once);
    expect(first.delivery_status).toBe('PENDING_DELIVERY');
    expect(stored).toEqual(first);
  });

  it('first -> replay while still PENDING_DELIVERY, after the SMS was SENT (PENDING) and after expiry: the SAME whole acknowledgement every time, nothing sent again', async () => {
    for (const later of [{ status: 'PENDING_DELIVERY', expired: false }, { status: 'PENDING', expired: false }, { status: 'PENDING_DELIVERY', expired: true }, { status: 'PENDING', expired: true }]) {
      const rig = requestRig({ view: later });
      (rig.service as unknown as { provider: unknown }).provider = { ...queueingProvider, sendRegisterOtp: async () => { rig.sentOut.push('sms'); return { queued: true }; } };
      const once = storingOnce(rig);
      const first = await rig.service.requestBankOtp(PHONE, IP, bindingOf(rig), 'SHOP', once);
      const again = await rig.service.requestBankOtp(PHONE, IP, bindingOf(rig), 'SHOP', once);
      expect(first).toHaveProperty('delivery_status', 'PENDING_DELIVERY');
      expect(again).toEqual(first);
      expect(rig.sentOut).toHaveLength(1);
      expect(rig.inserted).toHaveLength(1);
    }
  });

  it('a replay returns the stored acknowledgement verbatim: it never reads the challenge again', async () => {
    const rig = requestRig({ view: { status: 'PENDING', expired: false } });
    const stored = { ...FIRST, delivery_status: 'PENDING_DELIVERY' as const };
    await expect(rig.service.requestBankOtp(PHONE, IP, bindingOf(rig), 'SHOP', { run: async () => ({ replayed: true, result: stored }) })).resolves.toEqual(stored);
    expect(rig.sentOut).toEqual([]);
  });

  it('readiness is checked only when a NEW challenge is created: gateway off + same key replays the old answer; other payload or no key is refused as such', async () => {
    const off = requestRig({ ready: false });
    const binding = bindingOf(off);
    await expect(off.service.requestBankOtp(PHONE, IP, binding, 'SHOP', { run: async () => ({ replayed: true, result: FIRST }) })).resolves.toEqual(FIRST);
    for (const code of ['IDEMPOTENCY_KEY_REUSED', 'IDEMPOTENCY_KEY_REQUIRED'] as const) {
      const refusing: OtpRequestOnce = { run: async () => { throw new AppError(code); } };
      expect(((await failureOf(() => off.service.requestBankOtp(PHONE, IP, binding, 'SHOP', refusing))) as AppError).code).toBe(code);
    }
    const fresh: OtpRequestOnce = { run: async (prepare) => ({ replayed: false, result: await off.manager.withTransaction((context) => prepare(context)) }) };
    const refused = await failureOf(() => off.service.requestBankOtp(PHONE, IP, binding, 'SHOP', fresh));
    expect((refused as { code?: string }).code ?? (refused as Error).message).toMatch(/unavailable|OTP delivery/i);
    expect(off.inserted).toEqual([]);
  });
});
