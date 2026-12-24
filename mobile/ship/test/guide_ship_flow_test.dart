import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_shared/testing.dart';
import 'package:ship/ship_tabs.dart';

const AppConfig config = AppConfig(apiBaseUrl: 'https://api.example.test', deviceEnvironment: 'fixture-env');

HealthTransport healthy() => (Uri uri, Duration t) async => RawHealthResponse(status: 200, body: uri.path == kLivePath ? '{"data":{"status":"ok"}}' : '{"data":{"status":"ready"}}');

Map<String, Object?> _shipperJson({String onboarding = 'ACTIVE'}) => <String, Object?>{
      ...identityJson(active: 'DRIVER'),
      'user_id': '11111111-1111-4111-8111-111111111111',
      'available_roles': <String>['CUSTOMER', 'DRIVER'],
      'onboarding': <String, Object?>{'shop': 'NOT_STARTED', 'driver': onboarding},
    };

Map<String, Object?> _profile() => <String, Object?>{
      'driver_id': '55555555-5555-4555-8555-555555555555',
      'user_id': '11111111-1111-4111-8111-111111111111',
      'shipper_code': 'SH000001',
      'full_name': 'Trần Văn Shipper',
      'phone': '+84901234567',
      'plate_number': null,
      'status': 'ACTIVE',
      'review_state': 'APPROVED',
      'accepting_deliveries': false,
      'version': 1,
    };

class _Rig {
  _Rig(this.session, this.flows, this.source, this.store, this.server);

  final SessionController session;
  final AppFlows flows;
  final SampleShipperSource source;
  final MemoryGuideProgressStore store;
  final FakeDriverServer server;
}

Future<void> _settle(WidgetTester tester) async {
  for (int i = 0; i < 10; i++) {
    await tester.pump(const Duration(milliseconds: 40));
  }
}

Future<_Rig> _rig(WidgetTester tester, {bool signedIn = true, Map<String, int>? saved}) async {
  final TestDefaultBinaryMessenger messenger = tester.binding.defaultBinaryMessenger;
  messenger.setMockMethodCallHandler(const MethodChannel('vn.eleven/m14/gps'), (MethodCall call) async => null);
  messenger.setMockMethodCallHandler(const MethodChannel('vn.eleven/m14'), (MethodCall call) async => <String, dynamic>{'recording': false});
  tester.view.physicalSize = const Size(1170, 2532);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  final FakeApiTransport api = FakeApiTransport();
  installAccountRoutes(api);
  api.routes['POST /v1/client-auth/login'] = (String m, String p, Map<String, String> h, String b) async =>
      json(200, <String, Object?>{'data': <String, Object?>{..._shipperJson(), 'access_token': 'fake-access-token-0123456789'}}, headers: <String, String>{'x-device-binding-id': '33333333-3333-4333-8333-333333333333', 'x-device-binding-generation': '1'});
  api.routes['GET /v1/client-auth/me'] = (String m, String p, Map<String, String> h, String b) async => json(200, <String, Object?>{'data': _shipperJson()});
  final FakeDriverServer server = FakeDriverServer(api)
    ..profile = _profile()
    ..walletReady = true;
  final SessionController session = createSessionController(ClientApp.ship, config, transport: api, bridge: FakeDeviceBridge());
  final AppFlows built = createFlows(ClientApp.ship, session, config, transport: api);
  final SampleShipperSource source = SampleShipperSource();
  final AppFlows flows = AppFlows(
    session: built.session,
    reset: built.reset,
    driver: built.driver,
    notifications: built.notifications,
    notificationSource: built.notificationSource,
    push: built.push,
    feedback: built.feedback,
    picker: built.picker,
    shipperDeliveries: source,
  );
  await session.start();
  if (signedIn) {
    await session.login(phone: '0901234567', password: 'Correct-Horse-9');
  }
  final MemoryGuideProgressStore store = MemoryGuideProgressStore(values: saved);
  await tester.pumpWidget(N11App(brand: shipBrand, tabs: buildShipTabs(session, flows: flows), config: config, transport: healthy(), pollInterval: Duration.zero, session: session, guideStore: store));
  await _settle(tester);
  return _Rig(session, flows, source, store, server);
}

String _text(WidgetTester t) => t.widget<Text>(find.byKey(const Key('guide-text'))).data!;

