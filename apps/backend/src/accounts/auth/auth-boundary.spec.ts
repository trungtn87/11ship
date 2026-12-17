import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from '@jest/globals';
import { codeOf, sourcePath } from '../../platform/shared/source-scan.fixture';

function authFiles(): string[] {
  return readdirSync(sourcePath('accounts/auth'))
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts') && !name.endsWith('.fixture.ts'))
    .map((name) => `accounts/auth/${name}`);
}

function allAuthCode(): string {
  return authFiles().map((file) => codeOf(file)).join('\n');
}

function occurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

describe('dependencies (task section 3)', () => {
  it('keeps the explicit backend dependency set including the document parsers', () => {
    const manifest = JSON.parse(readFileSync(sourcePath('../package.json'), 'utf8')) as { dependencies: Record<string, string> };
    expect(Object.keys(manifest.dependencies).sort()).toEqual([
      '@nestjs/common',
      '@nestjs/core',
      '@nestjs/platform-express',
      'argon2',
      'pg',
      'reflect-metadata',
      'rxjs',
      'saxes',
      'web-push',
      'yauzl',
    ]);
    expect(manifest.dependencies.saxes).toBe('6.0.0');
    expect(manifest.dependencies.yauzl).toBe('3.4.0');
    expect(manifest.dependencies.argon2).toMatch(/^[0-9]+\.[0-9]+\.[0-9]+$/);
  });

  it('imports none of the forbidden libraries anywhere in Auth', () => {
    expect(allAuthCode()).not.toMatch(
      /from '(saxes|yauzl|jsonwebtoken|jose|bcrypt|bcryptjs|scrypt-js|passport[^']*|class-validator|class-transformer|zod|joi|yup|redis|ioredis|typeorm|prisma|@prisma[^']*|sequelize|knex|libphonenumber[^']*|google-libphonenumber|uuid|@nestjs\/jwt)'/,
    );
  });

  it('only password-hasher.ts imports argon2', () => {
    for (const file of authFiles()) {
      const imports = /from 'argon2'/.test(codeOf(file));
      expect([file, imports]).toEqual([file, file === 'accounts/auth/password-hasher.ts']);
    }
  });

  it('never uses Math.random: every secret comes from the CSPRNG', () => {
    expect(allAuthCode()).not.toMatch(/Math\.random/);
    expect(codeOf('accounts/auth/otp.ts')).toContain('randomInt');
    expect(codeOf('accounts/auth/tokens.ts')).toContain('randomBytes');
  });
});

