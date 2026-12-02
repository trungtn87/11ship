import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';

// Home full shop card (HomeShopFullCard): name, then address, then one info row (star score | separator | open/closed/stale + distance).
// The rating is no longer a badge over the image. Only the card's own layout is checked here.

Future<void> _pump(WidgetTester tester, ShopCardData shop, {double width = 390, double textScale = 1.0, RouteDistance distance = RouteDistance.noPosition}) async {
  tester.view.physicalSize = Size(width * 3, 900 * 3);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MaterialApp(
    theme: buildN11Theme(),
    builder: (BuildContext context, Widget? child) => MediaQuery(
      data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(textScale)),
      child: child!,
    ),
    home: Scaffold(
      body: Padding(
        padding: const EdgeInsets.all(N11Space.pad),
        child: HomeShopFullCard(shop: shop, onTap: () {}, distance: distance),
      ),
    ),
  ));
  await tester.pumpAndSettle();
}

const ShopCardData _rated = ShopCardData(
  shopId: 's1',
  name: 'Ốc 11',
  address: '12 Đường Kim Đồng, Phường Hợp Giang, Thành phố Cao Bằng',
  reason: 'ONLINE',
  ratingAverage: 4.5,
  ratingCount: 12,
);

void main() {
  // Load the app font so text widths (and the one-line / two-line decision) match a real device, not the test default font.
  setUpAll(() async {
    final FontLoader loader = FontLoader('packages/n11_shared/PlusJakartaSans');
    for (final String w in <String>['Regular', 'Medium', 'SemiBold', 'Bold', 'ExtraBold']) {
      final Uint8List bytes = File('assets/fonts/PlusJakartaSans-$w.ttf').readAsBytesSync();
      loader.addFont(Future<ByteData>.value(ByteData.sublistView(bytes)));
    }
    await loader.load();
  });

  testWidgets('a non-empty address is shown under the name with its own key, capped to two lines with ellipsis', (WidgetTester tester) async {
    await _pump(tester, _rated);
    expect(tester.takeException(), isNull);
    final Text address = tester.widget<Text>(find.byKey(const Key('shop-address-s1')));
    expect(address.data, _rated.address);
    expect(address.maxLines, 2);
    expect(address.overflow, TextOverflow.ellipsis);
    expect(address.style?.color, N11Colors.ink3);
    // Order top to bottom: name, address, info row (rating).
    expect(tester.getTopLeft(find.byKey(const Key('shop-address-s1'))).dy, greaterThanOrEqualTo(tester.getBottomLeft(find.byKey(const Key('shop-name-s1'))).dy));
    expect(tester.getTopLeft(find.byKey(const Key('shop-rating-s1'))).dy, greaterThanOrEqualTo(tester.getBottomLeft(find.byKey(const Key('shop-address-s1'))).dy));
  });

  testWidgets('a blank or whitespace-only address shows no address line', (WidgetTester tester) async {
    await _pump(tester, const ShopCardData(shopId: 's2', name: 'Không địa chỉ', address: '   ', reason: 'ONLINE'));
    expect(tester.takeException(), isNull);
    expect(find.byKey(const Key('shop-address-s2')), findsNothing);
    expect(find.text('Đang mở'), findsOneWidget);
  });

  testWidgets('a very long address without spaces, at 320px and large text, does not overflow', (WidgetTester tester) async {
    final String longNoSpaces = 'ĐịaChỉRấtDàiKhôngCóDấuCách' * 30;
    await _pump(
      tester,
      ShopCardData(shopId: 's3', name: 'Quán có địa chỉ rất dài không có khoảng trắng', address: longNoSpaces, reason: 'ONLINE', ratingAverage: 4.9, ratingCount: 7),
      width: 320,
      textScale: 1.6,
    );
    expect(tester.takeException(), isNull);
    final Text address = tester.widget<Text>(find.byKey(const Key('shop-address-s3')));
    expect(address.maxLines, 2);
    expect(address.overflow, TextOverflow.ellipsis);
    expect(find.byKey(const Key('shop-rating-s3')), findsOneWidget);
  });

  testWidgets('a rating shows inside the info row, not on the image', (WidgetTester tester) async {
    await _pump(tester, _rated, distance: const RouteDistance.route(1200));
    expect(find.text('Đang mở • 1,2 km'), findsOneWidget);
    expect(find.byKey(const Key('shop-rating-s1')), findsOneWidget);
    expect(find.text('4.5'), findsOneWidget);
    expect(find.byIcon(Icons.star_rounded), findsOneWidget);
    // No rating badge is drawn over the image frame any more.
    expect(find.descendant(of: find.byKey(const Key('shop-image-frame-s1')), matching: find.byKey(const Key('shop-rating-s1'))), findsNothing);
    // The score sits on the same line as the status text.
    final double ratingY = tester.getCenter(find.byKey(const Key('shop-rating-s1'))).dy;
    final double statusY = tester.getCenter(find.byKey(const Key('shop-distance-s1'))).dy;
    expect((ratingY - statusY).abs(), lessThan(2));
    expect(tester.getTopLeft(find.byKey(const Key('shop-rating-s1'))).dx, lessThan(tester.getTopLeft(find.byKey(const Key('shop-distance-s1'))).dx));
  });

  testWidgets('an unrated shop shows no star, no score and no separator', (WidgetTester tester) async {
    await _pump(tester, const ShopCardData(shopId: 's4', name: 'Quán mới', address: 'Phố Cũ', reason: 'ONLINE'));
    expect(find.byKey(const Key('shop-rating-s4')), findsNothing);
    expect(find.byIcon(Icons.star_rounded), findsNothing);
    expect(find.text('Chưa có đánh giá'), findsNothing);
    expect(find.text('Đang mở'), findsOneWidget);
  });

  testWidgets('a rated shop without any status text shows only the rating row', (WidgetTester tester) async {
    await _pump(tester, const ShopCardData(shopId: 's5', name: 'Đóng', address: 'Phố', reason: 'OUTSIDE_BUSINESS_HOURS', ratingAverage: 4.8, ratingCount: 3));
    expect(find.byKey(const Key('shop-rating-s5')), findsOneWidget);
    expect(find.byKey(const Key('shop-distance-s5')), findsNothing);
    expect(find.byKey(const Key('shop-status-s5')), findsOneWidget);
  });

  testWidgets('the accessibility label keeps the rating and status but never reads the address', (WidgetTester tester) async {
    final SemanticsHandle handle = tester.ensureSemantics();
    await _pump(tester, _rated);
    expect(find.bySemanticsLabel('Ốc 11, 4.5 sao, Đang mở'), findsOneWidget);
    expect(find.bySemanticsLabel(RegExp('Kim Đồng')), findsNothing);
    handle.dispose();
  });

  testWidgets('an open shop with a route distance keeps the star, score and "Đang mở • km" fully visible at 320px and large text', (WidgetTester tester) async {
    await _pump(tester, _rated, width: 320, textScale: 1.6, distance: const RouteDistance.route(2300));
    expect(tester.takeException(), isNull);
    final String status = RouteDistance.text(2300);
    expect(find.text('Đang mở • $status'), findsOneWidget);
    expect(find.byKey(const Key('shop-rating-s1')), findsOneWidget);
    expect(find.text('4.5'), findsOneWidget);
    expect(find.byIcon(Icons.star_rounded), findsOneWidget);
    expect(find.byKey(const Key('shop-address-s1')), findsOneWidget);
    // The status text is not cut: its paragraph fits on one line and its right edge stays inside the card.
    final RenderParagraph paragraph = tester.renderObject<RenderParagraph>(find.byKey(const Key('shop-distance-s1')));
    // Measure the full text in the width the row gave it: it must fit in at most two lines, with nothing left out.
    final Text statusText = tester.widget<Text>(find.byKey(const Key('shop-distance-s1')));
    final TextPainter full = TextPainter(
      text: TextSpan(text: statusText.data, style: statusText.style),
      textDirection: TextDirection.ltr,
      textScaler: const TextScaler.linear(1.6),
    )..layout(maxWidth: paragraph.size.width);
    expect(full.computeLineMetrics().length, lessThanOrEqualTo(2), reason: 'status text does not fit in two lines');
    expect(full.didExceedMaxLines, isFalse);
    final Rect card = tester.getRect(find.byType(HomeShopFullCard));
    expect(tester.getRect(find.byKey(const Key('shop-distance-s1'))).right, lessThanOrEqualTo(card.right));
  });
}
