import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_shared/testing.dart';

const String png = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAAEklEQVR4nGN8tEOeAQaYGJAAACppAb0V3EgsAAAAAElFTkSuQmCC';

const Key bannerKey = Key('shop-view-banner');
const Key defaultKey = Key('shop-view-banner-default');
const Key infoKey = Key('shop-view-info');
const Key frameKey = Key('shop-view-logo-frame');
const Key nameKey = Key('shop-view-name');
const Key floatingBackKey = Key('shop-floating-back');
const Key pinnedKey = Key('shop-pinned-bar');
const double statusBar = 24;
const String shortName = 'Ốc 11';
const String longName = 'Quán Ốc Mười Một Chi Nhánh Số Hai Đường Kim Đồng Phường Hợp Giang Thành Phố Cao Bằng';
const String shortAddress = '12 Phố Kim Đồng, Cao Bằng';
const String longAddress = '12 Phố Kim Đồng, Phường Hợp Giang, Thành phố Cao Bằng, Tỉnh Cao Bằng, Việt Nam';

ShopMenuView shop({required bool banner, String name = shortName, String address = shortAddress, int dishes = 12}) => ShopMenuView(
      name: name,
      address: address,
      availabilityReason: 'ONLINE',
      serverNow: null,
      hours: emptyWeek(),
      bannerBytes: banner ? base64Decode(png) : null,
      contact: const ShopContact(phone: '+84912345678', zaloUrl: 'https://zalo.me/0912345678', messengerUrl: 'https://m.me/quan.oc.11'),
      categories: <PublicCategory>[
        PublicCategory(name: 'Ốc', items: <PublicItem>[for (int i = 0; i < dishes; i++) PublicItem(id: 'i$i', name: 'Ốc món $i', priceVnd: 85000, imageUrl: null)]),
      ],
    );

Future<void> openShop(WidgetTester tester, ShopMenuView view, {double width = 390, double textScale = 1}) async {
  tester.view.physicalSize = Size(width * 3, 844 * 3);
  tester.view.devicePixelRatio = 3;
  tester.view.padding = const FakeViewPadding(top: statusBar * 3);
  tester.view.viewPadding = const FakeViewPadding(top: statusBar * 3);
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MaterialApp(
    theme: buildN11Theme(),
    builder: (BuildContext context, Widget? child) => MediaQuery(data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(textScale)), child: child!),
    home: Builder(
      builder: (BuildContext context) => TextButton(
        onPressed: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => ShopPublicScreen(api: FakePublicShopApi(view), shopId: 's1', contactLauncher: FakeContactLauncher()))),
        child: const Text('mở quán'),
      ),
    ),
  ));
  await tester.tap(find.text('mở quán'));
  await tester.pumpAndSettle();
}

void expectHeader(WidgetTester tester, {required double coverHeight, double width = 390}) {
  expect(tester.takeException(), isNull);
  expect(find.byType(N11AppBar), findsNothing);
  expect(tester.getRect(find.byKey(bannerKey)), Rect.fromLTWH(0, 0, width, statusBar + coverHeight));
  expect(tester.getRect(find.byKey(floatingBackKey)), const Rect.fromLTWH(12, statusBar + 8, 36, 36));
  final Rect info = tester.getRect(find.byKey(infoKey));
  expect(info.left, 0);
  expect(info.width, width);
  expect(info.top, statusBar + coverHeight - 16);
  final Rect frame = tester.getRect(find.byKey(frameKey));
  expect(frame.size, const Size(76, 76));
  expect(frame.left, 16);
  expect(frame.top, info.top - 26);
  final Rect name = tester.getRect(find.byKey(nameKey));
  expect(name.left, frame.right + 12);
  expect(name.top, info.top + 8);
  expect(name.right, lessThanOrEqualTo(width - 16));
  final Text title = tester.widget<Text>(find.byKey(nameKey));
  expect(title.style!.fontSize, 19);
  expect(title.style!.fontWeight, FontWeight.w700);
  expect(title.maxLines, 2);
  final Rect address = tester.getRect(find.byKey(const Key('shop-view-address')));
  expect(address.left, name.left);
  expect(address.top, name.bottom + 4);
  final Rect chip = tester.getRect(find.byKey(const Key('shop-view-chip')));
  expect(chip.left, 16);
  expect(chip.top, greaterThanOrEqualTo(frame.bottom + 10));
  expect(tester.getTopLeft(find.byKey(const Key('shop-contact-call'))).dy, greaterThan(chip.bottom));
  expect(tester.getTopLeft(find.byKey(const Key('shop-contact-call'))).dx, 16);
}

