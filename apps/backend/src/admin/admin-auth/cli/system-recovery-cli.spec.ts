import { Readable } from 'node:stream';
import { describe, expect, it } from '@jest/globals';
import { runSystemRecoveryCli } from './system-recovery-cli';

const SECRET = 'Correct-Horse-Battery-9';
const INPUT = JSON.stringify({ phone: '0912345678', password: SECRET, expected_version: 1, confirmation: 'RECOVER_SYSTEM_ON_SERVER', reset_totp: true });

async function run(env: Record<string, string | undefined>, argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const stdin = Readable.from([INPUT]);
  const code = await runSystemRecoveryCli({ env, argv, stdin, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err, text: [...out, ...err].join('\n'), untouched: !stdin.readableDidRead };
}

describe('runSystemRecoveryCli — server mode guard (before any connection or input)', () => {
  it('needs exactly one of --check or --apply', async () => {
    for (const argv of [[], ['--check', '--apply'], ['--other']]) {
      const result = await run({ APP_ENV: 'staging', DB_REMOTE_TARGET: 'SELF_HOSTED' }, argv);
      expect(result.code).toBe(2);
      expect(result.untouched).toBe(true);
    }
  });

  it('SELF_HOSTED with development or test is refused and nothing is read', async () => {
    for (const appEnv of ['development', 'test']) {
      const result = await run({ APP_ENV: appEnv, DB_REMOTE_TARGET: 'SELF_HOSTED', DATABASE_URL: 'postgres://u:p@localhost:5432/ship11_dev', HOST: '127.0.0.1' }, ['--apply']);
      expect(result.code).toBe(1);
      expect(result.untouched).toBe(true);
      expect(result.text).not.toContain(SECRET);
    }
  });

  it('SELF_HOSTED needs the exact target, both roles, TLS and the typed confirmation', async () => {
    const base = { APP_ENV: 'production', DB_REMOTE_TARGET: 'SELF_HOSTED' };
    const cases: Record<string, string | undefined>[] = [
      base,
      { ...base, MIGRATION_DATABASE_URL: 'postgres://ship11_migrator:pw@db.example.test:5432/ship11_staging', DATABASE_URL: 'postgres://ship11_app:pw@localhost:5432/ship11_staging' },
      { ...base, MIGRATION_DATABASE_URL: 'postgres://ship11_app:pw@localhost:5432/ship11_staging', DATABASE_URL: 'postgres://ship11_app:pw@localhost:5432/ship11_staging' },
      { ...base, MIGRATION_DATABASE_URL: 'postgres://ship11_migrator:pw@localhost:5432/ship11_staging', DATABASE_URL: 'postgres://ship11_app:pw@localhost:5432/ship11_staging' },
    ];
    for (const env of cases) {
      const result = await run(env, ['--apply']);
      expect(result.code).toBe(1);
      expect(result.untouched).toBe(true);
      expect(result.text).not.toContain('pw@');
    }
  });

  it('a Supabase or unset selector never reaches the server path', async () => {
    for (const selector of [undefined, 'SUPABASE', 'self_hosted']) {
      const result = await run({ APP_ENV: 'production', DB_REMOTE_TARGET: selector }, ['--apply']);
      expect(result.code).toBe(1);
      expect(result.err[0]).toContain('local SYSTEM recovery runs only with APP_ENV=development or test');
      expect(result.untouched).toBe(true);
    }
  });
});
