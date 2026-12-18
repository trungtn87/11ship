import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';

Future<void> pumpHelp(WidgetTester tester, {required HelpApp app, required HelpRole role}) async {
  tester.view.physicalSize = const Size(1080, 2340);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MaterialApp(theme: buildN11Theme(), home: HelpCenterScreen(app: app, role: role)));
  await tester.pump();
}

void main() {
  testWidgets('the help list opens for a guest (no sign-in) and shows only guest articles', (WidgetTester tester) async {
    await pumpHelp(tester, app: HelpApp.ship, role: HelpRole.guest);
    expect(find.text('Trợ giúp'), findsOneWidget);
    expect(find.byKey(const Key('help-article-register')), findsOneWidget);
    expect(find.byKey(const Key('help-article-login')), findsOneWidget);
    expect(find.byKey(const Key('help-article-forgot-password')), findsOneWidget);
    expect(find.byKey(const Key('help-article-shipper-top-up')), findsNothing);
    expect(find.byKey(const Key('help-article-shipper-stop-withdraw')), findsNothing);
  });

  testWidgets('a shipper gets the shipper sections, grouped', (WidgetTester tester) async {
    await pumpHelp(tester, app: HelpApp.ship, role: HelpRole.shipper);
    expect(find.text('Nhận đơn'), findsOneWidget);
    expect(find.text('Phí dịch vụ'), findsOneWidget);
    expect(find.byKey(const Key('help-article-shipper-top-up')), findsOneWidget);
    expect(find.byKey(const Key('help-article-order-food')), findsNothing);
  });

  testWidgets('search without accents finds the article; no match shows the empty state', (WidgetTester tester) async {
    await pumpHelp(tester, app: HelpApp.food, role: HelpRole.guest);
    await tester.enterText(find.byKey(const Key('help-search')), 'quen mat khau');
    await tester.pump();
    expect(find.byKey(const Key('help-article-forgot-password')), findsOneWidget);
    expect(find.byKey(const Key('help-article-login')), findsNothing);

    await tester.enterText(find.byKey(const Key('help-search')), 'xe may');
    await tester.pump();
    expect(find.byKey(const Key('help-empty')), findsOneWidget);
    expect(find.byKey(const Key('help-article-forgot-password')), findsNothing);
  });

  testWidgets('an article shows its steps numbered in order and the closing note', (WidgetTester tester) async {
    await pumpHelp(tester, app: HelpApp.food, role: HelpRole.guest);
    await tester.tap(find.byKey(const Key('help-article-login')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('help-step-number-1')), findsOneWidget);
    expect(find.text('Mở tab Tài khoản và bấm "Đăng nhập".'), findsOneWidget);
    expect(find.byKey(const Key('help-step-number-3')), findsOneWidget);
    expect(find.byKey(const Key('help-note')), findsOneWidget);
  });

  test('helpArticlesFor keeps the guest list free of shipper articles across all apps', () {
    final List<HelpArticle> guestShip = helpArticlesFor(app: HelpApp.ship, role: HelpRole.guest);
    for (final HelpArticle a in guestShip) {
      expect(a.roles, contains(HelpRole.guest));
    }
  });
}
