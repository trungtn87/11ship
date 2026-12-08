import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:food/food_tabs.dart';
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_shared/testing.dart';

const AppConfig config = AppConfig(apiBaseUrl: 'https://api.example.test', deviceEnvironment: 'fixture-env');

HealthTransport healthy() => (Uri uri, Duration t) async => RawHealthResponse(status: 200, body: uri.path == kLivePath ? '{"data":{"status":"ok"}}' : '{"data":{"status":"ready"}}');

Future<FakeDiscoveryApi> pumpFood(WidgetTester tester, FakeDiscoveryApi discovery) async {
  tester.view.physicalSize = const Size(390 * 3, 800 * 3);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  final FakeApiTransport api = FakeApiTransport();
  installAccountRoutes(api);
  installResetRoutes(api);
  final SessionController session = createSessionController(ClientApp.food, config, transport: api, bridge: FakeDeviceBridge());
  final AppFlows flows = createFlows(ClientApp.food, session, config, transport: api, location: FakeLocationProvider(), menuApi: FakeMenuApi(), discoveryApi: discovery, publicApi: FakePublicShopApi(null));
  await session.start();
  await tester.pumpWidget(N11App(brand: foodBrand, tabs: buildFoodTabs(session, flows: flows), config: config, transport: healthy(), pollInterval: Duration.zero));
  await tester.pumpAndSettle();
  return discovery;
}

FakeDiscoveryApi withDay({Map<String, int> sold = const <String, int>{}}) => FakeDiscoveryApi(
      shops: <FakeShopEntry>[
        FakeShopEntry('s1', 'Ốc 11', dishes: const <FakeDishEntry>[
          FakeDishEntry('d1', 'Ốc hương hấp', 120000, 'c1'),
          FakeDishEntry('d2', 'Bạch tuộc nướng', 90000, 'c1'),
          FakeDishEntry('d3', 'Cua rang', 250000, 'c2'),
        ]),
      ],
    )..soldToday = sold;

void main() {
  testWidgets('BXH tab: the dishes bought most today in order, with place and count; a dish with no sale is not shown', (WidgetTester tester) async {
    final FakeDiscoveryApi discovery = await pumpFood(tester, withDay(sold: <String, int>{'d1': 3, 'd2': 7}));
    await tester.tap(find.byKey(const Key('tab-ranking')));
    await tester.pumpAndSettle();

    expect(find.text('Top ngày'), findsWidgets);
    expect(find.text('Món được mua nhiều nhất hôm nay'), findsOneWidget);
    expect(discovery.rankingRequests.last, (areaId: 'a1', limit: 5));
    expect(find.text('Bạch tuộc nướng'), findsOneWidget);
    expect(find.text('7 lượt mua'), findsOneWidget);
    expect(find.byKey(const Key('day-ranking-d3')), findsNothing);
    // 7 bought comes first (place 1), then 3.
    expect(find.descendant(of: find.byKey(const Key('day-ranking-d2')), matching: find.text('1')), findsOneWidget);
    expect(find.descendant(of: find.byKey(const Key('day-ranking-d1')), matching: find.text('2')), findsOneWidget);
    expect(find.byKey(const Key('day-ranking-see-all')), findsOneWidget);
  });

  testWidgets('BXH tab with no sale today says "Chưa có dữ liệu" and hides "Xem tất cả"', (WidgetTester tester) async {
    await pumpFood(tester, withDay());
    await tester.tap(find.byKey(const Key('tab-ranking')));
    await tester.pumpAndSettle();

    expect(find.text('Chưa có dữ liệu'), findsOneWidget);
    expect(find.byKey(const Key('day-ranking-see-all')), findsNothing);
  });

  testWidgets('"Xem tất cả" opens the longer list (up to 30) inside the tab', (WidgetTester tester) async {
    final FakeDiscoveryApi discovery = await pumpFood(tester, withDay(sold: <String, int>{'d1': 3, 'd2': 7}));
    await tester.tap(find.byKey(const Key('tab-ranking')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('day-ranking-see-all')));
    await tester.pumpAndSettle();

    expect(discovery.rankingRequests.last, (areaId: 'a1', limit: 30));
    expect(find.text('Top ngày'), findsWidgets);
    expect(find.byKey(const Key('day-ranking-d1')), findsOneWidget);
  });
}
