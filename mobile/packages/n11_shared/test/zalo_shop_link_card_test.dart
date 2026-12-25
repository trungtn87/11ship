import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/src/account/api_client.dart';
import 'package:n11_shared/src/m02/zalo_shop_link_card.dart';
import 'package:n11_shared/src/m07/tracking_link_share.dart';

ApiResponse _answer(int status, String body) => ApiResponse(status: status, headers: const <String, String>{}, body: body);

Future<void> _mount(WidgetTester tester, ZaloLinkFetch fetch) async {
  await tester.pumpWidget(MaterialApp(home: Scaffold(body: ZaloShopLinkCard(fetch: fetch))));
}

void main() {
  late List<String> sent;
  late TrackingLinkSender saved;

  setUp(() {
    sent = <String>[];
    saved = trackingLinkSender;
    trackingLinkSender = (String text, String subject) async => sent.add(text);
  });

  tearDown(() => trackingLinkSender = saved);

  testWidgets('the button fetches the link and hands the full text to the share sheet', (WidgetTester tester) async {
    await _mount(tester, () async => _answer(200, '{"data":{"slug":"pho","url":"https://11local.vn/zl/pho","enabled":true}}'));
    await tester.tap(find.byKey(const Key('zalo-link-send')));
    await tester.pumpAndSettle();
    expect(sent, <String>[zaloShopLinkText('https://11local.vn/zl/pho')]);
    expect(find.byKey(const Key('zalo-link-message')), findsNothing);
  });

  testWidgets('a switched-off link, a missing API and a thrown error each show a plain message and share nothing', (WidgetTester tester) async {
    final List<ZaloLinkFetch> cases = <ZaloLinkFetch>[
      () async => _answer(200, '{"data":{"slug":"pho","url":null,"enabled":false}}'),
      () async => _answer(404, '{"error":{"code":"NOT_FOUND"}}'),
      () async => throw Exception('offline'),
    ];
    for (final ZaloLinkFetch fetch in cases) {
      await _mount(tester, fetch);
      await tester.tap(find.byKey(const Key('zalo-link-send')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('zalo-link-message')), findsOneWidget);
    }
    expect(sent, isEmpty);
  });
}
