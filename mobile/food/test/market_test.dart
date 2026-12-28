import 'dart:convert' show jsonDecode;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:food/food_tabs.dart';
import 'package:food/market/market_api.dart';
import 'package:food/market/market_views.dart';
import 'package:food/ranking_gate.dart';
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_shared/testing.dart';

const _config = AppConfig(
    apiBaseUrl: 'https://api.example.test', deviceEnvironment: 'fixture-env');

class _MarketTransport extends FakeApiTransport {
  bool enabled = false;
  bool history = false;
  int feeds = 0;
  bool broken = false;
  bool historyBroken = false;
  int seenHistory = 0;
  bool owner = false;
  late RankingGate ranking;
  @override
  Future<ApiResponse> send(String method, String pathAndQuery,
      {Map<String, String> headers = const {},
      List<int>? body,
      Duration? timeout}) async {
    final uri = Uri.parse(pathAndQuery);
    if (uri.path == '/v1/market/config') {
      if (broken) return json(503, {});
      return json(200, {
        'data': {'enabled': enabled}
      });
    }
    if (uri.path == '/v1/market/history') {
      seenHistory++;
      if (historyBroken) return json(503, {});
      return json(200, {
        'data': {'exists': history}
      });
    }
    if (['/v1/market/listings', '/v1/market/browse'].contains(uri.path) &&
        method == 'GET') {
      feeds++;
      return json(200, {
        'data': {
          'items': [
            {
              'id': 'listing',
              'title': 'Dâu vườn',
              'category': 'produce',
              'unit': 'hộp',
              'price': 45000,
              'area': 'Cao Bằng',
              'seller_name': 'Mai',
              'description': '500 g mỗi hộp',
              'expires_at': '2026-01-01T12:00:00Z',
              'server_time': '2026-01-01T08:00:00Z',
              'version': 1
            }
          ],
          'more': false
        }
      });
    }
    return super.send(method, pathAndQuery,
        headers: headers, body: body, timeout: timeout);
  }
}

Future<MarketGate> _pump(WidgetTester tester, _MarketTransport server,
    {bool login = false}) async {
  tester.view.physicalSize = const Size(375 * 3, 812 * 3);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  installAccountRoutes(server);
  installResetRoutes(server);
  if (server.owner) {
    server.routes['GET /v1/client-auth/me'] = (_, a, b, c) async => json(200, {
          'data': {
            ...identityJson(active: 'SHOP_OWNER'),
            'available_roles': ['CUSTOMER', 'SHOP_OWNER']
          }
        });
  }
  final session = createSessionController(ClientApp.food, _config,
      transport: server, bridge: FakeDeviceBridge());
  final flows = createFlows(ClientApp.food, session, _config,
      transport: server,
      location: FakeLocationProvider(),
      menuApi: FakeMenuApi(),
      discoveryApi: FakeDiscoveryApi(shops: [FakeShopEntry('s1', 'Quán cũ')]),
      publicApi: FakePublicShopApi(null));
  await tester.runAsync(() async {
    await session.start();
    if (login) {
      await session.login(phone: '0901234567', password: 'Correct-Horse-9');
      await session.refreshIdentity();
    }
  });
  final ranking = RankingGate(flows.m02!.discovery)..start();
  final gate = MarketGate(MarketApi(flows))..start();
  addTearDown(ranking.dispose);
  server.ranking = ranking;
  await tester.pumpWidget(foodApp(
      session: session,
      flows: flows,
      market: gate,
      ranking: ranking,
      app: (tabs) => N11App(
          brand: foodBrand,
          tabs: tabs,
          config: _config,
          transport: (uri, t) async => RawHealthResponse(
              status: 200,
              body: uri.path == kLivePath
                  ? '{"data":{"status":"ok"}}'
                  : '{"data":{"status":"ready"}}'),
          pollInterval: Duration.zero,
          keepBottomNavOnChildRoutes: true)));
  await tester.pumpAndSettle();
  return gate;
}

