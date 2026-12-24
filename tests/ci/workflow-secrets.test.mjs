import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const read = name => readFileSync(join('.github/workflows', name), 'utf8').replace(/\r\n/g, '\n');
const SIGNING = ['mobile-apk.yml', 'sms-gateway-apk.yml', 'm14-gps-test.yml'];

function steps(text) {
  return text.split(/\n(?= {6}- )/).filter(part => part.startsWith('      - '));
}

function runScript(step) {
  const lines = step.split('\n');
  const from = lines.findIndex(line => /^ {8}run: \|$/.test(line));
  const body = [];
  for (const line of lines.slice(from + 1)) {
    if (line !== '' && !line.startsWith('          ')) break;
    body.push(line.slice(10));
  }
  return body.join('\n');
}

test('the signing secrets are only in the env of the steps that require or use them', () => {
  for (const file of SIGNING) {
    const text = read(file);
    const inSteps = steps(text);
    for (const line of text.split('\n').filter(l => l.includes('secrets.ANDROID_TEST_'))) {
      assert.match(line, /^ {10}ANDROID_TEST_/, `${file}: ${line.trim()} must be step env`);
    }
    const holders = inSteps.filter(s => s.includes('secrets.ANDROID_TEST_'));
    assert.equal(holders.length, 2, file);
    for (const step of holders) {
      assert.match(step, /- name: (Require|Sign)/, file);
      assert.equal(/flutter |gradlew/.test(step), false, `${file}: a build or test step holds the signing secrets`);
    }
  }
});

for (const file of ['mobile-apk.yml', 'mobile-ios.yml']) {
  test(`${file} refuses a multi-line value before it writes GITHUB_ENV`, () => {
    const step = steps(read(file)).find(s => s.includes('- name: Central endpoints'));
    const script = runScript(step);
    const attempt = env => {
      const dir = mkdtempSync(join(tmpdir(), 'n11-env-'));
      const out = join(dir, 'env');
      writeFileSync(out, '');
      const done = spawnSync('bash', ['-c', script], { env: { PATH: process.env.PATH, GITHUB_ENV: out, INPUT_API_BASE_URL: '', VAR_DEVICE_ENVIRONMENT: '', ...env } });
      return { status: done.status, written: readFileSync(out, 'utf8') };
    };
    for (const env of [
      { INPUT_API_BASE_URL: 'https://a.example\nINJECTED=1' },
      { INPUT_API_BASE_URL: 'https://a.example\r' },
      { VAR_DEVICE_ENVIRONMENT: 'vps\nINJECTED=1' },
      { INPUT_API_BASE_URL: 'http://a.example' },
    ]) {
      const result = attempt(env);
      assert.notEqual(result.status, 0, JSON.stringify(env));
      assert.equal(result.written, '', JSON.stringify(env));
    }
    const good = attempt({ INPUT_API_BASE_URL: 'https://a.example', VAR_DEVICE_ENVIRONMENT: 'vps' });
    assert.equal(good.status, 0);
    assert.equal(good.written, 'API_BASE_URL=https://a.example\nDEVICE_ENVIRONMENT=vps\n');
  });
}
