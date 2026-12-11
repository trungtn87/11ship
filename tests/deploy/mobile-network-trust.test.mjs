import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const TEMPLATES = 'mobile/tool/android-templates';
const LOCATION_SOURCE = 'mobile/gps-test/gps/src/main/java/vn/eleven/m14/gps/FreshLocationRequest.kt';

const trustedSources = xml => [...xml.matchAll(/<certificates\s+src="([^"]*)"/g)].map(m => m[1]);
const lf = text => text.replace(/\r\n/g, '\n');

const FAKE_FLUTTER = `#!/usr/bin/env bash
set -euo pipefail
if [ "$1" = create ]; then
  app="\${@: -1}"
  mkdir -p "$app/android/app/src/main/res"
  printf 'applicationId = "vn.eleven.%s"\\nminSdk = flutter.minSdkVersion\\n' "$app" > "$app/android/app/build.gradle.kts"
fi
`;

function prepare(buildType) {
  const dir = mkdtempSync(join(tmpdir(), 'prepare-android-'));
  try {
    cpSync('mobile/tool', join(dir, 'mobile/tool'), { recursive: true });
    cpSync('mobile/food/android_overlay', join(dir, 'mobile/food/android_overlay'), { recursive: true });
    mkdirSync(join(dir, dirname(LOCATION_SOURCE)), { recursive: true });
    cpSync(LOCATION_SOURCE, join(dir, LOCATION_SOURCE));
    const script = join(dir, 'mobile/tool/prepare-android.sh');
    writeFileSync(script, lf(readFileSync(script, 'utf8')));
    mkdirSync(join(dir, 'bin'));
    writeFileSync(join(dir, 'bin/flutter'), FAKE_FLUTTER);
    chmodSync(join(dir, 'bin/flutter'), 0o755);
    const env = { ...process.env, DEVICE_ENVIRONMENT: 'ci' };
    for (const name of ['FCM_PROJECT_ID', 'FCM_SENDER_ID', 'FCM_APP_ID', 'FCM_API_KEY', 'N11_BUILD_TYPE']) delete env[name];
    if (buildType !== undefined) env.N11_BUILD_TYPE = buildType;
    const r = spawnSync('bash', ['-c', 'PATH="$PWD/bin:$PATH" bash mobile/tool/prepare-android.sh food'], { cwd: dir, env, encoding: 'utf8' });
    const config = join(dir, 'mobile/food/android/app/src/main/res/xml/network_security_config.xml');
    return {
      status: r.status,
      out: `${r.stdout}${r.stderr}`,
      sources: existsSync(config) ? trustedSources(readFileSync(config, 'utf8')) : null,
    };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('the release template trusts the system CA store only; the test template also trusts user CAs', () => {
  assert.deepEqual(trustedSources(readFileSync(`${TEMPLATES}/network_security_config.xml`, 'utf8')), ['system']);
  assert.deepEqual(trustedSources(readFileSync(`${TEMPLATES}/network_security_config_test.xml`, 'utf8')), ['system', 'user']);
});

test('both templates refuse cleartext traffic', () => {
  for (const file of ['network_security_config.xml', 'network_security_config_test.xml']) {
    assert.ok(readFileSync(`${TEMPLATES}/${file}`, 'utf8').includes('<base-config cleartextTrafficPermitted="false">'), file);
  }
});

test('prepare-android.sh builds the release trust when no build type is given, or when it is empty or release', () => {
  for (const buildType of [undefined, '', 'release']) {
    const r = prepare(buildType);
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(r.sources, ['system'], String(buildType));
    assert.match(r.out, /build_type=release/);
  }
});

test('prepare-android.sh trusts user CAs only when the test build type is asked for', () => {
  const r = prepare('test');
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.sources, ['system', 'user']);
  assert.match(r.out, /build_type=test/);
});

test('prepare-android.sh refuses an unknown build type', () => {
  const r = prepare('Test');
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /N11_BUILD_TYPE must be release or test/);
});

test('only the Mobile APK workflow can ask for the test build type', () => {
  for (const file of readdirSync('.github/workflows')) {
    if (file === 'mobile-apk.yml') continue;
    assert.equal(readFileSync(join('.github/workflows', file), 'utf8').includes('N11_BUILD_TYPE'), false, file);
  }
});

test('Mobile APK asks for the test build type only through a manual input that is off by default', () => {
  const workflow = lf(readFileSync('.github/workflows/mobile-apk.yml', 'utf8'));
  assert.match(workflow, /\n {6}trust_user_ca:\n(?: {8}[^\n]*\n)*? {8}type: boolean\n {8}default: false\n/);
  const assignments = [...workflow.matchAll(/^\s*N11_BUILD_TYPE:\s*(.*)$/gm)].map(m => m[1]);
  assert.deepEqual(assignments, ["${{ inputs.trust_user_ca && 'test' || 'release' }}"]);
});

test('Mobile APK does not build a Play bundle from a project that trusts user CAs', () => {
  const workflow = lf(readFileSync('.github/workflows/mobile-apk.yml', 'utf8'));
  assert.ok(workflow.includes('- name: Android App Bundle (AAB) for Play\n        if: ${{ !inputs.trust_user_ca }}\n'));
});
