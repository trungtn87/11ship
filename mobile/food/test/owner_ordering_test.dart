import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:food/food_tabs.dart';
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_shared/testing.dart';

const AppConfig config = AppConfig(apiBaseUrl: 'https://api.example.test', deviceEnvironment: 'fixture-env');

const String ownShop = 'shop-mine';
const String otherShop = 'shop-other';

Future<(FakeApiTransport, SessionController)> _signIn(WidgetTester tester, {required String active, bool owner = true}) async {
  final FakeApiTransport api = FakeApiTransport();
  installAccountRoutes(api);
  api.routes['GET /v1/client-auth/me'] = (_, __, ___, ____) async => json(200, <String, Object?>{
        'data': <String, Object?>{...identityJson(active: active), 'available_roles': <String>['CUSTOMER', if (owner) 'SHOP_OWNER']},
      });
  api.routes['GET /v1/onboarding/shop/profile'] = (_, __, ___, ____) async => json(200, <String, Object?>{'data': <String, Object?>{'shop_id': ownShop}});
  final SessionController session = createSessionController(ClientApp.food, config, transport: api, bridge: FakeDeviceBridge());
  await tester.runAsync(() async {
    await session.start();
    await session.login(phone: '0901234567', password: 'Correct-Horse-9');
    await session.refreshIdentity();
  });
  addTearDown(session.dispose);
  return (api, session);
}

class _SlowSave extends SampleCustomerOrders {
  _SlowSave(super.store);

  final Completer<void> gate = Completer<void>();

  @override
  Future<CartView?> saveCart({required String shopId, required List<DraftLine> lines, String? note}) async {
    await gate.future;
    return null;
  }
}

OrderRuntime _sampleRuntime(SampleOrderStore store) => OrderRuntime(
      customer: SampleCustomerOrders(store),
      shop: SampleShopOrders(store),
      cart: CartController(source: SampleCustomerOrders(store), isOwnShop: (String shopId) async => shopId == ownShop),
    );

