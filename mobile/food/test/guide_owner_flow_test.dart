import 'dart:async';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:food/food_tabs.dart';
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_shared/testing.dart';

const AppConfig config = AppConfig(apiBaseUrl: 'https://api.example.test', deviceEnvironment: 'fixture-env');

const String ownerKey = 'n11.guide.v2.food.owner';
const String ownerOrderKey = 'n11.guide.v2.food.owner.g1';
const String customerKey = 'n11.guide.v2.food';

HealthTransport healthy() => (Uri uri, Duration t) async => RawHealthResponse(status: 200, body: uri.path == kLivePath ? '{"data":{"status":"ok"}}' : '{"data":{"status":"ready"}}');

final GlobalKey boundary = GlobalKey();

class _Rig {
  _Rig(this.api, this.session, this.store, this.server, this.menu, this.orders, this.orderStore, this.setActive);

  final FakeApiTransport api;
  final SessionController session;
  final MemoryGuideProgressStore store;
  final FakeShopOpsServer server;
  final FakeMenuApi menu;
  final OrderRuntime orders;
  final SampleOrderStore orderStore;
  final Future<void> Function(String role) setActive;
}

Future<void> _settle(WidgetTester tester) async {
  for (int i = 0; i < 12; i++) {
    await tester.pump(const Duration(milliseconds: 40));
  }
}

Future<_Rig> _rig(
  WidgetTester tester, {
  String active = 'SHOP_OWNER',
  Map<String, int>? saved,
  String shopStatus = 'ACTIVE',
  bool withDishes = false,
  double width = 390,
  double height = 844,
  double textScale = 1,
  String? orderStatus,
}) async {
  tester.view.physicalSize = Size(width * 2, height * 2);
  tester.view.devicePixelRatio = 2;
  tester.platformDispatcher.textScaleFactorTestValue = textScale;
  addTearDown(tester.view.reset);
  addTearDown(tester.platformDispatcher.clearAllTestValues);
  final FakeApiTransport api = FakeApiTransport();
  installAccountRoutes(api);
  String role = active;
  api.routes['GET /v1/client-auth/me'] = (String m, String p, Map<String, String> h, String b) async => json(200, <String, Object?>{
        'data': <String, Object?>{...identityJson(active: role), 'available_roles': <String>['CUSTOMER', 'SHOP_OWNER']},
      });
  final FakeShopOpsServer server = FakeShopOpsServer(api)
    ..status = shopStatus
    ..reason = 'ONLINE'
    ..hours = <Map<String, Object?>>[
      for (int d = 1; d <= 7; d++) <String, Object?>{'weekday': d, 'start_minute': 420, 'end_minute': 1320, 'end_day_offset': 0},
    ];
  final SessionController session = createSessionController(ClientApp.food, config, transport: api, bridge: FakeDeviceBridge());
  await tester.runAsync(() async {
    await session.start();
    await session.login(phone: '0901234567', password: 'Correct-Horse-9');
    await session.refreshIdentity();
  });
  addTearDown(session.dispose);
  final FakeMenuApi menu = FakeMenuApi(
    items: withDishes
        ? <MenuItem>[FakeMenuApi.item('a', 'Ốc hương hấp', 120000, 'c1'), FakeMenuApi.item('b', 'Ngao hấp', 60000, 'c2')]
        : <MenuItem>[],
  );
  final M02Flows m02 = createM02Flows(session: session, location: FakeLocationProvider(), menuApi: menu, picker: FakeImagePicker(), discoveryApi: FakeDiscoveryApi(), pollEvery: Duration.zero);
  addTearDown(m02.dispose);
  final SampleOrderStore orderStore = SampleOrderStore();
  if (orderStatus != null) {
    orderStore.seed(status: orderStatus);
  }
  final OrderRuntime orders = OrderRuntime(customer: SampleCustomerOrders(orderStore), shop: SampleShopOrders(orderStore), cart: CartController(source: SampleCustomerOrders(orderStore)));
  addTearDown(orders.cart.dispose);
  final AppFlows flows = AppFlows(session: session, reset: ResetController(transport: api, session: session), m02: m02, orders: orders);
  addTearDown(flows.reset.dispose);
  final MemoryGuideProgressStore store = MemoryGuideProgressStore(values: saved);
  await tester.pumpWidget(RepaintBoundary(
    key: boundary,
    child: N11App(
      navigationIdentity: session.identity?.userId,
      brand: foodBrand,
      tabs: buildFoodTabs(session, flows: flows),
      config: config,
      transport: healthy(),
      pollInterval: Duration.zero,
      session: session,
      guideStore: store,
      keepBottomNavOnChildRoutes: true,
    ),
  ));
  await _settle(tester);
  return _Rig(api, session, store, server, menu, orders, orderStore, (String next) async {
    role = next;
    await tester.runAsync(session.refreshIdentity);
    await _settle(tester);
  });
}

