import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAuthClient } from '../../apps/early-web/dist-design/js/client-shared/src/auth/client.js';
import { REGISTER_CONSENT } from '../../apps/early-web/dist-design/js/client-shared/src/consent.js';
import { Registration } from '../../apps/early-web/dist-design/js/early-web/src/flow.js';
import { returnScreen } from '../../apps/early-web/dist-design/js/early-web/src/application.js';
import { previewFetch } from '../../apps/early-web/dist-design/js/early-web/src/design/fixtures.js';

for (const [app, choose, target] of [
  ['SHIP', null, 'driver-done'], ['FOOD', false, 'done'], ['FOOD', true, 'shop-profile'],
]) {
  test('validate and register via WEB as ' + app + ', shop choice ' + choose, async () => {
    const calls = [];
    const preview = previewFetch();
    let client;
    const flow = new Registration(selected => client ??= createAuthClient({
      app: selected, baseUrl: 'https://example.test',
      fetch: (url, init) => {
        calls.push({ url, body: init.body && JSON.parse(init.body), key: init.headers['Idempotency-Key'] });
        return preview.fetcher(url, init);
      },
    }));
    assert.equal(flow.enterPhone('0987'), false);
    assert.equal(flow.step, 'phone');
    assert.equal(flow.enterPhone(' 0981234123 '), true);
    assert.equal(flow.step, 'role');
    assert.equal((await flow.send(app)).kind, 'ok');
    assert.equal(flow.step, 'otp');
    assert.equal((await flow.verify('12345')).code, 'OTP_INVALID');
    assert.equal((await flow.verify('123457')).code, 'OTP_INVALID');
    assert.equal(flow.step, 'otp');
    assert.equal((await flow.verify('123456')).kind, 'ok');
    assert.equal(flow.step, 'details');
    assert.equal((await flow.finish('Nguyễn Văn An', 'ngắn', true)).code, 'BAD_REQUEST');
    assert.equal((await flow.finish('  ', 'matkhau123', true)).code, 'BAD_REQUEST');
    assert.equal((await flow.finish('Nguyễn Văn An', 'matkhau123', false)).code, 'BAD_REQUEST');
    const result = await flow.finish('Nguyễn Văn An', ' matkhau123 ', true);
    assert.equal(result.kind, 'ok');
    if (choose !== null) {
      assert.equal(flow.step, 'shop-question');
      flow.chooseShop(choose);
    }
    assert.equal(flow.step, target);
    assert.equal(flow.phone, '');
    assert.deepEqual(calls[1].body, { phone: '0981234123', purpose: 'REGISTER' });
    assert.deepEqual(calls[3].body, { otp: '123456' });
    const register = calls.at(-1);
    assert.equal(register.body.device.app, app);
    assert.equal(register.body.device.platform, 'WEB');
    assert.equal(register.body.password, ' matkhau123 ');
    assert.ok(register.key);
    assert.deepEqual(register.body.consent, { terms_version: REGISTER_CONSENT.termsVersion, privacy_version: REGISTER_CONSENT.privacyVersion });
  });
}
test('OTP disabled does not start registration', async () => {
  const flow = new Registration(() => ({ registrationConfig: async () => ({ kind: 'ok', value: 'DISABLED_TEST' }) }));
  flow.enterPhone('0981234123');
  assert.equal((await flow.send('FOOD')).code, 'REGISTRATION_UNAVAILABLE');
  assert.equal(flow.step, 'role');
});
// SYSTEM's switch off (NOT_REQUIRED) must not strand WEB: the web still sends its OTP and continues. Only a mode with no OTP
// registration at all (DISABLED_TEST) stops it.
for (const mode of ['REQUIRED', 'NOT_REQUIRED']) {
  test('WEB registration with server mode ' + mode + ' requests the OTP and reaches the code step', async () => {
    const requests = [];
    const flow = new Registration(() => ({
      registrationConfig: async () => ({ kind: 'ok', value: mode }),
      requestRegisterOtp: async body => {
        requests.push(body);
        return { kind: 'ok', value: { verificationId: 'verification-1', expiresAtMs: Date.now() + 60_000, resendAtMs: Date.now() + 1_000 } };
      },
    }));
    assert.equal(flow.enterPhone('0981234123'), true);
    assert.equal((await flow.send('FOOD')).kind, 'ok');
    assert.equal(flow.step, 'otp');
    assert.deepEqual(requests, [{ phone: '0981234123' }]);
  });
}
test('the server answer NOT_REQUIRED is read as a registration mode, not as an unusable answer', async () => {
  const client = createAuthClient({
    app: 'FOOD',
    baseUrl: 'https://example.test',
    fetch: async () => Response.json({ data: { registration_verification: 'NOT_REQUIRED' } }, { status: 200 }),
  });
  assert.deepEqual(await client.registrationConfig(), { kind: 'ok', value: 'NOT_REQUIRED' });
});
test('resume uses server-reported onboarding', () => {
  assert.equal(returnScreen({ activeRole: 'DRIVER' }), 'driver-done');
  const withStates = (shop, driver) => ({ activeRole: 'CUSTOMER', onboarding: { shop, driver } });
  assert.equal(returnScreen(withStates('NOT_STARTED', 'PENDING_APPROVAL')), 'driver-done');
  assert.equal(returnScreen(withStates('NOT_STARTED', 'NOT_STARTED')), 'shop-profile');
  assert.equal(returnScreen(withStates('INCOMPLETE', 'NOT_STARTED')), 'shop-profile');
  assert.equal(returnScreen(withStates('COMPLETED', 'NOT_STARTED')), 'menu');
});