describe('nothing secret can be logged', () => {
  it('Auth code never writes to a console, stream or logger', () => {
    const code = allAuthCode();
    expect(code).not.toMatch(/console\.|process\.std(out|err)|\.log\(|logger|Logger|APP_LOGGER/);
  });

  it('the fake provider is the only code that sees the OTP besides the service that generates it', () => {
    const holders = authFiles().filter((file) => /sendRegisterOtp/.test(codeOf(file)));
    expect(holders.sort()).toEqual(['accounts/auth/fake-otp-provider.ts', 'accounts/auth/otp-provider.ts', 'accounts/auth/verification-service.ts']);
  });
});

describe('where the expensive and external calls sit', () => {
  it('the OTP provider is called from exactly one place, never from a repository', () => {
    const service = codeOf('accounts/auth/verification-service.ts');
    expect(occurrences(service, 'this.provider.sendRegisterOtp')).toBe(1);
    for (const file of authFiles().filter((name) => name.endsWith('-repository.ts'))) {
      expect(codeOf(file)).not.toMatch(/provider|Provider/);
    }
    expect(service).toMatch(/#deliver\(phoneNormalized, otp, \{/);
    expect(service.indexOf('await this.#deliver(')).toBeGreaterThan(service.indexOf('insertPendingDelivery'));
  });

  it('client register hashes before the idempotency executor; client login verifies the password outside its session transaction', () => {
    const registration = codeOf('accounts/client-auth/client-registration-service.ts');
    expect(registration.indexOf('this.hasher.hash(')).toBeGreaterThan(-1);
    expect(registration.indexOf('this.hasher.hash(')).toBeLessThan(registration.indexOf('this.executor.execute('));
    expect(registration.indexOf('findIdByDigest')).toBeLessThan(registration.indexOf('this.hasher.hash('));

    const login = codeOf('accounts/client-auth/client-login-service.ts');
    expect(login.indexOf('this.hasher.verify(')).toBeGreaterThan(-1);
    expect(login.indexOf('verifyAgainstDummy')).toBeGreaterThan(-1);
    expect(login.indexOf('this.hasher.verify(')).toBeLessThan(login.indexOf('async #loginNew('));
    expect(login.indexOf('verifyAgainstDummy')).toBeLessThan(login.indexOf('async #loginNew('));
  });

  it('services take transaction contexts from the coordinators: nothing in Auth touches the pool or opens its own connection', () => {
    const code = allAuthCode();
    expect(code).not.toMatch(/DATABASE_POOL|from 'pg'|new Pool|\.connect\(|BEGIN|COMMIT|ROLLBACK/);
  });

  it('repositories contain parameterized SQL only: nothing but the two fixed fragments is interpolated', () => {
    for (const file of authFiles().filter((name) => name.endsWith('-repository.ts'))) {
      const interpolations = codeOf(file).match(/\$\{[^}]*\}/g) ?? [];
      const unexpected = interpolations.filter((i) => !/^\$\{(epochMs\('[a-z_]+'\)|CLOCK_CTE)\}$/.test(i));
      expect([file, unexpected]).toEqual([file, []]);
    }
  });
});

describe('what Auth does not own', () => {
  it('has no Shop, Driver, Wallet, Order or Delivery code or table references', () => {
    expect(allAuthCode()).not.toMatch(/app\.(shops?|drivers?|wallets?|orders?|deliver\w*)\b/i);
  });

  it('never issues or reads a refresh token, and has no logout-all, password reset or phone change', () => {
    const withoutResetOtp = allAuthCode().replace(/RESET_PASSWORD(?:_PURPOSE)?|[A-Za-z]*ResetOtp/g, '');
    expect(withoutResetOtp).not.toMatch(/refresh[_ ]?token|logout|reset[_ ]?password|change[_ ]?phone|forgot/i);
  });

  it('has no CAPTCHA, Redis or external limiter: the OTP limits are the PostgreSQL policy (issue #117)', () => {
    expect(allAuthCode()).not.toMatch(/throttle|captcha|redis/i);
  });

  it('only the binding file imports the fake provider among production files', () => {
    const importers = readdirSync(sourcePath('.'), { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts') && !name.endsWith('.fixture.ts'))
      .filter((name) => /fake-otp-provider/.test(codeOf(name)))
      .map((name) => name.replace(/\\/g, '/'));
    expect(importers.sort()).toEqual(['accounts/auth/otp-provider-binding.ts']);
  });

  it('AppModule takes Auth only as an explicit option and main.ts binds the provider through bindOtpProvider', () => {
    expect(codeOf('app.module.ts')).toMatch(/auth\?: AuthModuleOptions/);
    expect(codeOf('app.module.ts')).not.toMatch(/Fake|FakeOtpProvider|OTP_PROVIDER/);
    expect(codeOf('main.ts')).toContain('bindOtpProvider(config.appEnv, {');
    expect(codeOf('main.ts')).not.toMatch(/FakeOtpProvider/);
    expect(codeOf('accounts/auth/auth.module.ts')).not.toMatch(/FakeOtpProvider|useClass/);
    expect(codeOf('accounts/auth/auth.module.ts').match(/useExisting/g)?.length ?? 0).toBe(1);
    expect(codeOf('accounts/auth/auth.module.ts')).toMatch(/isSmsGatewayBinding\(options\.otpProvider\)\s*\?\s*\{ provide: OTP_PROVIDER, useExisting: SmsGatewayOtpProvider \}/);
  });

  it('uses the M00 modules instead of recreating them', () => {
    const module = codeOf('accounts/auth/auth.module.ts');
    for (const name of ['TransactionModule', 'IdempotencyModule', 'AuditModule', 'OutboxModule']) {
      expect(module).toContain(name);
    }
    const code = allAuthCode();
    expect(code).not.toMatch(/class \w*(Idempotency|AuditWriter|OutboxWriter|TransactionManager)\w*/);
  });
});
