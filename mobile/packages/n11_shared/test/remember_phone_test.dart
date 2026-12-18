import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_shared/testing.dart';

const AppConfig config = AppConfig(apiBaseUrl: 'https://api.example.test', deviceEnvironment: 'fixture-env');

Future<SessionController> sessionWith(MemorySavedPhoneStore store, {int loginStatus = 200, bool offline = false}) async {
  final FakeApiTransport api = FakeApiTransport();
  installAccountRoutes(api);
  api.routes['POST /v1/client-auth/login'] = (String m, String p, Map<String, String> h, String b) async => loginStatus == 200
      ? json(
          200,
          <String, Object?>{'data': <String, Object?>{...identityJson(active: 'CUSTOMER'), 'access_token': 'fake-access-token-0123456789'}},
          headers: <String, String>{'x-device-binding-id': '33333333-3333-4333-8333-333333333333', 'x-device-binding-generation': '1'},
        )
      : apiError(loginStatus, 'INVALID_CREDENTIALS');
  final SessionController session = createSessionController(ClientApp.food, config, transport: api, bridge: FakeDeviceBridge(), phoneStore: store);
  await session.start();
  if (offline) {
    api.failNext = const AuthFailure(AuthFailureKind.unknownOutcome);
  }
  return session;
}

Future<void> pumpLogin(WidgetTester tester, SessionController session, {required bool enabled}) async {
  await tester.pumpWidget(
    MaterialApp(
      home: FeatureScope(
        walletUiEnabled: false,
        rememberPhoneEnabled: enabled,
        child: LoginScreen(session: session, brand: foodBrand),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

String phoneText(WidgetTester tester) => tester.widget<TextField>(find.byKey(const Key('login-phone'))).controller!.text;

void main() {
  test('successful login stores the normalized phone and never the password', () async {
    final MemorySavedPhoneStore store = MemorySavedPhoneStore();
    final SessionController session = await sessionWith(store);
    expect(await session.login(phone: '0901234567', password: 'Correct-Horse-9', rememberPhone: true), isTrue);
    expect(store.value, '+84901234567');
  });

  test('wrong password does not store the phone', () async {
    final MemorySavedPhoneStore store = MemorySavedPhoneStore();
    final SessionController session = await sessionWith(store, loginStatus: 401);
    expect(await session.login(phone: '0901234567', password: 'wrong-password', rememberPhone: true), isFalse);
    expect(store.value, isNull);
    expect(store.writes, 0);
  });

  test('network failure mid-login does not store the phone', () async {
    final MemorySavedPhoneStore store = MemorySavedPhoneStore();
    final SessionController session = await sessionWith(store, offline: true);
    expect(await session.login(phone: '0901234567', password: 'Correct-Horse-9', rememberPhone: true), isFalse);
    expect(store.writes, 0);
  });

  test('second login with the same phone does not write again', () async {
    final MemorySavedPhoneStore store = MemorySavedPhoneStore();
    final SessionController session = await sessionWith(store);
    await session.login(phone: '0901234567', password: 'Correct-Horse-9', rememberPhone: true);
    await session.logout();
    await session.login(phone: '0901234567', password: 'Correct-Horse-9', rememberPhone: true);
    expect(store.writes, 1);
  });

  test('switch off never writes', () async {
    final MemorySavedPhoneStore store = MemorySavedPhoneStore();
    final SessionController session = await sessionWith(store);
    await session.login(phone: '0901234567', password: 'Correct-Horse-9');
    expect(store.writes, 0);
    expect(store.value, isNull);
  });

  test('logout keeps the saved phone', () async {
    final MemorySavedPhoneStore store = MemorySavedPhoneStore();
    final SessionController session = await sessionWith(store);
    await session.login(phone: '0901234567', password: 'Correct-Horse-9', rememberPhone: true);
    await session.logout();
    expect(store.value, '+84901234567');
  });

  test('account deletion clears the saved phone, wallet-only deletion keeps it', () async {
    final MemorySavedPhoneStore store = MemorySavedPhoneStore(value: '+84901234567');
    final SessionController session = await sessionWith(store);
    await session.endAfterAccountDeletion(walletOnly: true);
    expect(store.value, '+84901234567');
    await session.endAfterAccountDeletion();
    await Future<void>.delayed(Duration.zero);
    expect(store.value, isNull);
  });

  test('missing, empty, corrupt or oversized stored values are ignored', () async {
    for (final String? raw in <String?>[null, '', '   ', 'abc', '12345', '+8490123456789012345678901234567890', '0000000000']) {
      final MemorySavedPhoneStore store = MemorySavedPhoneStore(value: raw);
      expect(await readSavedPhone(store), isNull, reason: '$raw');
    }
  });

  test('a failing store never breaks manual login', () async {
    final MemorySavedPhoneStore store = MemorySavedPhoneStore(failing: true);
    final SessionController session = await sessionWith(store);
    expect(await session.savedPhone(), isNull);
    expect(await session.login(phone: '0901234567', password: 'Correct-Horse-9', rememberPhone: true), isTrue);
    await session.forgetPhone();
  });

  test('app-updates flag defaults off when absent or when the call fails', () async {
    final FakeApiTransport api = FakeApiTransport();
    api.routes['GET /v1/app-updates/check?component=FOOD&version_code=1'] = (String m, String p, Map<String, String> h, String b) async => json(200, <String, Object?>{'data': <String, Object?>{}});
    final AppUpdateController controller = AppUpdateController(transport: api, component: 'FOOD', installedVersionCode: 1, installedVersionName: '1.0.0', platform: _Platform());
    await controller.check(force: true);
    expect(controller.rememberPhoneEnabled, isFalse);
    api.routes['GET /v1/app-updates/check?component=FOOD&version_code=1'] = (String m, String p, Map<String, String> h, String b) async => json(200, <String, Object?>{'data': <String, Object?>{'remember_phone_enabled': true}});
    await controller.check(force: true);
    expect(controller.rememberPhoneEnabled, isTrue);
    api.failNext = const AuthFailure(AuthFailureKind.unknownOutcome);
    await controller.check(force: true);
    expect(controller.rememberPhoneEnabled, isFalse);
  });

  testWidgets('switch on prefills the phone, focuses the password and offers another number', (WidgetTester tester) async {
    final MemorySavedPhoneStore store = MemorySavedPhoneStore(value: '+84901234567');
    final SessionController session = await sessionWith(store);
    await pumpLogin(tester, session, enabled: true);
    expect(phoneText(tester), '+84901234567');
    expect(tester.widget<TextField>(find.byKey(const Key('login-password'))).focusNode!.hasFocus, isTrue);
    expect(tester.widget<TextField>(find.byKey(const Key('login-phone'))).autofillHints, isNotEmpty);
    expect(tester.widget<TextField>(find.byKey(const Key('login-password'))).autofillHints, contains(AutofillHints.password));
    await tester.tap(find.byKey(const Key('login-use-another')));
    await tester.pumpAndSettle();
    expect(phoneText(tester), isEmpty);
    expect(store.value, isNull);
    expect(find.byKey(const Key('login-use-another')), findsNothing);
  });

  testWidgets('switch off behaves as before: no prefill, no button', (WidgetTester tester) async {
    final MemorySavedPhoneStore store = MemorySavedPhoneStore(value: '+84901234567');
    final SessionController session = await sessionWith(store);
    await pumpLogin(tester, session, enabled: false);
    expect(phoneText(tester), isEmpty);
    expect(find.byKey(const Key('login-use-another')), findsNothing);
  });

  testWidgets('empty or corrupt stored value leaves the login form empty', (WidgetTester tester) async {
    final SessionController session = await sessionWith(MemorySavedPhoneStore(value: 'junk'));
    await pumpLogin(tester, session, enabled: true);
    expect(phoneText(tester), isEmpty);
    expect(find.byKey(const Key('login-use-another')), findsNothing);
  });
}

class _Platform implements UpdatePlatform {
  @override
  Future<String> dataDirectory() async => '.';
}
