import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:food/food_tabs.dart';
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_shared/testing.dart';

const AppConfig config = AppConfig(apiBaseUrl: 'https://api.example.test', deviceEnvironment: 'fixture-env');

void main() {
  for (final String role in <String>['CUSTOMER', 'SHOP_OWNER']) {
    testWidgets('notification GET -> POST open -> $role detail uses server order id', (WidgetTester tester) async {
      final FakeApiTransport api = FakeApiTransport();
      installAccountRoutes(api);
      api.routes['GET /v1/client-auth/me'] = (String m, String p, Map<String, String> h, String b) async => json(200, <String, Object?>{'data': <String, Object?>{...identityJson(active: role), 'available_roles': <String>['CUSTOMER', if (role == 'SHOP_OWNER') 'SHOP_OWNER']}});
      final SessionController session = createSessionController(ClientApp.food, config, transport: api, bridge: FakeDeviceBridge());
      await tester.runAsync(() async {
        await session.start();
        await session.login(phone: '0901234567', password: 'Correct-Horse-9');
        await session.refreshIdentity();
      });
      expect(session.identity?.activeRole, role);
      final SampleOrderStore store = SampleOrderStore();
      final String orderId = store.seed(status: 'COMPLETED');
      final OrderRuntime orders = OrderRuntime(customer: SampleCustomerOrders(store), shop: SampleShopOrders(store), cart: CartController(source: SampleCustomerOrders(store)));
      final AppFlows flows = AppFlows(session: session, reset: ResetController(transport: api, session: session), orders: orders);
      final DateTime now = DateTime.utc(2026, 10, 21);
      api.routes['GET /v1/notifications?filter=all&limit=30'] = (String m, String p, Map<String, String> h, String b) async => json(200, <String, Object?>{
        'data': <String, Object?>{
          'items': <Object?>[<String, Object?>{'notification_id': 'n1', 'seq': 1, 'kind': 'ORDER_CREATED', 'category': 'ORDERS', 'title': 'Có đơn món mới', 'body': 'Đơn DH-DISPLAY', 'target': <String, Object?>{'type': 'ORDER', 'id': 'stale-target'}, 'created_at': now.toIso8601String(), 'updated_at': now.toIso8601String(), 'read': false, 'expired': false}],
          'next_before': null, 'unread_count': 1, 'latest_seq': 1, 'server_now': now.toIso8601String(),
        },
      });
      api.routes['POST /v1/notifications/n1/open?audience=1'] = (String m, String p, Map<String, String> h, String b) async => json(200, <String, Object?>{
        'data': <String, Object?>{'notification_id': 'n1', 'outcome': 'ENDED', 'target': <String, Object?>{'type': 'ORDER', 'id': orderId}, 'delivery_state': null, 'expired': false, 'server_now': now.toIso8601String()},
      });
      final NotificationController controller = NotificationController(session: session, source: HttpNotificationSource(session: session));
      await tester.runAsync(controller.load);
      await tester.pumpWidget(MaterialApp(theme: buildN11Theme(), home: Scaffold(body: Builder(builder: (BuildContext context) => TextButton(
        onPressed: () => unawaited(openNotification(context, controller, foodNotificationRouter(flows), ShellActions(goTab: (_) {}, openDiagnostics: () {}), item: controller.items.single)),
        child: const Text('Mở thông báo'),
      )))));
      await tester.tap(find.text('Mở thông báo'));
      await tester.pumpAndSettle();
      if (role == 'SHOP_OWNER') {
        expect(tester.widget<ShopOrderDetailScreen>(find.byType(ShopOrderDetailScreen)).orderId, orderId);
        expect(find.byType(CustomerOrderDetailScreen), findsNothing);
      } else {
        expect(tester.widget<CustomerOrderDetailScreen>(find.byType(CustomerOrderDetailScreen)).orderId, orderId);
        expect(find.byType(ShopOrderDetailScreen), findsNothing);
      }
      expect(api.to('POST', '/v1/notifications/n1/open?audience=1').single.body, '{}');
      expect(controller.items.single.read, isTrue);
      expect(controller.unreadCount, 0);
      await tester.pumpWidget(const SizedBox());
      controller.dispose();
      flows.reset.dispose();
      orders.cart.dispose();
      session.dispose();
    });
  }

  for (final String active in <String>['CUSTOMER', 'SHOP_OWNER']) {
    testWidgets('a personal order opens as a customer order while the active role is $active, without switching', (WidgetTester tester) async {
      final _Notice notice = await _openNotice(tester, active: active, audience: 'CUSTOMER');
      expect(tester.widget<CustomerOrderDetailScreen>(find.byType(CustomerOrderDetailScreen)).orderId, notice.orderId);
      expect(find.byType(ShopOrderDetailScreen), findsNothing);
      expect(notice.session.identity?.activeRole, active);
      expect(notice.api.to('POST', '/v1/client-auth/context'), isEmpty);
      await notice.close(tester);
    });
  }

  testWidgets('a shop order opens as a shop order in shop mode, without switching', (WidgetTester tester) async {
    final _Notice notice = await _openNotice(tester, active: 'SHOP_OWNER', audience: 'SHOP');
    expect(tester.widget<ShopOrderDetailScreen>(find.byType(ShopOrderDetailScreen)).orderId, notice.orderId);
    expect(find.byType(CustomerOrderDetailScreen), findsNothing);
    expect(notice.api.to('POST', '/v1/client-auth/context'), isEmpty);
    await notice.close(tester);
  });

  testWidgets('a shop order in customer mode switches only after the owner agrees', (WidgetTester tester) async {
    final _Notice notice = await _openNotice(tester, active: 'CUSTOMER', audience: 'SHOP');
    expect(notice.api.to('POST', '/v1/client-auth/context'), isEmpty);
    expect(find.byType(ShopOrderDetailScreen), findsNothing);
    await tester.tap(find.byKey(const Key('notice-shop-switch')));
    await tester.pumpAndSettle();
    expect(notice.session.identity?.activeRole, 'SHOP_OWNER');
    expect(find.byType(ShopOrderDetailScreen), findsOneWidget);
    await notice.close(tester);
  });

  testWidgets('declining keeps the customer mode and opens nothing', (WidgetTester tester) async {
    final _Notice notice = await _openNotice(tester, active: 'CUSTOMER', audience: 'SHOP');
    await tester.tap(find.byKey(const Key('notice-shop-keep')));
    await tester.pumpAndSettle();
    expect(notice.session.identity?.activeRole, 'CUSTOMER');
    expect(notice.api.to('POST', '/v1/client-auth/context'), isEmpty);
    expect(find.byType(ShopOrderDetailScreen), findsNothing);
    await notice.close(tester);
  });

  testWidgets('a refused notification never changes the role', (WidgetTester tester) async {
    final _Notice notice = await _openNotice(tester, active: 'SHOP_OWNER', audience: null, outcome: 'NO_ACCESS');
    expect(find.text(kNoAccessText), findsOneWidget);
    expect(notice.session.identity?.activeRole, 'SHOP_OWNER');
    expect(notice.api.to('POST', '/v1/client-auth/context'), isEmpty);
    expect(notice.api.to('POST', '/v1/notifications/n-role/open?audience=1'), hasLength(1));
    await notice.close(tester);
  });
}