String _text(WidgetTester t) => t.widget<Text>(find.byKey(const Key('guide-text'))).data!;

bool _coach(WidgetTester t) => find.byKey(const Key('guide-coach')).evaluate().isNotEmpty;

Future<void> _openManage(WidgetTester tester) async {
  await tester.tap(find.byIcon(Icons.person_outline));
  await _settle(tester);
  await tester.ensureVisible(find.text('Quản lý quán'));
  await _settle(tester);
  await tester.tap(find.text('Quản lý quán'));
  await _settle(tester);
}

Future<void> _next(WidgetTester tester) async {
  await tester.tap(find.byKey(const Key('guide-next')));
  await _settle(tester);
}

Future<void> _tapHole(WidgetTester tester) async {
  await tester.tap(find.byKey(const Key('guide-hole')));
  await _settle(tester);
}

Future<void> _openOrder(WidgetTester tester, _Rig rig) async {
  final NavigatorState nav = tester.state<NavigatorState>(find.byType(Navigator).first);
  unawaited(nav.push(n11Route(ShopOrderDetailScreen(runtime: rig.orders, orderId: rig.orderStore.lastOrderId!))));
  await _settle(tester);
  await _settle(tester);
}

void main() {
  final String? out = Platform.environment['N11_SCREENSHOTS'];

  setUpAll(() async {
    if (out == null) return;
    final FontLoader loader = FontLoader('packages/n11_shared/PlusJakartaSans');
    for (final String w in <String>['Regular', 'Medium', 'SemiBold', 'Bold', 'ExtraBold']) {
      final Uint8List bytes = File('../packages/n11_shared/assets/fonts/PlusJakartaSans-$w.ttf').readAsBytesSync();
      loader.addFont(Future<ByteData>.value(ByteData.sublistView(bytes)));
    }
    await loader.load();
    final FontLoader icons = FontLoader('MaterialIcons');
    icons.addFont(rootBundle.load('fonts/MaterialIcons-Regular.otf'));
    await icons.load();
  });

  Future<void> shot(WidgetTester tester, String name) async {
    if (out == null) return;
    await _settle(tester);
    final RenderRepaintBoundary object = tester.renderObject(find.byKey(boundary));
    final ui.Image image = (await tester.runAsync(() => object.toImage(pixelRatio: 2)))!;
    final ByteData? data = await tester.runAsync<ByteData?>(() => image.toByteData(format: ui.ImageByteFormat.png));
    Directory(out).createSync(recursive: true);
    File('$out/$name.png').writeAsBytesSync(data!.buffer.asUint8List());
  }

  testWidgets('group C walks status, hours, menu, then add dish, and saves progress apart from the customer', (WidgetTester tester) async {
    final _Rig rig = await _rig(tester);
    expect(_coach(tester), isFalse);
    await _openManage(tester);
    expect(_text(tester), startsWith('Chào chủ quán'));
    expect(find.byKey(const Key('guide-step-count')), findsOneWidget);
    expect(tester.widget<Text>(find.byKey(const Key('guide-step-count'))).data, 'Bước 1 trên 4');
    await shot(tester, 'quan-c1');
    await _next(tester);
    expect(_text(tester), contains('giờ mở cửa'));
    await shot(tester, 'quan-c2');
    await _next(tester);
    expect(_text(tester), contains('lên thực đơn'));
    await shot(tester, 'quan-c3');
    await _tapHole(tester);
    expect(find.byKey(const Key('menu-add-empty')), findsOneWidget);
    expect(_text(tester), startsWith('Bấm đây để thêm món'));
    await shot(tester, 'quan-c4');
    expect(rig.store.values[ownerKey], 3);
    await _tapHole(tester);
    expect(rig.store.values[ownerKey], 4);
    expect(find.byKey(const Key('guide-coach')), findsNothing);
    expect(rig.store.values.containsKey(customerKey), isFalse);
    expect(find.text('Thêm món').evaluate().length, greaterThan(0));
  });

  testWidgets('C4 also shows on the footer button when the shop already has dishes', (WidgetTester tester) async {
    await _rig(tester, withDishes: true, saved: <String, int>{ownerKey: 2});
    await _openManage(tester);
    expect(_text(tester), contains('lên thực đơn'));
    await _tapHole(tester);
    expect(find.byKey(const Key('menu-add')), findsOneWidget);
    expect(_text(tester), startsWith('Bấm đây để thêm món'));
  });

  testWidgets('an unfinished profile shows no group C until it is done', (WidgetTester tester) async {
    final _Rig rig = await _rig(tester, shopStatus: 'INCOMPLETE');
    await _openManage(tester);
    expect(find.byKey(const Key('manage-hours')), findsOneWidget);
    expect(_coach(tester), isFalse);
    expect(rig.store.values.containsKey(ownerKey), isFalse);
  });

  testWidgets('a disabled shop shows no group C', (WidgetTester tester) async {
    await _rig(tester, shopStatus: 'DISABLED');
    await _openManage(tester);
    expect(find.byKey(const Key('manage-hours')), findsOneWidget);
    expect(_coach(tester), isFalse);
  });

  testWidgets('skipping in group C turns off both owner groups and nothing of the customer', (WidgetTester tester) async {
    final _Rig rig = await _rig(tester);
    await _openManage(tester);
    await tester.tap(find.byKey(const Key('guide-skip')));
    await _settle(tester);
    expect(_coach(tester), isFalse);
    expect(rig.store.values[ownerKey], 4);
    expect(rig.store.values[ownerOrderKey], 2);
    expect(rig.store.values.containsKey(customerKey), isFalse);
  });

  testWidgets('a second run with finished progress shows nothing', (WidgetTester tester) async {
    await _rig(tester, saved: <String, int>{ownerKey: 4, ownerOrderKey: 2});
    await _openManage(tester);
    expect(_coach(tester), isFalse);
  });

  testWidgets('the guide does not reach the customer, and the customer one does not reach the owner', (WidgetTester tester) async {
    final _Rig rig = await _rig(tester, saved: <String, int>{ownerKey: 4, ownerOrderKey: 2});
    await rig.setActive('CUSTOMER');
    expect(rig.session.identity?.activeRole, 'CUSTOMER');
    GuideController scope() => GuideScope.maybeOf(tester.element(find.byType(N11Shell)))!;
    expect(scope().steps, same(customerGuideSteps));
    scope().skip();
    await _settle(tester);
    expect(rig.store.values[customerKey], 9);
    expect(rig.store.values[ownerKey], 4);
    await rig.setActive('SHOP_OWNER');
    expect(scope().steps, same(ownerGuideSteps));
    expect(_coach(tester), isFalse);
  });

  testWidgets('owner progress stays when the owner switches to customer and back', (WidgetTester tester) async {
    final _Rig rig = await _rig(tester, saved: <String, int>{customerKey: 9});
    await _openManage(tester);
    await _next(tester);
    expect(_text(tester), contains('giờ mở cửa'));
    await rig.setActive('CUSTOMER');
    expect(_coach(tester), isFalse);
    await rig.setActive('SHOP_OWNER');
    expect(rig.store.values[ownerKey], 1);
  });

  testWidgets('replay in shop mode restarts groups C and D and lands on the manage screen', (WidgetTester tester) async {
    final _Rig rig = await _rig(tester, saved: <String, int>{ownerKey: 4, ownerOrderKey: 2, customerKey: 9});
    await tester.tap(find.byIcon(Icons.person_outline));
    await _settle(tester);
    await tester.ensureVisible(find.byKey(const Key('open-help-center')));
    await _settle(tester);
    await tester.tap(find.byKey(const Key('open-help-center')));
    await _settle(tester);
    expect(find.byKey(const Key('help-replay-guide')), findsOneWidget);
    await tester.tap(find.byKey(const Key('help-replay-guide')));
    await _settle(tester);
    expect(rig.store.values[ownerKey], 0);
    expect(rig.store.values[ownerOrderKey], 0);
    expect(rig.store.values[customerKey], 9);
    expect(find.byKey(const Key('status-card')), findsOneWidget);
    expect(_text(tester), startsWith('Chào chủ quán'));
  });

  testWidgets('D1 shows on a new order, a tap on the lit area never confirms it, Tiếp nhé closes it', (WidgetTester tester) async {
    final _Rig rig = await _rig(tester, saved: <String, int>{ownerKey: 4}, orderStatus: 'PENDING_CONFIRMATION');
    await _openOrder(tester, rig);
    expect(find.byKey(const Key('order-confirm')), findsOneWidget);
    expect(_text(tester), startsWith('Có đơn mới!'));
    expect(find.byKey(const Key('guide-step-count')), findsNothing);
    expect(find.byKey(const Key('guide-hand')), findsNothing);
    expect(find.byKey(const Key('guide-hole')), findsNothing);
    await shot(tester, 'quan-d1');
    final Rect hole = tester.getRect(find.byKey(const Key('order-confirm')));
    await tester.tapAt(hole.center);
    await _settle(tester);
    expect(_text(tester), startsWith('Có đơn mới!'));
    expect(find.byKey(const Key('order-confirm')), findsOneWidget);
    expect(find.byType(AlertDialog), findsNothing);
    expect(find.byKey(const Key('guide-skip')), findsOneWidget);
    await _next(tester);
    expect(_coach(tester), isFalse);
    expect(rig.store.values[ownerOrderKey], 1);
  });

  testWidgets('D2 shows on a preparing order and the lit area does not call a shipper', (WidgetTester tester) async {
    final _Rig rig = await _rig(tester, saved: <String, int>{ownerKey: 4, ownerOrderKey: 1}, orderStatus: 'PREPARING');
    await _openOrder(tester, rig);
    expect(find.byKey(const Key('order-call')), findsOneWidget);
    expect(_text(tester), contains('quá 40 phút khách có thể hủy đơn'));
    await shot(tester, 'quan-d2');
    await tester.tapAt(tester.getRect(find.byKey(const Key('order-call'))).center);
    await _settle(tester);
    expect(find.byKey(const Key('call-payer-customer')), findsNothing);
    expect(_text(tester), contains('gọi shipper'));
    await tester.tap(find.byKey(const Key('guide-skip')));
    await _settle(tester);
    expect(rig.store.values[ownerKey], 4);
    expect(rig.store.values[ownerOrderKey], 2);
  });

  testWidgets('no order screen anchors means no D step, and skip in D also ends group C', (WidgetTester tester) async {
    final _Rig rig = await _rig(tester, orderStatus: 'PENDING_CONFIRMATION');
    await _openOrder(tester, rig);
    expect(_text(tester), startsWith('Có đơn mới!'));
    await tester.tap(find.byKey(const Key('guide-skip')));
    await _settle(tester);
    expect(rig.store.values[ownerKey], 4);
    expect(rig.store.values[ownerOrderKey], 2);
    tester.state<NavigatorState>(find.byType(Navigator).first).pop();
    await _settle(tester);
    await _openManage(tester);
    expect(_coach(tester), isFalse);
  });

  testWidgets('small screen with large text keeps the owner guide usable and does not overflow by itself', (WidgetTester tester) async {
    final List<String> errors = <String>[];
    final void Function(FlutterErrorDetails)? previous = FlutterError.onError;
    FlutterError.onError = (FlutterErrorDetails d) => errors.add(d.toString());
    addTearDown(() => FlutterError.onError = previous);
    await _rig(tester, width: 320, height: 568, textScale: 1.6);
    await _openManage(tester);
    expect(_coach(tester), isTrue);
    expect(errors.where((String e) => e.contains('guide_coach')), isEmpty);
    expect(find.byKey(const Key('guide-skip')).hitTestable(), findsOneWidget);
    await shot(tester, 'quan-small');
  });
}
