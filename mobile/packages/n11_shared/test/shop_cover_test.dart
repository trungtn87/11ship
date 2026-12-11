import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';

const String png = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAAEklEQVR4nGN8tEOeAQaYGJAAACppAb0V3EgsAAAAAElFTkSuQmCC';

const Key logoKey = Key('shop-view-logo');
const Key bannerKey = Key('shop-view-banner');
const Key nameKey = Key('shop-view-name');
const Key defaultKey = Key('shop-view-banner-default');

Future<void> pumpShop(WidgetTester tester, {required bool banner, required bool logo, double width = 390, double textScale = 1}) async {
  tester.view.physicalSize = Size(width * 3, 800 * 3);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  final ShopMenuView view = ShopMenuView(
    name: 'Ốc 11 Kim Đồng chi nhánh trung tâm thành phố',
    address: '12 Phố Kim Đồng, phường Hợp Giang, Cao Bằng',
    availabilityReason: 'ONLINE',
    serverNow: null,
    hours: emptyWeek(),
    categories: const <PublicCategory>[],
    bannerBytes: banner ? base64Decode(png) : null,
    logoBytes: logo ? base64Decode(png) : null,
  );
  await tester.pumpWidget(MaterialApp(
    theme: buildN11Theme(),
    builder: (BuildContext context, Widget? child) => MediaQuery(data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(textScale)), child: child!),
    home: Scaffold(body: SingleChildScrollView(padding: const EdgeInsets.all(16), child: ShopMenuContent(view: view, preview: false, onHours: () {}))),
  ));
  await tester.pumpAndSettle();
}

const Key infoKey = Key('shop-view-info');

void expectCoverLayout(WidgetTester tester) {
  expect(tester.takeException(), isNull);
  expect(find.byKey(bannerKey), findsOneWidget);
  expect(find.byKey(logoKey), findsOneWidget);
  final Finder ringFinder = find.ancestor(of: find.byKey(logoKey), matching: find.byType(Container)).first;
  final BoxDecoration ring = tester.widget<Container>(ringFinder).decoration! as BoxDecoration;
  expect(ring.shape, BoxShape.circle);
  expect(ring.color, Colors.white);
  final Rect cover = tester.getRect(find.byKey(bannerKey));
  final Rect logo = tester.getRect(ringFinder);
  final Rect info = tester.getRect(find.byKey(infoKey));
  expect(cover.width / cover.height, moreOrLessEquals(16 / 9, epsilon: 0.01));
  expect(logo.size, const Size(110, 110));
  expect(logo.center.dx, moreOrLessEquals(cover.center.dx, epsilon: 1));
  expect(logo.center.dy, moreOrLessEquals(cover.bottom, epsilon: 1));
  expect(info.top, moreOrLessEquals(cover.bottom - 28, epsilon: 1));
  expect(info.width, moreOrLessEquals(cover.width, epsilon: 1));
  final BoxDecoration panel = tester.widget<Container>(find.byKey(infoKey)).decoration! as BoxDecoration;
  expect(panel.color, Colors.white);
  expect((panel.borderRadius! as BorderRadius).topLeft, const Radius.circular(28));
  expect((panel.borderRadius! as BorderRadius).topRight, const Radius.circular(28));
  final Text name = tester.widget<Text>(find.byKey(nameKey));
  expect(name.textAlign, TextAlign.center);
  expect(name.style!.fontSize, greaterThanOrEqualTo(22));
  expect(tester.getTopLeft(find.byKey(nameKey)).dy, greaterThanOrEqualTo(logo.bottom));
  expect(tester.getCenter(find.byKey(nameKey)).dx, moreOrLessEquals(cover.center.dx, epsilon: 1));
  final Finder address = find.textContaining('Phố Kim Đồng');
  expect(tester.getCenter(address).dx, moreOrLessEquals(cover.center.dx, epsilon: 1));
  final Rect chip = tester.getRect(find.byKey(const Key('shop-view-chip')));
  final Rect hours = tester.getRect(find.byKey(const Key('shop-view-hours')));
  expect((chip.left + hours.right) / 2, moreOrLessEquals(cover.center.dx, epsilon: 1));
}

void main() {
  for (final (double width, double textScale) in <(double, double)>[(390, 1), (320, 2)]) {
    testWidgets('banner and logo: a centred round logo straddles the cover edge, text stays below ($width, x$textScale)', (WidgetTester tester) async {
      await pumpShop(tester, banner: true, logo: true, width: width, textScale: textScale);
      expectCoverLayout(tester);
      expect(find.byKey(defaultKey), findsNothing);
    });

    testWidgets('no banner: a default cover is drawn with the same layout ($width, x$textScale)', (WidgetTester tester) async {
      await pumpShop(tester, banner: false, logo: true, width: width, textScale: textScale);
      expectCoverLayout(tester);
      expect(find.byKey(defaultKey), findsOneWidget);
      expect(find.descendant(of: find.byKey(bannerKey), matching: find.byType(Image)), findsNothing);
    });
  }

  testWidgets('no logo: the round slot shows the shop placeholder', (WidgetTester tester) async {
    await pumpShop(tester, banner: true, logo: false);
    expectCoverLayout(tester);
    expect(find.descendant(of: find.byKey(logoKey), matching: find.byIcon(Icons.storefront_outlined)), findsOneWidget);
  });
}