class _Notice {
  _Notice(this.api, this.session, this.flows, this.orders, this.controller, this.orderId);

  final FakeApiTransport api;
  final SessionController session;
  final AppFlows flows;
  final OrderRuntime orders;
  final NotificationController controller;
  final String orderId;

  Future<void> close(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox());
    controller.dispose();
    flows.reset.dispose();
    orders.cart.dispose();
    session.dispose();
  }
}

Future<_Notice> _openNotice(WidgetTester tester, {required String active, required String? audience, String outcome = 'OK'}) async {
  final FakeApiTransport api = FakeApiTransport();
  installAccountRoutes(api);
  Map<String, Object?> identity(String role) => <String, Object?>{
        ...identityJson(active: role),
        'available_roles': <String>['CUSTOMER', 'SHOP_OWNER'],
      };
  api.routes['GET /v1/client-auth/me'] = (_, __, ___, ____) async => json(200, <String, Object?>{'data': identity(active)});
  api.routes['POST /v1/client-auth/context'] = (_, __, ___, String body) async => json(200, <String, Object?>{'data': identity(body.contains('SHOP_OWNER') ? 'SHOP_OWNER' : 'CUSTOMER')});
  final SessionController session = createSessionController(ClientApp.food, config, transport: api, bridge: FakeDeviceBridge());
  await tester.runAsync(() async {
    await session.start();
    await session.login(phone: '0901234567', password: 'Correct-Horse-9');
    await session.refreshIdentity();
  });
  final SampleOrderStore store = SampleOrderStore();
  final String orderId = store.seed(status: 'COMPLETED');
  final OrderRuntime orders = OrderRuntime(customer: SampleCustomerOrders(store), shop: SampleShopOrders(store), cart: CartController(source: SampleCustomerOrders(store)));
  final AppFlows flows = AppFlows(session: session, reset: ResetController(transport: api, session: session), orders: orders);
  api.routes['POST /v1/notifications/n-role/open?audience=1'] = (_, __, ___, ____) async => json(200, <String, Object?>{
        'data': <String, Object?>{
          'notification_id': 'n-role',
          'outcome': outcome,
          'target': outcome == 'NO_ACCESS' ? null : <String, Object?>{'type': 'ORDER', 'id': orderId},
          'audience': audience,
          'delivery_state': null,
          'expired': false,
          'server_now': DateTime.utc(2026, 10, 27).toIso8601String(),
        },
      });
  final NotificationController controller = NotificationController(session: session, source: HttpNotificationSource(session: session));
  await tester.pumpWidget(MaterialApp(
    theme: buildN11Theme(),
    home: Scaffold(
      body: Builder(
        builder: (BuildContext context) => TextButton(
          onPressed: () => unawaited(openNotification(context, controller, foodNotificationRouter(flows), ShellActions(goTab: (_) {}, openDiagnostics: () {}), id: 'n-role')),
          child: const Text('Mở theo vai trò'),
        ),
      ),
    ),
  ));
  await tester.tap(find.text('Mở theo vai trò'));
  await tester.pumpAndSettle();
  return _Notice(api, session, flows, orders, controller, orderId);
}
