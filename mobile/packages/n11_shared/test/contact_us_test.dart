import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_shared/testing.dart';

Future<void> pumpContactUs(WidgetTester tester, ContactLauncher launcher) async {
  tester.view.physicalSize = const Size(1080, 2340);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MaterialApp(theme: buildN11Theme(), home: ContactUsScreen(launcher: launcher)));
  await tester.pump();
}

void main() {
  test('the fixed contacts pass the same link check the launcher applies before opening', () {
    expect(safeContactLink(kContactMessengerUrl, <String>{'m.me'}), kContactMessengerUrl);
    expect(safeContactLink(kContactZaloUrl, <String>{'zalo.me'}), kContactZaloUrl);
    expect(safeContactLink(kContactFacebookUrl, <String>{'www.facebook.com'}), kContactFacebookUrl);
    expect(kContactZaloDisplay, '0819 111 247');
  });

  testWidgets('the screen invites feedback and shows a Messenger card and a Zalo card, each with its button', (WidgetTester tester) async {
    await pumpContactUs(tester, FakeContactLauncher());
    expect(find.text('Góp ý'), findsOneWidget);
    expect(find.byKey(const Key('contact-us-intro')), findsOneWidget);
    expect(find.text(kContactFacebookName), findsOneWidget);
    expect(find.text(kContactZaloDisplay), findsOneWidget);
    expect(find.byKey(const Key('contact-us-messenger-button')), findsOneWidget);
    expect(find.byKey(const Key('contact-us-zalo-button')), findsOneWidget);
    expect(find.text('Nhắn qua Messenger'), findsOneWidget);
    expect(find.text('Nhắn qua Zalo'), findsOneWidget);
  });

  testWidgets('the Messenger button opens exactly the m.me link through the launcher', (WidgetTester tester) async {
    final FakeContactLauncher launcher = FakeContactLauncher();
    await pumpContactUs(tester, launcher);
    await tester.tap(find.byKey(const Key('contact-us-messenger-button')));
    await tester.pumpAndSettle();
    expect(launcher.opened, <String>['https://m.me/11foodship']);
  });

  testWidgets('the Zalo button opens exactly the zalo.me link through the launcher', (WidgetTester tester) async {
    final FakeContactLauncher launcher = FakeContactLauncher();
    await pumpContactUs(tester, launcher);
    await tester.tap(find.byKey(const Key('contact-us-zalo-button')));
    await tester.pumpAndSettle();
    expect(launcher.opened, <String>['https://zalo.me/84819111247']);
  });

  testWidgets('when no app can open the link, the link is copied and the person is told', (WidgetTester tester) async {
    final List<MethodCall> clipboard = <MethodCall>[];
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, (MethodCall call) async {
      clipboard.add(call);
      return null;
    });
    addTearDown(() => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, null));

    final FakeContactLauncher launcher = FakeContactLauncher()..result = false;
    await pumpContactUs(tester, launcher);
    await tester.tap(find.byKey(const Key('contact-us-messenger-button')));
    await tester.pumpAndSettle();

    expect(launcher.opened, <String>[kContactMessengerUrl]);
    final MethodCall copy = clipboard.singleWhere((MethodCall c) => c.method == 'Clipboard.setData');
    expect((copy.arguments as Map<Object?, Object?>)['text'], kContactMessengerUrl);
    expect(find.textContaining('Không mở được Messenger'), findsOneWidget);
    expect(find.textContaining('Đã sao chép'), findsOneWidget);
  });

  testWidgets('a launcher that throws also falls back to copying without crashing', (WidgetTester tester) async {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, (MethodCall call) async => null);
    addTearDown(() => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, null));

    final FakeContactLauncher launcher = FakeContactLauncher()..throwing = true;
    await pumpContactUs(tester, launcher);
    await tester.tap(find.byKey(const Key('contact-us-zalo-button')));
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    expect(find.textContaining('Không mở được Zalo'), findsOneWidget);
  });
}