void main() {
  const String keyA = 'n11.guide.v2.ship';
  const String keyB = 'n11.guide.v2.ship.g1';

  testWidgets('a guest sees only the login step on the real home', (WidgetTester tester) async {
    final _Rig rig = await _rig(tester, signedIn: false);
    expect(rig.session.status, SessionStatus.guest);
    expect(_text(tester), contains('robot 11Ship'));
    expect(find.byKey(const Key('guide-step-count')), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a signed-in shipper walks the intro on the real home and tabs, then the guide stays away', (WidgetTester tester) async {
    final _Rig rig = await _rig(tester);
    expect(rig.session.identity?.driverOnboarding, 'ACTIVE');
    expect(_text(tester), contains('bật online'));
    expect(find.text('Bước 1 trên 3'), findsOneWidget);
    expect(find.byKey(const Key('guide-next')), findsOneWidget);
    await tester.tap(find.byKey(const Key('guide-next')));
    await _settle(tester);
    expect(_text(tester), contains('Đơn gần bạn'));
    expect(find.text('Bước 2 trên 3'), findsOneWidget);
    await tester.tap(find.byKey(const Key('guide-next')));
    await _settle(tester);
    expect(_text(tester), contains('Đơn đang giao'));
    expect(find.text('Bước 3 trên 3'), findsOneWidget);
    await tester.tap(find.byKey(const Key('guide-next')));
    await _settle(tester);
    expect(_text(tester), contains('Tiền kiếm'));
    expect(find.byKey(const Key('guide-skip')), findsNothing);
    await tester.tap(find.byKey(const Key('guide-next')));
    await _settle(tester);
    expect(find.byKey(const Key('guide-coach')), findsNothing);
    expect(rig.store.values[keyA], 5);
    expect(find.byKey(const Key('home-offers')), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('order steps show on the real orders tab and detail, and the lit buttons are not pressed by the tour', (WidgetTester tester) async {
    final _Rig rig = await _rig(tester, saved: <String, int>{keyA: 5});
    expect(find.byKey(const Key('guide-coach')), findsNothing);
    await tester.tap(find.byKey(const Key('tab-orders')));
    await _settle(tester);
    expect(find.byKey(const Key('guide-coach')), findsNothing);
    expect(rig.store.values[keyB], isNull);
    await tester.tap(find.text('Có thể nhận'));
    await _settle(tester);
    expect(_text(tester), contains('Có đơn rồi'));
    expect(find.byKey(const Key('guide-step-count')), findsNothing);
    expect(find.byKey(const Key('guide-skip')), findsOneWidget);
    await _settle(tester);
    await _settle(tester);
    final Rect button = tester.getRect(find.byKey(const Key('m07-accept-o-1')));
    final Rect bubble = tester.getRect(find.byKey(const Key('guide-text')));
    final Rect drop = tester.getRect(find.textContaining('Giao:').first);
    expect(bubble.top, greaterThan(button.bottom));
    expect(drop.bottom, lessThan(button.top));
    expect(drop.top, greaterThan(0));
    expect(find.text('Quán Mẫu'), findsOneWidget);
    expect(tester.getRect(find.text('Quán Mẫu')).top, greaterThan(0));
    final int before = (await rig.source.offers()).length;
    await tester.tap(find.byKey(const Key('m07-accept-o-1')));
    await _settle(tester);
    expect((await rig.source.offers()).length, before - 1);
    expect(rig.store.values[keyB], 1);
    expect(_text(tester), contains('cầm hàng'));
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('skip on the home turns off the order steps too', (WidgetTester tester) async {
    final _Rig rig = await _rig(tester);
    await tester.tap(find.byKey(const Key('guide-skip')));
    await _settle(tester);
    expect(rig.store.values[keyA], 5);
    expect(rig.store.values[keyB], 3);
    await tester.tap(find.byKey(const Key('tab-orders')));
    await _settle(tester);
    await tester.tap(find.text('Có thể nhận'));
    await _settle(tester);
    expect(find.byKey(const Key('guide-coach')), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('replay from Trợ giúp restarts both groups', (WidgetTester tester) async {
    final _Rig rig = await _rig(tester, saved: <String, int>{keyA: 5, keyB: 3});
    expect(find.byKey(const Key('guide-coach')), findsNothing);
    await tester.tap(find.byKey(const Key('tab-account')));
    await _settle(tester);
    await tester.ensureVisible(find.byKey(const Key('open-help-center')));
    await tester.tap(find.byKey(const Key('open-help-center')));
    await _settle(tester);
    expect(find.byKey(const Key('help-replay-guide')), findsOneWidget);
    await tester.tap(find.byKey(const Key('help-replay-guide')));
    await _settle(tester);
    expect(rig.store.values[keyA], 0);
    expect(rig.store.values[keyB], 0);
    expect(find.byKey(const Key('guide-coach')), findsOneWidget);
    expect(_text(tester), contains('bật online'));
    await tester.pumpWidget(const SizedBox());
  });
}
