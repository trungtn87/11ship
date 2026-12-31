import { randomBytes } from 'node:crypto';
import { describe, expect, it } from '@jest/globals';
import { AppError } from '../../platform/common/app-errors';
import { fakeTransactions } from './auth-fakes.fixture';
import { SessionRepository, SessionView } from './session-repository';
import { bearerTokenFrom, SessionService } from './session-service';
import { digestToken, generateToken } from './tokens';
import { AccountOriginPolicy, createAccountOriginPolicy } from './account-origin';
import { DailyActiveRecorder } from '../daily-active/daily-active-recorder';

const VIEW: SessionView = {
  sessionId: '123e4567-e89b-42d3-a456-426614174000',
  userId: '223e4567-e89b-42d3-a456-426614174000',
  activeRole: null,
  revoked: false,
  expired: false,
  userStatus: 'ACTIVE',
  phoneNormalized: '+84987654321',
  platform: 'WEB',
  app: 'FOOD',
  accountOrigin: 'PHONE_VERIFIED',
};

describe('bearerTokenFrom', () => {
  const { token } = generateToken();

  it('accepts exactly "Bearer <canonical token>" (scheme case-insensitive, one space)', () => {
    expect(bearerTokenFrom(`Bearer ${token}`)).toBe(token);
    expect(bearerTokenFrom(`bearer ${token}`)).toBe(token);
    expect(bearerTokenFrom(`BEARER ${token}`)).toBe(token);
  });

  it('refuses everything else', () => {
    const bad: Array<string | string[] | undefined> = [
      undefined,
      '',
      'Bearer',
      'Bearer ',
      token,
      `Basic ${token}`,
      `Bearer  ${token}`,
      ` Bearer ${token}`,
      `Bearer ${token} `,
      `Bearer ${token}=`,
      `Bearer ${token}, Bearer ${token}`,
      `Bearer ${token.slice(1)}`,
      `Bearer ${token}A`,
      `Bearer ${randomBytes(32).toString('base64')}`,
      [`Bearer ${token}`],
      [`Bearer ${token}`, `Bearer ${token}`],
    ];
    for (const header of bad) {
      expect([JSON.stringify(header), bearerTokenFrom(header)]).toEqual([JSON.stringify(header), undefined]);
    }
  });
});

describe('SessionService.authenticate', () => {
  function serviceFor(view: SessionView | undefined, policy?: AccountOriginPolicy) {
    const { manager } = fakeTransactions();
    const seen: string[] = [];
    const sessions = {
      findByDigest: async (_context: unknown, digest: string) => {
        seen.push(digest);
        return view;
      },
    } as unknown as SessionRepository;
    return { service: new SessionService(manager, sessions, policy), seen };
  }

  async function codeOf(run: () => Promise<unknown>): Promise<string> {
    try {
      await run();
    } catch (error) {
      if (error instanceof AppError) {
        return error.code;
      }
      throw error;
    }
    return 'OK';
  }

  it('looks the session up by the SHA-256 digest of the token and returns the principal', async () => {
    const { token } = generateToken();
    const { service, seen } = serviceFor({ ...VIEW, activeRole: 'DRIVER' });
    const principal = await service.authenticate(`Bearer ${token}`);
    expect(seen).toEqual([digestToken(token)]);
    expect(principal).toEqual({
      userId: VIEW.userId,
      sessionId: VIEW.sessionId,
      activeRole: 'DRIVER',
      phoneNormalized: VIEW.phoneNormalized,
      platform: VIEW.platform,
      app: VIEW.app,
    });
  });

  it('a missing or malformed header never reaches the database', async () => {
    const { service, seen } = serviceFor(VIEW);
    expect(await codeOf(() => service.authenticate(undefined))).toBe('SESSION_INVALID');
    expect(await codeOf(() => service.authenticate('Bearer nope'))).toBe('SESSION_INVALID');
    expect(seen).toEqual([]);
  });

  it('an unknown token is SESSION_INVALID', async () => {
    const { token } = generateToken();
    expect(await codeOf(() => serviceFor(undefined).service.authenticate(`Bearer ${token}`))).toBe('SESSION_INVALID');
  });

  it('reports revoked, then expired, then disabled', async () => {
    const { token } = generateToken();
    const header = `Bearer ${token}`;
    expect(await codeOf(() => serviceFor({ ...VIEW, revoked: true }).service.authenticate(header))).toBe('SESSION_REVOKED');
    expect(await codeOf(() => serviceFor({ ...VIEW, expired: true }).service.authenticate(header))).toBe('SESSION_EXPIRED');
    expect(await codeOf(() => serviceFor({ ...VIEW, userStatus: 'DISABLED' }).service.authenticate(header))).toBe('ACCOUNT_DISABLED');
    expect(await codeOf(() => serviceFor({ ...VIEW, revoked: true, expired: true }).service.authenticate(header))).toBe('SESSION_REVOKED');
    expect(await codeOf(() => serviceFor({ ...VIEW, expired: true, userStatus: 'DISABLED' }).service.authenticate(header))).toBe('SESSION_EXPIRED');
  });

  it('refuses a session of an administration account, whatever else is true', async () => {
    const { token } = generateToken();
    const header = `Bearer ${token}`;
    const admin = { ...VIEW, accountOrigin: 'ADMIN_PROVISIONED' as const };
    expect(await codeOf(() => serviceFor(admin).service.authenticate(header))).toBe('SESSION_INVALID');
    expect(await codeOf(() => serviceFor({ ...admin, revoked: true }).service.authenticate(header))).toBe('SESSION_INVALID');
  });
});

