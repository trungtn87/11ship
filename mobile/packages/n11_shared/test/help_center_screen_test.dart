import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';

class _FakeLauncher implements ContactLauncher {
  _FakeLauncher({this.ok = true});

  final bool ok;
  final List<String> dialed = <String>[];

  @override
  Future<bool> dial(String phone) async {
    dialed.add(phone);
    return ok;
  }

  @override
  Future<bool> openUrl(String url) async => ok;
}

final List<String> copied = <String>[];

void _mockClipboard() {
  copied.clear();
  TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, (MethodCall call) async {
    if (call.method == 'Clipboard.setData') {
      copied.add((call.arguments as Map<Object?, Object?>)['text']! as String);
    }
    return null;
  });
  addTearDown(() => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, null));
}

Future<void> pumpHelp(WidgetTester tester,
    {required HelpApp app, required HelpRole role, Size size = const Size(1080, 2340), double textScale = 1, ContactLauncher? launcher, bool guide = false}) async {
  _mockClipboard();
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  Widget home = HelpCenterScreen(app: app, role: role, launcher: launcher ?? _FakeLauncher());
  if (guide) {
    home = GuideScope(
        controller: GuideController(steps: customerGuideSteps, store: MemoryGuideProgressStore(), storageKey: 't'),
        child: home);
  }
  await tester.pumpWidget(MaterialApp(
      theme: buildN11Theme(),
      builder: (BuildContext context, Widget? child) =>
          MediaQuery(data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(textScale)), child: child!),
      home: home));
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
    expect(find.textContaining('Mở tab Tài khoản', findRichText: true), findsOneWidget);
    expect(find.byKey(const Key('help-step-number-3')), findsOneWidget);
    expect(find.byKey(const Key('help-note')), findsOneWidget);
  });

  test('helpArticlesFor keeps the guest list free of shipper articles across all apps', () {
    final List<HelpArticle> guestShip = helpArticlesFor(app: HelpApp.ship, role: HelpRole.guest);
    for (final HelpArticle a in guestShip) {
      expect(a.roles, contains(HelpRole.guest));
    }
  });

  testWidgets('home shows robot greeting, 4 popular cards for a customer, contact footer', (WidgetTester tester) async {
    await pumpHelp(tester, app: HelpApp.food, role: HelpRole.customer);
    expect(find.text('Chào bạn! Mình là robot 11. Bạn cần mình giúp việc gì nè?'), findsOneWidget);
    expect(find.text('Việc hay làm'), findsOneWidget);
    expect(find.byKey(const Key('help-popular-order-food')), findsOneWidget);
    expect(find.byKey(const Key('help-popular-view-cancel-order')), findsOneWidget);
    expect(find.byKey(const Key('help-popular-call-shipper-food')), findsOneWidget);
    expect(find.byKey(const Key('help-popular-forgot-password')), findsOneWidget);
    await tester.scrollUntilVisible(find.byKey(const Key('help-contact-phone')), 200, scrollable: find.byType(Scrollable).first);
    expect(find.text('Chưa được? Liên hệ hỗ trợ'), findsOneWidget);
    expect(find.text('Gọi 0819 111 247'), findsOneWidget);
    expect(find.text('11foodship@gmail.com'), findsOneWidget);
  });

  testWidgets('popular cards follow app and role, and guests only see allowed articles', (WidgetTester tester) async {
    await pumpHelp(tester, app: HelpApp.ship, role: HelpRole.shipper);
    expect(find.byKey(const Key('help-popular-shipper-go-online')), findsOneWidget);
    expect(find.byKey(const Key('help-popular-order-food')), findsNothing);
    await pumpHelp(tester, app: HelpApp.food, role: HelpRole.shopOwner);
    expect(find.byKey(const Key('help-popular-shop-confirm-order')), findsOneWidget);
    await pumpHelp(tester, app: HelpApp.food, role: HelpRole.guest);
    expect(find.byKey(const Key('help-popular-view-cancel-order')), findsNothing);
    expect(find.byKey(const Key('help-popular-order-food')), findsOneWidget);
    for (final HelpApp app in HelpApp.values) {
      for (final HelpRole role in HelpRole.values) {
        final List<HelpArticle> visible = helpArticlesFor(app: app, role: role);
        final List<HelpArticle> popular = helpPopularFor(visible, app: app, role: role);
        expect(popular.length, lessThanOrEqualTo(4));
        for (final HelpArticle a in popular) {
          expect(visible, contains(a));
        }
      }
    }
  });

  testWidgets('searching shows only results; empty search result keeps the contact', (WidgetTester tester) async {
    await pumpHelp(tester, app: HelpApp.food, role: HelpRole.customer);
    await tester.enterText(find.byKey(const Key('help-search')), 'mat khau');
    await tester.pump();
    expect(find.text('Việc hay làm'), findsNothing);
    expect(find.text('Tất cả bài'), findsNothing);
    expect(find.byKey(const Key('help-replay-guide')), findsNothing);
    expect(find.textContaining('robot 11'), findsNothing);
    expect(find.byKey(const Key('help-contact-phone')), findsNothing);
    await tester.enterText(find.byKey(const Key('help-search')), 'xe may');
    await tester.pump();
    expect(find.byKey(const Key('help-empty')), findsOneWidget);
    expect(find.byKey(const Key('help-contact-phone')), findsOneWidget);
  });

  testWidgets('replay button only exists with a GuideScope', (WidgetTester tester) async {
    await pumpHelp(tester, app: HelpApp.food, role: HelpRole.customer);
    expect(find.byKey(const Key('help-replay-guide')), findsNothing);
    await pumpHelp(tester, app: HelpApp.food, role: HelpRole.customer, guide: true);
    expect(find.byKey(const Key('help-replay-guide')), findsOneWidget);
    await pumpHelp(tester, app: HelpApp.ship, role: HelpRole.guest, guide: true);
    expect(find.byKey(const Key('help-replay-guide')), findsOneWidget);
  });

  testWidgets('article opens with robot intro, bold step head, light note and contact; phone dials, email copies', (WidgetTester tester) async {
    final _FakeLauncher launcher = _FakeLauncher();
    await pumpHelp(tester, app: HelpApp.food, role: HelpRole.customer, launcher: launcher);
    await tester.tap(find.byKey(const Key('help-popular-order-food')));
    await tester.pumpAndSettle();
    expect(find.text('Đói rồi đúng không? Mình dẫn bạn đặt món nhé.'), findsOneWidget);
    final TextSpan head = tester.widget<Text>(find.byKey(const Key('help-step-1'))).textSpan! as TextSpan;
    final TextSpan first = head.children!.first as TextSpan;
    expect(first.text, 'Chọn quán');
    expect(first.style!.fontWeight, FontWeight.w700);
    expect(find.byKey(const Key('help-note')), findsOneWidget);
    await tester.scrollUntilVisible(find.byKey(const Key('help-contact-phone')), 200, scrollable: find.byType(Scrollable).first);
    await tester.tap(find.byKey(const Key('help-contact-phone')));
    await tester.pump();
    expect(launcher.dialed, <String>['+84819111247']);
    await tester.tap(find.byKey(const Key('help-contact-email')));
    await tester.pump(const Duration(milliseconds: 200));
    expect(find.textContaining('Đã sao chép email'), findsOneWidget);
    expect(copied, <String>['11foodship@gmail.com']);
  });

  testWidgets('a call that cannot open falls back to copying the number', (WidgetTester tester) async {
    await pumpHelp(tester, app: HelpApp.ship, role: HelpRole.guest, launcher: _FakeLauncher(ok: false));
    await tester.scrollUntilVisible(find.byKey(const Key('help-contact-phone')), 200, scrollable: find.byType(Scrollable).first);
    await tester.tap(find.byKey(const Key('help-contact-phone')));
    await tester.pump(const Duration(milliseconds: 200));
    expect(find.textContaining('Đã sao chép số 0819 111 247'), findsOneWidget);
    expect(copied, <String>['0819111247']);
  });

  testWidgets('no overflow on a small screen with large text, home and the longest article', (WidgetTester tester) async {
    await pumpHelp(tester, app: HelpApp.ship, role: HelpRole.shipper, size: const Size(720, 1280), textScale: 2);
    expect(tester.takeException(), isNull);
    for (final HelpArticle a in kHelpArticles) {
      await tester.pumpWidget(MaterialApp(
          theme: buildN11Theme(),
          builder: (BuildContext context, Widget? child) =>
              MediaQuery(data: MediaQuery.of(context).copyWith(textScaler: const TextScaler.linear(2)), child: child!),
          home: HelpArticleScreen(article: a, launcher: _FakeLauncher())));
      expect(tester.takeException(), isNull, reason: a.id);
    }
  });

  testWidgets('popular cards and contact rows are buttons for TalkBack', (WidgetTester tester) async {
    final SemanticsHandle handle = tester.ensureSemantics();
    await pumpHelp(tester, app: HelpApp.food, role: HelpRole.customer);
    final SemanticsNode card = tester.getSemantics(find.byKey(const Key('help-popular-order-food')));
    expect(card, matchesSemantics(label: 'Đặt món', isButton: true, hasTapAction: true));
    await tester.scrollUntilVisible(find.byKey(const Key('help-contact-phone')), 200, scrollable: find.byType(Scrollable).first);
    final SemanticsNode phone = tester.getSemantics(find.byKey(const Key('help-contact-phone')));
    expect(phone.label, contains('0819 111 247'));
    expect(phone.flagsCollection.isButton, isTrue);
    handle.dispose();
  });
}