Future<void> _tap(WidgetTester tester, Finder finder) async {
  await tester.ensureVisible(finder.first);
  await tester.pumpAndSettle();
  await tester.tap(finder.first);
  await tester.pumpAndSettle();
}

void main() {
  testWidgets(
      'retain standalone shipment draft at off on off, missing config and history errors',
      (tester) async {
    final server = _MarketTransport();
    final gate = await _pump(tester, server, login: true);
    try {
      await _tap(tester, find.text('Gọi ship'));
      final field = find.byKey(const Key('m07-c-goods'));
      expect(field, findsOneWidget);
      await tester.enterText(field, 'Hộp nhỏ');
      await tester.pumpAndSettle();
      for (final mode in ['on', 'off', 'on', 'bad', 'on', 'nohistory', 'off']) {
        server.enabled = mode == 'on';
        server.broken = mode == 'bad';
        server.historyBroken = mode == 'nohistory';
        await gate.refresh();
        await tester.pumpAndSettle();
        expect(find.text('Hộp nhỏ'), findsOneWidget);
        expect(gate.api.signed, isTrue);
        expect(gate.enabled, server.enabled);
      }
      expect(server.to('POST', '/v1/customers/me/deliveries'), isEmpty);
    } finally {
      await tester.pumpWidget(const SizedBox());
      gate.dispose();
    }
  });
  testWidgets(
      'order tab visibility during an unavailable configuration with historical orders',
      (tester) async {
    final server = _MarketTransport()
      ..enabled = true
      ..history = true;
    final gate = await _pump(tester, server, login: true);
    try {
      await _tap(tester, find.text('Đơn hàng'));
      final market = find.byKey(const Key('customer-orders-part-market'));
      expect(market, findsOneWidget);
      await _tap(
          tester, find.byKey(const Key('customer-orders-part-deliveries')));
      final hub = tester.state(find.byType(CustomerDeliveryHub));
      server.broken = true;
      await gate.refresh();
      await tester.pumpAndSettle();
      expect(tester.state(find.byType(CustomerDeliveryHub)), same(hub));
      expect(gate.enabled, isFalse);
      expect(gate.history, isTrue);
      expect(server.seenHistory, 1);
      expect(market, findsOneWidget);
      server.enabled = false;
      server.broken = false;
      await gate.refresh();
      await tester.pumpAndSettle();
      expect(tester.state(find.byType(CustomerDeliveryHub)), same(hub));
      expect(market, findsOneWidget);
    } finally {
      await tester.pumpWidget(const SizedBox());
      gate.dispose();
    }
  });

  testWidgets(
      'disable history server while already viewing past market orders then recover',
      (tester) async {
    final server = _MarketTransport()
      ..enabled = true
      ..history = true;
    server.routes['GET /v1/market/orders?side=buy&page=0'] =
        (_, a, b, c) async => json(200, {
              'data': {'items': [], 'more': false}
            });
    final gate = await _pump(tester, server, login: true);
    try {
      await _tap(tester, find.text('Đơn hàng'));
      final key = find.byKey(const Key('customer-orders-part-market'));
      await _tap(tester, key);
      expect(find.byType(MarketOrders), findsOneWidget);
      server.enabled = false;
      server.historyBroken = true;
      await gate.refresh();
      await tester.pumpAndSettle();
      expect(gate.enabled, isFalse);
      expect(gate.history, isFalse);
      expect(find.byType(MarketOrders), findsOneWidget);
      expect(key, findsOneWidget);
      server.historyBroken = false;
      await gate.refresh();
      await tester.pumpAndSettle();
      expect(key, findsOneWidget);
      expect(gate.history, isTrue);
      expect(find.byType(MarketOrders), findsOneWidget);
      await tester.runAsync(() async {
        await gate.api.session.logout();
      });
      await tester.pumpAndSettle();
      expect(gate.showOrders, isFalse);
      expect(gate.history, isFalse);
    } finally {
      await tester.pumpWidget(const SizedBox());
      gate.dispose();
    }
  });
  testWidgets(
      'signed-in shop owner toggling BXH independently with personal and shop tabs',
      (tester) async {
    final server = _MarketTransport()..owner = true;
    final gate = await _pump(tester, server, login: true);
    try {
      expect(gate.api.session.identity?.activeRole, 'SHOP_OWNER');
      await _tap(tester, find.text('Đơn hàng'));
      expect(find.byKey(const Key('owner-orders-shop')), findsOneWidget);
      await _tap(tester, find.byKey(const Key('owner-orders-mine')));
      for (final m in [true, false, true, false]) {
        server.enabled = m;
        final fake = server.ranking.discovery.api as FakeDiscoveryApi;
        fake.rankingEnabled = !m;
        await Future.wait([gate.refresh(), server.ranking.refresh()]);
        await tester.pumpAndSettle();
        expect(find.byKey(const Key('customer-orders-part-market')),
            m ? findsOneWidget : findsNothing);
        expect(find.byKey(const Key('tab-ranking')),
            m ? findsNothing : findsOneWidget);
        expect(find.text('Gọi ship'), findsOneWidget);
        expect(find.text('Đơn món'), findsOneWidget);
        expect(gate.api.session.identity?.activeRole, 'SHOP_OWNER');
      }
      await _tap(tester, find.byKey(const Key('owner-orders-shop')));
      expect(find.byType(ShopOrdersTab), findsOneWidget);
    } finally {
      await tester.pumpWidget(const SizedBox());
      gate.dispose();
    }
  });

  testWidgets(
      'default closed, switching modes keeps food discovery, market filter and standalone delivery',
      (tester) async {
    final server = _MarketTransport();
    final gate = await _pump(tester, server);
    final food = tester.state(find.byType(DiscoveryHome));
    expect(find.text('Chợ'), findsNothing);
    expect(server.feeds, 0);
    server.enabled = true;
    await gate.refresh();
    await tester.pumpAndSettle();
    await _tap(tester, find.text('Chợ'));
    expect(find.text('Dâu vườn'), findsOneWidget);
    expect(find.text('Gọi ship'), findsOneWidget);
    await tester.enterText(find.byType(TextField).first, 'Dâu');
    await tester.pump(const Duration(milliseconds: 400));
    await _tap(tester, find.text('Đồ ăn'));
    expect(tester.state(find.byType(DiscoveryHome)), same(food));
    await _tap(tester, find.text('Chợ'));
    expect(find.text('Dâu'), findsOneWidget);
    server.enabled = false;
    await gate.refresh();
    await tester.pumpAndSettle();
    expect(find.text('Chợ'), findsNothing);
    expect(tester.state(find.byType(DiscoveryHome)), same(food));
    await _tap(tester, find.text('Gọi ship'));
    expect(find.byType(MarketOrders), findsNothing);
    await tester.pumpWidget(const SizedBox());
    gate.dispose();
  });
  testWidgets(
      'buyer confirms total once, can change quantity, old orders stay reachable when closed',
      (tester) async {
    final server = _MarketTransport()..enabled = true;
    server.routes['GET /v1/customers/me/addresses'] =
        (_, a, b, c) async => json(200, {
              'data': {
                'addresses': [
                  {
                    'id': 'a1',
                    'label': 'HOME',
                    'address_description': '25 Kim Đồng',
                    'contact_phone': '+84901234567',
                    'recipient_name': 'An',
                    'latitude': 21.0,
                    'longitude': 105.8,
                    'is_default': true,
                    'version': 2
                  }
                ]
              }
            });
    server.routes['POST /v1/market/quotes'] = (_, a, b, c) async => json(200, {
          'data': {
            'fee': 10000,
            'subtotal': 90000,
            'version': 1,
            'address_version': 2
          }
        });
    server.routes['POST /v1/market/orders'] = (_, a, b, c) async => json(200, {
          'data': {'id': 'one'}
        });
    server.routes['GET /v1/market/orders?side=buy&page=0'] =
        (_, a, b, c) async => json(200, {
              'data': {'items': [], 'more': false}
            });
    final gate = await _pump(tester, server, login: true);
    await _tap(tester, find.text('Chợ'));
    await _tap(tester, find.text('Dâu vườn'));
    await _tap(tester, find.byTooltip('Tăng'));
    expect(
        tester
            .widget<IconButton>(
                find.widgetWithIcon(IconButton, Icons.add_circle_outline))
            .onPressed,
        isNotNull);
    await _tap(tester, find.text('Mua ngay'));
    final place = find.text('Đặt hàng · tối đa 100.000đ');
    expect(place, findsOneWidget);
    expect(
        tester
            .widget<FilledButton>(
                find.widgetWithText(FilledButton, 'Đặt hàng · tối đa 100.000đ'))
            .onPressed,
        isNull);
    await tester.scrollUntilVisible(find.byType(Checkbox), 160,
        scrollable: find.byType(Scrollable).first);
    expect(find.text('Nếu người bán trả phí'), findsOneWidget);
    await _tap(tester, find.byType(Checkbox));
    await _tap(tester, place);
    final request = server.to('POST', '/v1/market/orders').single;
    expect(jsonDecode(request.body), containsPair('authorize_shipping', true));
    expect(jsonDecode(request.body), containsPair('quantity', 2));
    expect(find.text('Tôi mua'), findsOneWidget);
    await tester.pageBack();
    await tester.pumpAndSettle();
    server.enabled = false;
    server.history = true;
    await gate.refresh();
    await tester.pumpAndSettle();
    await _tap(tester, find.text('Đơn hàng'));
    await _tap(tester, find.byKey(const Key('customer-orders-part-market')));
    expect(find.text('Tôi bán'), findsOneWidget);
    expect(find.text('Giao hàng'), findsOneWidget);
    expect(find.text('Đơn món'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
    gate.dispose();
  });

  testWidgets(
      'seller confirms an order then dispatches the linked trip only from that order',
      (tester) async {
    final server = _MarketTransport()..enabled = true;
    const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    final actions = <String>[];
    server.routes['GET /v1/market/orders?side=sell&page=0&id=$id'] =
        (_, a, b, c) async => json(200, {
              'data': {
                'items': [
                  {
                    'id': id,
                    'stage': [
                      'pending',
                      'confirmed',
                      'waiting_driver'
                    ][actions.length],
                    'version': actions.length + 1,
                    'title': 'Dâu vườn',
                    'unit': 'hộp',
                    'quantity': 2,
                    'address': 'Điểm lấy của tôi',
                    'note': '',
                    'subtotal': 90000,
                    'fee': 10000,
                    'created_at': '2026-01-01T08:00:00Z',
                    'deadline': '2026-01-01T08:10:00Z'
                  }
                ],
                'more': false
              }
            });
    server.routes['POST /v1/market/orders/$id'] = (_, a, b, c) async {
      final body = jsonDecode(c);
      expect(body['version'], actions.length + 1);
      expect(body.containsKey('fee'), isFalse);
      if (body['action'] == 'dispatch') expect(body['fee_payer'], 'SHOP');
      actions.add(body['action']);
      return json(200, {
        'data': {'id': id}
      });
    };
    final gate = await _pump(tester, server, login: true);
    await tester.pumpWidget(MaterialApp(
        home: MarketOrdersPage(api: gate.api, sell: true, orderId: id)));
    await tester.pumpAndSettle();
    expect(find.text('Gọi shipper'), findsNothing);
    for (final label in ['Xác nhận đơn', 'Gọi shipper']) {
      if (label == 'Gọi shipper') await _tap(tester, find.text('Người bán'));
      await _tap(tester, find.text(label));
      await _tap(
          tester,
          find.descendant(
              of: find.byType(AlertDialog),
              matching: find.widgetWithText(FilledButton, label)));
    }
    expect(actions, ['accept', 'dispatch']);
    expect(find.text('Gọi shipper'), findsNothing);
    expect(find.text('Đang tìm shipper'), findsOneWidget);
    expect(server.to('POST', '/v1/customers/me/deliveries'), isEmpty);
    await tester.pumpWidget(const SizedBox());
    gate.dispose();
  });
}
