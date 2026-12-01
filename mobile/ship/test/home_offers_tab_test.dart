import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_shared/testing.dart';
import 'package:ship/ship_home.dart';
import 'package:ship/ship_tabs.dart';

// Home's offers ("Xem tất cả" / a tapped offer) open the Orders tab on "Có thể nhận", not on "Đang thực hiện". The Orders tab may be built only at
// that moment, so the request must reach the hub either way. The hub's own contract is in n11_shared/test/m07_ship_offers_request_test.dart.

const AppConfig config = AppConfig(apiBaseUrl: 'https://api.example.test', deviceEnvironment: 'fixture-env');

HealthTransport healthy() => (Uri uri, Duration t) async => RawHealthResponse(status: 200, body: uri.path == kLivePath ? '{"data":{"status":"ok"}}' : '{"data":{"status":"ready"}}');

Map<String, Object?> _shipperJson() => <String, Object?>{
      ...identityJson(active: 'DRIVER'),
      'user_id': '11111111-1111-4111-8111-111111111111',
      'available_roles': <String>['CUSTOMER', 'DRIVER'],
      'onboarding': <String, Object?>{'shop': 'NOT_STARTED', 'driver': 'ACTIVE'},
    };

Map<String, Object?> _walletJson() => <String, Object?>{
      'wallet': <String, Object?>{'provisioned': true, 'balance_vnd': 150000, 'held_vnd': 0, 'available_vnd': 150000},
      'limits': <String, Object?>{'topup_min_vnd': 100000, 'withdraw_min_vnd': 10000},
      'commission_vnd': 1000,
      'open_withdrawals': 0,
      'driver_status': 'ACTIVE',
      'limited_access': false,
    };

Future<void> _settle(WidgetTester tester) async {
  for (int i = 0; i < 6; i++) {
    await tester.pump(const Duration(milliseconds: 30));
  }
}

void main() {
  testWidgets('Home offers open the Orders tab on "Có thể nhận", not on "Đang thực hiện"', (WidgetTester tester) async {
    tester.view.physicalSize = const Size(1080, 2340);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);

    final FakeApiTransport api = FakeApiTransport();
    installAccountRoutes(api);
    api.routes['POST /v1/client-auth/login'] = (String m, String p, Map<String, String> h, String b) async =>
        json(200, <String, Object?>{'data': <String, Object?>{..._shipperJson(), 'access_token': 'fake-access-token-0123456789'}}, headers: <String, String>{'x-device-binding-id': '33333333-3333-4333-8333-333333333333', 'x-device-binding-generation': '1'});
    api.routes['GET /v1/client-auth/me'] = (String m, String p, Map<String, String> h, String b) async => json(200, <String, Object?>{'data': _shipperJson()});
    api.routes['GET /v1/driver/wallet'] = (String m, String p, Map<String, String> h, String b) async => json(200, <String, Object?>{'data': _walletJson()});
    api.routes['GET /v1/driver/wallet/transactions'] = (String m, String p, Map<String, String> h, String b) async => json(200, <String, Object?>{'data': <String, Object?>{'items': <Object?>[], 'next_cursor': null}});

    final SessionController session = createSessionController(ClientApp.ship, config, transport: api, bridge: FakeDeviceBridge());
    final AppFlows built = createFlows(ClientApp.ship, session, config, transport: api);
    // Same flows, with the Shipper's deliveries served by the sample source so the lists have known content.
    final AppFlows flows = AppFlows(
      session: built.session,
      reset: built.reset,
      driver: built.driver,
      notifications: built.notifications,
      notificationSource: built.notificationSource,
      push: built.push,
      feedback: built.feedback,
      picker: built.picker,
      shipperDeliveries: SampleShipperSource(),
    );
    await session.start();
    await session.login(phone: '0901234567', password: 'Correct-Horse-9');

    await tester.pumpWidget(N11App(brand: shipBrand, tabs: buildShipTabs(session, flows: flows), config: config, transport: healthy(), pollInterval: Duration.zero));
    await _settle(tester);
    expect(session.identity?.driverOnboarding, 'ACTIVE');

    // Home's "Xem tất cả" and a tapped offer both call ShipHome.onOpenOrders.
    tester.widget<ShipHome>(find.byType(ShipHome)).onOpenOrders!();
    await _settle(tester);

    expect(find.textContaining('G-300001'), findsWidgets, reason: 'the Orders tab shows "Có thể nhận"');
    expect(find.textContaining('G-200001'), findsNothing, reason: 'and not "Đang thực hiện"');

    await tester.pumpWidget(const SizedBox());
  });
}
