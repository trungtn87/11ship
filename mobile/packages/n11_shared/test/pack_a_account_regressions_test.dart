import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_shared/testing.dart';

const AppConfig config = AppConfig(apiBaseUrl: 'https://api.example.test', deviceEnvironment: 'fixture-env');

Future<SessionController> signedInWithRole(String active) async {
  final FakeApiTransport api = FakeApiTransport();
  installAccountRoutes(api);
  final Map<String, Object?> identity = <String, Object?>{...identityJson(active: active), 'available_roles': <String>['CUSTOMER', 'SHOP_OWNER']};
  api.routes['POST /v1/client-auth/login'] = (String m, String p, Map<String, String> h, String b) async => json(
      200,
      <String, Object?>{'data': <String, Object?>{...identity, 'access_token': 'fake-access-token-0123456789'}},
      headers: <String, String>{'x-device-binding-id': '33333333-3333-4333-8333-333333333333', 'x-device-binding-generation': '1'});
  final SessionController session = createSessionController(ClientApp.food, config, transport: api, bridge: FakeDeviceBridge());
  await session.start();
  await session.login(phone: '0901234567', password: 'Correct-Horse-9');
  return session;
}

void main() {
  for (final int status in <int>[502, 504]) {
    test('HTTP $status from a gateway is an outcome-unknown answer, so the idempotency key survives the retry', () {
      final AuthFailure failure = failureOf(ApiResponse(status: status, headers: const <String, String>{}, body: '<html>gateway</html>'), endpoint: '/v1/customers/me/orders');
      expect(failure.kind, AuthFailureKind.serverUnavailable);
      expect(failure.outcomeUnknown, isTrue);
    });
  }

  test('HTTP 400 is a refusal, not an unknown outcome', () {
    final AuthFailure failure = failureOf(ApiResponse(status: 400, headers: const <String, String>{}, body: '{}'));
    expect(failure.kind, AuthFailureKind.badRequest);
    expect(failure.outcomeUnknown, isFalse);
  });

  test('m11RoleOf follows the active role: a dual-role account in customer mode uses the customer complaints', () async {
    final SessionController customerMode = await signedInWithRole('CUSTOMER');
    expect(m11RoleOf(customerMode, shipApp: false), M11Role.customer);
    final SessionController shopMode = await signedInWithRole('SHOP_OWNER');
    expect(m11RoleOf(shopMode, shipApp: false), M11Role.shop);
    expect(m11RoleOf(shopMode, shipApp: true), M11Role.shipper);
  });
}