Future<void> _pumpBody(WidgetTester tester, Widget child) async {
  await tester.pumpWidget(MaterialApp(theme: buildN11Theme(), home: Scaffold(body: child)));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('an owner in shop mode may order, and only their own shop is theirs', (WidgetTester tester) async {
    final (FakeApiTransport api, SessionController session) = await _signIn(tester, active: 'SHOP_OWNER');
    final AppFlows flows = createFlows(ClientApp.food, session, config, transport: api, location: FakeLocationProvider());
    expect(flows.orders!.canOrder(), isTrue);
    await tester.runAsync(() async {
      expect(await flows.orders!.cart.ownsShop(ownShop), isTrue);
      expect(await flows.orders!.cart.ownsShop(otherShop), isFalse);
    });
    expect(session.identity?.activeRole, 'SHOP_OWNER');
    expect(api.to('POST', '/v1/client-auth/context'), isEmpty);
  });

  testWidgets('an account without a shop never asks for a shop profile', (WidgetTester tester) async {
    final (FakeApiTransport api, SessionController session) = await _signIn(tester, active: 'CUSTOMER', owner: false);
    final AppFlows flows = createFlows(ClientApp.food, session, config, transport: api, location: FakeLocationProvider());
    await tester.runAsync(() async {
      expect(await flows.orders!.cart.ownsShop(ownShop), isFalse);
    });
    expect(api.to('GET', '/v1/onboarding/shop/profile'), isEmpty);
  });

  testWidgets('adding a dish of the own shop is refused with a clear message', (WidgetTester tester) async {
    final OrderRuntime runtime = _sampleRuntime(SampleOrderStore());
    addTearDown(runtime.cart.dispose);
    await _pumpBody(tester, DishStepper(cart: runtime.cart, shopId: ownShop, shopName: 'Quán tôi', itemId: 'i1', name: 'Cơm', priceVnd: 30000));
    await tester.tap(find.byKey(const Key('dish-add-i1')));
    await tester.pumpAndSettle();
    expect(find.text(kOwnShopText), findsOneWidget);
    expect(runtime.cart.isEmpty, isTrue);
  });

  testWidgets('the dish sheet of the own shop does not add to the cart', (WidgetTester tester) async {
    final OrderRuntime runtime = _sampleRuntime(SampleOrderStore());
    addTearDown(runtime.cart.dispose);
    await _pumpBody(
      tester,
      Builder(
        builder: (BuildContext context) => TextButton(
          onPressed: () => showDishSheet(context, cart: runtime.cart, shopId: ownShop, shopName: 'Quán tôi', itemId: 'i1', name: 'Cơm', priceVnd: 30000),
          child: const Text('mở món'),
        ),
      ),
    );
    await tester.tap(find.text('mở món'));
    await tester.pumpAndSettle();
    expect(find.text(kOwnShopText), findsOneWidget);
    expect(find.byKey(const Key('sheet-add')), findsNothing);
    expect(runtime.cart.isEmpty, isTrue);
  });

  testWidgets('a second tap on Thêm vào giỏ while the first is still saving adds once and closes the sheet once', (WidgetTester tester) async {
    final _SlowSave source = _SlowSave(SampleOrderStore());
    final CartController cart = CartController(source: source);
    addTearDown(cart.dispose);
    await _pumpBody(
      tester,
      Builder(
        builder: (BuildContext context) => TextButton(
          onPressed: () => showDishSheet(context, cart: cart, shopId: otherShop, shopName: 'Quán khác', itemId: 'i1', name: 'Cơm', priceVnd: 30000),
          child: const Text('mở món'),
        ),
      ),
    );
    await tester.tap(find.text('mở món'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('sheet-add')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('sheet-add')), warnIfMissed: false);
    await tester.pump();
    source.gate.complete();
    await tester.pumpAndSettle();
    expect(cart.count, 1);
    expect(find.byKey(const Key('sheet-add')), findsNothing);
    expect(find.text('mở món'), findsOneWidget, reason: 'only the sheet was closed, not the page under it');
  });

  testWidgets('another shop works as usual for the same owner', (WidgetTester tester) async {
    final OrderRuntime runtime = _sampleRuntime(SampleOrderStore());
    addTearDown(runtime.cart.dispose);
    await _pumpBody(tester, DishStepper(cart: runtime.cart, shopId: otherShop, shopName: 'Quán khác', itemId: kSampleDishes.first.id, name: 'Cơm', priceVnd: 30000));
    await tester.tap(find.byKey(Key('dish-add-${kSampleDishes.first.id}')));
    await tester.pumpAndSettle();
    expect(find.text(kOwnShopText), findsNothing);
    expect(runtime.cart.quantityOf(kSampleDishes.first.id), 1);
  });

  for (final (String shop, bool blocked) in <(String, bool)>[(ownShop, true), (otherShop, false)]) {
    testWidgets('cart of $shop ${blocked ? 'cannot' : 'can'} continue to checkout', (WidgetTester tester) async {
      final OrderRuntime runtime = _sampleRuntime(SampleOrderStore());
      addTearDown(runtime.cart.dispose);
      await tester.runAsync(() => runtime.cart.add(shopId: shop, shopName: 'Quán', itemId: kSampleDishes.first.id, name: 'Cơm', priceVnd: 30000));
      await tester.pumpWidget(MaterialApp(theme: buildN11Theme(), home: CartScreen(runtime: runtime)));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('cart-own-shop')), blocked ? findsOneWidget : findsNothing);
      final N11Button next = tester.widget<N11Button>(find.byKey(const Key('cart-continue')));
      expect(next.onPressed, blocked ? isNull : isNotNull);
      await tester.pumpWidget(const SizedBox());
    });
  }

  testWidgets('shop mode offers shop orders and personal orders without switching role', (WidgetTester tester) async {
    final (FakeApiTransport api, SessionController session) = await _signIn(tester, active: 'SHOP_OWNER');
    final OrderRuntime runtime = _sampleRuntime(SampleOrderStore());
    addTearDown(runtime.cart.dispose);
    final AppFlows flows = createFlows(ClientApp.food, session, config, transport: api, location: FakeLocationProvider(), orderRuntime: runtime);
    final TabSpec tab = buildFoodTabs(session, flows: flows).singleWhere((TabSpec t) => t.id == 'orders');
    await _pumpBody(tester, Builder(builder: (BuildContext context) => SingleChildScrollView(child: tab.body(context, ShellActions(goTab: (_) {}, openDiagnostics: () {})))));
    expect(find.byType(ShopOrdersTab), findsOneWidget);
    expect(find.byType(CustomerOrdersTab), findsNothing);
    await tester.tap(find.byKey(const Key('owner-orders-mine')));
    await tester.pumpAndSettle();
    expect(find.byType(CustomerOrdersTab), findsOneWidget);
    expect(find.byType(ShopOrdersTab), findsNothing);
    expect(session.identity?.activeRole, 'SHOP_OWNER');
    expect(api.to('POST', '/v1/client-auth/context'), isEmpty);
    await tester.pumpWidget(const SizedBox());
  });
}
