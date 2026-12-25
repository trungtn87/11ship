import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_shared/testing.dart';

Future<void> mount(WidgetTester tester, Widget screen) async {
  tester.view.physicalSize = const Size(1080, 9000);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MaterialApp(theme: buildN11Theme(), home: screen));
  for (int i = 0; i < 8; i++) {
    await tester.pump(const Duration(milliseconds: 30));
  }
}

Future<void> unmount(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox());
  await tester.pump(const Duration(milliseconds: 10));
}

OrderRuntime runtimeOf(SampleOrderStore store) => OrderRuntime(customer: SampleCustomerOrders(store), shop: SampleShopOrders(store), cart: CartController(source: SampleCustomerOrders(store)));

void main() {
  tearDown(() => orderZaloLauncher = const MethodChannelContactLauncher());

  group('order model', () {
    testWidgets('only the exact value ZALO counts as a Zalo order; missing or unknown source stays an app order', (WidgetTester tester) async {
      final SampleOrderStore store = SampleOrderStore();
      final String id = store.seed();
      final SampleCustomerOrders customer = SampleCustomerOrders(store);
      for (final (String?, bool) c in <(String?, bool)>[('ZALO', true), ('APP', false), (null, false), ('SOMETHING_NEW', false), ('zalo', false)]) {
        store.markSource(id, c.$1);
        expect((await customer.get(id)).fromZalo, c.$2, reason: 'source ${c.$1}');
      }
    });
  });

  group('shop order detail', () {
    testWidgets('an app order shows no Zalo label, keeps chat and edit, and has no Zalo button', (WidgetTester tester) async {
      final SampleOrderStore store = SampleOrderStore();
      final String id = store.seed();
      await mount(tester, ShopOrderDetailScreen(runtime: runtimeOf(store), orderId: id));
      expect(find.byKey(const Key('zalo-order-badge')), findsNothing);
      expect(find.byKey(const Key('zalo-message-khách')), findsNothing);
      expect(find.byKey(const Key('order-edit')), findsOneWidget);
      await unmount(tester);
    });

    testWidgets('an old server that sends no source behaves exactly like an app order', (WidgetTester tester) async {
      final SampleOrderStore store = SampleOrderStore();
      final String id = store.seed();
      store.markSource(id, null);
      await mount(tester, ShopOrderDetailScreen(runtime: runtimeOf(store), orderId: id));
      expect(find.byKey(const Key('zalo-order-badge')), findsNothing);
      expect(find.byKey(const Key('order-edit')), findsOneWidget);
      await unmount(tester);
    });

    testWidgets('a Zalo order shows the label, hides Sửa đơn even if the server still allows it, and offers Gọi khách and Nhắn Zalo', (WidgetTester tester) async {
      final FakeContactLauncher launcher = FakeContactLauncher();
      orderZaloLauncher = launcher;
      final SampleOrderStore store = SampleOrderStore();
      final String id = store.seed();
      store.markSource(id, 'ZALO');
      await mount(tester, ShopOrderDetailScreen(runtime: runtimeOf(store), orderId: id));
      expect(find.byKey(const Key('zalo-order-badge')), findsOneWidget);
      expect(find.text('Đơn Zalo'), findsOneWidget);
      expect(find.byKey(const Key('order-edit')), findsNothing);
      expect(find.byKey(const Key('order-reject')), findsOneWidget);
      expect(find.text('Trao đổi đơn hàng'), findsNothing);
      expect(find.byKey(const Key('quick-call-khách')), findsOneWidget);
      await tester.ensureVisible(find.byKey(const Key('zalo-message-khách')));
      await tester.tap(find.byKey(const Key('zalo-message-khách')));
      await tester.pump(const Duration(milliseconds: 30));
      expect(launcher.opened, hasLength(1));
      expect(launcher.opened.single, matches(RegExp(r'^https://zalo\.me/84\d{9}$')));
      await unmount(tester);
    });

    testWidgets('when Zalo cannot be opened the number is copied and a message says so', (WidgetTester tester) async {
      orderZaloLauncher = FakeContactLauncher()..result = false;
      final List<String> copied = <String>[];
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, (MethodCall call) async {
        if (call.method == 'Clipboard.setData') {
          copied.add(((call.arguments as Map<Object?, Object?>)['text'] ?? '').toString());
        }
        return null;
      });
      addTearDown(() => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, null));
      final SampleOrderStore store = SampleOrderStore();
      final String id = store.seed();
      store.markSource(id, 'ZALO');
      await mount(tester, ShopOrderDetailScreen(runtime: runtimeOf(store), orderId: id));
      await tester.ensureVisible(find.byKey(const Key('zalo-message-khách')));
      await tester.tap(find.byKey(const Key('zalo-message-khách')));
      await tester.pump(const Duration(milliseconds: 100));
      expect(find.textContaining('Không mở được Zalo'), findsOneWidget);
      expect(copied.single, startsWith('+84'));
      await unmount(tester);
    });
  });
}