void expectFirstScreen(WidgetTester tester) {
  expect(tester.getRect(find.byKey(const Key('shop-view-search'))).bottom, lessThan(844));
  expect(tester.getRect(find.byType(DishRow).first).bottom, lessThanOrEqualTo(844));
}

void main() {
  testWidgets('banner with a short name: left logo over the cover edge, search and a dish on the first screen', (WidgetTester tester) async {
    await openShop(tester, shop(banner: true));
    expectHeader(tester, coverHeight: 156);
    expectFirstScreen(tester);
    expect(find.byKey(defaultKey), findsNothing);
  });

  testWidgets('banner with a long name and address stays within two lines each and keeps the first dish visible', (WidgetTester tester) async {
    await openShop(tester, shop(banner: true, name: longName, address: longAddress));
    expectHeader(tester, coverHeight: 156);
    expectFirstScreen(tester);
  });

  testWidgets('no banner: a shorter default cover with the same layout', (WidgetTester tester) async {
    await openShop(tester, shop(banner: false));
    expectHeader(tester, coverHeight: 112);
    expectFirstScreen(tester);
    expect(find.byKey(defaultKey), findsOneWidget);
    expect(find.descendant(of: find.byKey(bannerKey), matching: find.byType(Image)), findsNothing);
    expect(find.descendant(of: find.byKey(const Key('shop-view-logo')), matching: find.byIcon(Icons.storefront_outlined)), findsOneWidget);
  });

  testWidgets('a narrow screen with large text does not overflow', (WidgetTester tester) async {
    await openShop(tester, shop(banner: true, name: longName, address: longAddress), width: 320, textScale: 2);
    expect(tester.takeException(), isNull);
    expect(tester.getTopLeft(find.byKey(nameKey)).dx, greaterThan(tester.getRect(find.byKey(frameKey)).right));
  });

  testWidgets('contact buttons are labelled, 34 high and 8 apart', (WidgetTester tester) async {
    await openShop(tester, shop(banner: true));
    for (final String label in <String>['Gọi', 'Zalo', 'Messenger']) {
      expect(find.text(label), findsOneWidget);
    }
    final Rect call = tester.getRect(find.byKey(const Key('shop-contact-call')));
    final Rect zalo = tester.getRect(find.byKey(const Key('shop-contact-zalo')));
    expect(call.height, 34);
    expect(zalo.left - call.right, 8);
  });

  testWidgets('scrolling past the cover pins a white bar with the shop name; scrolling back restores the floating button', (WidgetTester tester) async {
    await openShop(tester, shop(banner: true, name: longName));
    expect(find.byKey(pinnedKey), findsNothing);
    await tester.drag(find.byType(SingleChildScrollView), const Offset(0, -400));
    await tester.pumpAndSettle();
    expect(find.byKey(pinnedKey), findsOneWidget);
    expect(find.byKey(floatingBackKey), findsNothing);
    final Text title = tester.widget<Text>(find.descendant(of: find.byKey(pinnedKey), matching: find.text(longName)));
    expect(title.maxLines, 1);
    expect(title.overflow, TextOverflow.ellipsis);
    await tester.drag(find.byType(SingleChildScrollView), const Offset(0, 600));
    await tester.pumpAndSettle();
    expect(find.byKey(pinnedKey), findsNothing);
    expect(find.byKey(floatingBackKey), findsOneWidget);
  });

  testWidgets('both back buttons leave the shop page', (WidgetTester tester) async {
    await openShop(tester, shop(banner: true));
    await tester.tap(find.byTooltip('Quay lại'));
    await tester.pumpAndSettle();
    expect(find.byType(ShopPublicScreen), findsNothing);
    await tester.tap(find.text('mở quán'));
    await tester.pumpAndSettle();
    await tester.drag(find.byType(SingleChildScrollView), const Offset(0, -400));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Quay lại'));
    await tester.pumpAndSettle();
    expect(find.byType(ShopPublicScreen), findsNothing);
  });
}
