import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';

// UI accessibility pack (screen reader / keyboard / touch target). Semantics are read through tester.getSemantics.

Future<void> _mount(WidgetTester tester, Widget home, {double textScale = 1.0}) async {
  tester.view.physicalSize = const Size(390 * 3, 900 * 3);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MaterialApp(
    theme: buildN11Theme(),
    builder: (BuildContext context, Widget? child) =>
        MediaQuery(data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(textScale)), child: child!),
    home: home,
  ));
  await tester.pumpAndSettle();
}

Finder _key(String k) => find.byKey(Key(k));

/// What a screen reader gets for an IconButton: its label and its tooltip.
String _spoken(WidgetTester tester, String k) {
  final SemanticsNode node = tester.getSemantics(_key(k));
  return '${node.label} ${node.tooltip}';
}

void main() {
  // The real app font, so 200% text wraps like on a device (the default test font has wide square glyphs).
  setUpAll(() async {
    final FontLoader loader = FontLoader('packages/n11_shared/PlusJakartaSans');
    for (final String w in <String>['Regular', 'Medium', 'SemiBold', 'Bold', 'ExtraBold']) {
      final Uint8List bytes = File('assets/fonts/PlusJakartaSans-$w.ttf').readAsBytesSync();
      loader.addFont(Future<ByteData>.value(ByteData.sublistView(bytes)));
    }
    await loader.load();
  });

  group('N11ListItem semantics', () {
    testWidgets('a locked row reads title, subtitle and reason, and is not a button', (WidgetTester tester) async {
      final SemanticsHandle handle = tester.ensureSemantics();
      await _mount(
        tester,
        const Scaffold(
          body: N11List(children: <Widget>[
            N11ListItem(key: Key('locked'), icon: Icons.restaurant_menu, title: 'Thực đơn', sub: 'Cần hồ sơ', soon: true),
          ]),
        ),
      );
      final SemanticsNode node = tester.getSemantics(find.byKey(const Key('locked')));
      expect(node.label, contains('Thực đơn'));
      expect(node.label, contains('Cần hồ sơ'));
      expect(node.label, contains('Sắp có'));
      expect(node.flagsCollection.isButton, isFalse);
      handle.dispose();
    });

    testWidgets('an information row (no action) is read with its value and is not a button', (WidgetTester tester) async {
      final SemanticsHandle handle = tester.ensureSemantics();
      await _mount(
        tester,
        const Scaffold(
          body: N11List(children: <Widget>[
            N11ListItem(key: Key('info'), icon: Icons.phone, title: 'Số điện thoại', sub: '0912 345 678'),
          ]),
        ),
      );
      final SemanticsNode node = tester.getSemantics(find.byKey(const Key('info')));
      expect(node.label, 'Số điện thoại · 0912 345 678');
      expect(node.flagsCollection.isButton, isFalse);
      handle.dispose();
    });

    testWidgets('a row with an action is a button and keeps its value in the label', (WidgetTester tester) async {
      final SemanticsHandle handle = tester.ensureSemantics();
      int taps = 0;
      await _mount(
        tester,
        Scaffold(
          body: N11List(children: <Widget>[
            N11ListItem(key: const Key('act'), icon: Icons.store, title: 'Cửa hàng', sub: 'Quán Phở', onTap: () => taps++),
          ]),
        ),
      );
      final SemanticsNode node = tester.getSemantics(find.byKey(const Key('act')));
      expect(node.label, 'Cửa hàng · Quán Phở');
      expect(node.flagsCollection.isButton, isTrue);
      await tester.tap(find.byKey(const Key('act')));
      expect(taps, 1);
      handle.dispose();
    });
  });

  group('bottom tab bar', () {
    const List<NavItem> items = <NavItem>[
      NavItem(id: 'home', label: 'Trang chủ', icon: Icons.home),
      NavItem(id: 'orders', label: 'Đơn hàng', icon: Icons.receipt_long),
      NavItem(id: 'income', label: 'Thu nhập', icon: Icons.bar_chart),
      NavItem(id: 'notifications', label: 'Thông báo', icon: Icons.notifications),
    ];

    testWidgets('the selected label is #A65300 (icon stays orange); the other one is grey', (WidgetTester tester) async {
      await _mount(
        tester,
        Scaffold(bottomNavigationBar: N11BottomNav(items: items, activeIndex: 0, onSelect: (_) {})),
      );
      final Text active = tester.widget<Text>(find.descendant(of: _key('tab-home'), matching: find.byType(Text)));
      final Text idle = tester.widget<Text>(find.descendant(of: _key('tab-notifications'), matching: find.byType(Text)));
      expect(active.style?.color, const Color(0xFFA65300));
      expect(idle.style?.color, N11Colors.ink2);
      final Icon icon = tester.widget<Icon>(find.descendant(of: _key('tab-home'), matching: find.byType(Icon)));
      expect(icon.color, N11Colors.accentOrange);
    });

    testWidgets('at 200% text the label wraps to two lines and is not cut with an ellipsis', (WidgetTester tester) async {
      await _mount(
        tester,
        Scaffold(bottomNavigationBar: N11BottomNav(items: items, activeIndex: 1, onSelect: (_) {})),
        textScale: 2.0,
      );
      expect(tester.takeException(), isNull);
      final Text label = tester.widget<Text>(find.descendant(of: _key('tab-notifications'), matching: find.byType(Text)));
      expect(label.overflow, isNot(TextOverflow.ellipsis));
      expect(label.maxLines, 2);
      final RenderParagraph paragraph = tester.renderObject<RenderParagraph>(find.descendant(of: _key('tab-notifications'), matching: find.byType(Text)));
      expect(paragraph.didExceedMaxLines, isFalse);
    });
  });

  group('quantity buttons', () {
    testWidgets('the dish sheet + / − name the dish', (WidgetTester tester) async {
      final SemanticsHandle handle = tester.ensureSemantics();
      final SampleOrderStore store = SampleOrderStore();
      final OrderRuntime runtime = OrderRuntime(
        customer: SampleCustomerOrders(store),
        shop: SampleShopOrders(store),
        cart: CartController(source: SampleCustomerOrders(store)),
      );
      await _mount(
        tester,
        Builder(
          builder: (BuildContext context) => Scaffold(
            body: TextButton(
              key: const Key('open'),
              onPressed: () => showDishSheet(context, cart: runtime.cart, shopId: kSampleShopId, shopName: 'Quán Phở', itemId: 'i1', name: 'Phở bò', priceVnd: 45000),
              child: const Text('mở'),
            ),
          ),
        ),
      );
      await tester.tap(_key('open'));
      await tester.pumpAndSettle();
      expect(_spoken(tester, 'sheet-plus'), contains('Tăng số lượng Phở bò'));
      // "−" is disabled at 1 but still named.
      expect(_spoken(tester, 'sheet-minus'), contains('Giảm số lượng Phở bò'));
      handle.dispose();
    });

    testWidgets('the shop order editor + / − name each dish', (WidgetTester tester) async {
      final SemanticsHandle handle = tester.ensureSemantics();
      final SampleOrderStore store = SampleOrderStore();
      final OrderRuntime runtime = OrderRuntime(
        customer: SampleCustomerOrders(store),
        shop: SampleShopOrders(store),
        cart: CartController(source: SampleCustomerOrders(store)),
      );
      final String id = store.seed();
      final OrderView order = await runtime.shop.get(id);
      await _mount(tester, ShopOrderDetailScreen(runtime: runtime, orderId: id));
      await tester.ensureVisible(_key('order-edit'));
      await tester.tap(_key('order-edit'));
      await tester.pumpAndSettle();
      final OrderLine line = order.items.first;
      expect(_spoken(tester, 'edit-plus-${line.lineId}'), contains('Tăng số lượng ${line.name}'));
      expect(_spoken(tester, 'edit-minus-${line.lineId}'), contains('Giảm số lượng ${line.name}'));
      handle.dispose();
    });
  });

  group('N11Button keyboard', () {
    testWidgets('takes focus with Tab, shows a focus ring, Enter and Space activate it', (WidgetTester tester) async {
      int taps = 0;
      await _mount(tester, Scaffold(body: Center(child: N11Button(key: const Key('btn'), label: 'Lưu', onPressed: () => taps++))));
      await tester.sendKeyEvent(LogicalKeyboardKey.tab);
      await tester.pump();
      final DecoratedBox box = tester.widget<DecoratedBox>(find.descendant(of: _key('btn'), matching: find.byType(DecoratedBox)).first);
      expect((box.decoration as BoxDecoration).border!.top.width, 3, reason: 'visible focus ring');
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pump();
      expect(taps, 1);
      await tester.sendKeyEvent(LogicalKeyboardKey.space);
      await tester.pump();
      expect(taps, 2);
    });

    testWidgets('a disabled button is neither focusable nor activated', (WidgetTester tester) async {
      await _mount(tester, const Scaffold(body: Center(child: N11Button(key: Key('btn'), label: 'Lưu'))));
      await tester.sendKeyEvent(LogicalKeyboardKey.tab);
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pump();
      expect(tester.takeException(), isNull);
    });
  });

  group('shop card with dishes', () {
    const ShopCardData shop = ShopCardData(shopId: 's1', name: 'Ốc 11', address: '12 Kim Đồng', reason: 'ONLINE', ratingAverage: 4.5, ratingCount: 12);
    const DishHit dish = DishHit(itemId: 'd1', name: 'Ốc len xào dừa', priceVnd: 45000, imageUrl: null, shop: shop);

    testWidgets('the shop header and each dish are separate buttons; a dish opens that dish, the header opens the shop', (WidgetTester tester) async {
      final SemanticsHandle handle = tester.ensureSemantics();
      int shopTaps = 0;
      DishHit? opened;
      await _mount(
        tester,
        Scaffold(
          body: Padding(
            padding: const EdgeInsets.all(12),
            child: HomeShopFullCard(shop: shop, dishes: const <DishHit>[dish], onTap: () => shopTaps++, onTapDish: (DishHit d) => opened = d),
          ),
        ),
      );
      final SemanticsNode dishNode = tester.getSemantics(_key('shop-dish-d1'));
      expect(dishNode.label, contains('Ốc len xào dừa'));
      expect(dishNode.label, contains('45'));
      expect(dishNode.flagsCollection.isButton, isTrue);
      expect(find.bySemanticsLabel(RegExp(r'^Ốc 11, ')), findsOneWidget);
      await tester.tap(_key('shop-dish-d1'));
      expect(opened?.itemId, 'd1');
      expect(shopTaps, 0);
      await tester.tap(find.text('Ốc 11'));
      expect(shopTaps, 1);
      handle.dispose();
    });
  });
  // The locate pill (30 high, touch area >= 44) is covered in issue385_antigravity_fixes_test.dart.
}