describe('SessionService.authenticate account origin policy (legacy STAGING_FIXTURE rows are never served)', () => {
  const FIXTURE_VIEW: SessionView = { ...VIEW, accountOrigin: 'STAGING_FIXTURE' };
  function serviceFor(view: SessionView, policy?: AccountOriginPolicy) {
    const { manager } = fakeTransactions();
    const sessions = { findByDigest: async () => view } as unknown as SessionRepository;
    return new SessionService(manager, sessions, policy);
  }

  async function codeOf(run: () => Promise<unknown>): Promise<string> {
    try {
      await run();
    } catch (error) {
      if (error instanceof AppError) {
        return error.code;
      }
      throw error;
    }
    return 'OK';
  }

  const header = () => `Bearer ${generateToken().token}`;

  const denied: ReadonlyArray<readonly [string, AccountOriginPolicy | undefined]> = [
    ['the default policy', undefined],
    ['staging', createAccountOriginPolicy({ appEnv: 'staging' })],
    ['production', createAccountOriginPolicy({ appEnv: 'production' })],
  ];
  for (const [label, policy] of denied) {
    it(`an OLD fixture bearer is SESSION_INVALID under ${label}`, async () => {
      expect(await codeOf(() => serviceFor(FIXTURE_VIEW, policy).authenticate(header()))).toBe('SESSION_INVALID');
    });
  }

  it('a denied fixture is SESSION_INVALID whatever else is wrong with the session (the origin is not disclosed)', async () => {
    for (const change of [{ revoked: true }, { expired: true }, { userStatus: 'DISABLED' }]) {
      expect(await codeOf(() => serviceFor({ ...FIXTURE_VIEW, ...change }).authenticate(header()))).toBe('SESSION_INVALID');
    }
  });
});

describe('SessionService.authenticate and the daily active recorder', () => {
  const sessions = { findByDigest: async () => ({ ...VIEW, activeRole: 'SHOP' }) } as unknown as SessionRepository;

  it('notes the principal after a successful authentication', async () => {
    const { manager } = fakeTransactions();
    const noted: unknown[] = [];
    const recorder = { note: (principal: unknown) => noted.push(principal) } as unknown as DailyActiveRecorder;
    const service = new SessionService(manager, sessions, undefined, undefined, recorder);
    const principal = await service.authenticate(`Bearer ${generateToken().token}`);
    expect(noted).toEqual([principal]);
  });

  it('does not note a refused session', async () => {
    const { manager } = fakeTransactions();
    const noted: unknown[] = [];
    const revoked = { findByDigest: async () => ({ ...VIEW, revoked: true }) } as unknown as SessionRepository;
    const recorder = { note: (principal: unknown) => noted.push(principal) } as unknown as DailyActiveRecorder;
    const service = new SessionService(manager, revoked, undefined, undefined, recorder);
    await expect(service.authenticate(`Bearer ${generateToken().token}`)).rejects.toMatchObject({ code: 'SESSION_REVOKED' });
    expect(noted).toEqual([]);
  });

  it('still authenticates when the recorder cannot write', async () => {
    const { manager } = fakeTransactions();
    const broken = { withTransaction: async () => { throw new Error("db down"); } } as unknown as ConstructorParameters<typeof DailyActiveRecorder>[0];
    const service = new SessionService(manager, sessions, undefined, undefined, new DailyActiveRecorder(broken));
    await expect(service.authenticate(`Bearer ${generateToken().token}`)).resolves.toMatchObject({ activeRole: 'SHOP' });
    await new Promise((resolve) => setImmediate(resolve));
  });
});
