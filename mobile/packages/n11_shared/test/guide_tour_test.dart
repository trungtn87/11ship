import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';

class _FakeSession extends ChangeNotifier implements SessionController {
  _FakeSession(this._status, this._identity);

  SessionStatus _status;
  Identity? _identity;

  void set(SessionStatus status, Identity? identity) {
    _status = status;
    _identity = identity;
    notifyListeners();
  }

  @override
  SessionStatus get status => _status;

  @override
  Identity? get identity => _identity;

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

Identity _id(String userId, {String? role = 'CUSTOMER', String driver = 'NOT_STARTED'}) => Identity(
      userId: userId,
      phoneNormalized: '0901234567',
      availableRoles: const <String>['CUSTOMER'],
      activeRole: role,
      profile: const Profile(fullName: 'A', version: 1),
      customerAccess: true,
      onboardingRequired: false,
      roleSelectionRequired: false,
      sessionExpiresAt: null,
      driverOnboarding: driver,
    );

Widget _host(_FakeSession session, MemoryGuideSeenStore store, {HelpApp app = HelpApp.food, double textScale = 1}) {
  return MaterialApp(
    theme: buildN11Theme(),
    builder: (BuildContext context, Widget? child) => MediaQuery(
      data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(textScale)),
      child: child!,
    ),
    home: FirstRunGuideHost(session: session, app: app, store: store, child: const Scaffold(body: Text('trang chủ'))),
  );
}

void main() {
  testWidgets('shows once for a signed-in customer, steps through to the end and does not repeat', (WidgetTester tester) async {
    final MemoryGuideSeenStore store = MemoryGuideSeenStore();
    final _FakeSession session = _FakeSession(SessionStatus.signedIn, _id('u1'));
    await tester.pumpWidget(_host(session, store));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-tour')), findsOneWidget);
    expect(find.text('Bước 1/5'), findsOneWidget);
    await tester.tap(find.byKey(const Key('guide-next')));
    await tester.pump();
    expect(find.text('Bước 2/5'), findsOneWidget);
    for (int i = 0; i < 3; i++) {
      await tester.tap(find.byKey(const Key('guide-next')));
      await tester.pump();
    }
    expect(find.text('Bước 5/5'), findsOneWidget);
    expect(find.byKey(const Key('guide-open-help')), findsOneWidget);
    await tester.tap(find.byKey(const Key('guide-done')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-tour')), findsNothing);

    await tester.pumpWidget(const SizedBox());
    await tester.pumpWidget(_host(session, store));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-tour')), findsNothing);
  });

  testWidgets('skip closes it and it does not return on the second run', (WidgetTester tester) async {
    final MemoryGuideSeenStore store = MemoryGuideSeenStore();
    final _FakeSession session = _FakeSession(SessionStatus.signedIn, _id('u1'));
    await tester.pumpWidget(_host(session, store));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('guide-skip')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-tour')), findsNothing);
    await tester.pumpWidget(const SizedBox());
    await tester.pumpWidget(_host(session, store));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-tour')), findsNothing);
  });

  testWidgets('guest, starting, unknown role and missing identity never show it', (WidgetTester tester) async {
    for (final (SessionStatus, Identity?) c in <(SessionStatus, Identity?)>[
      (SessionStatus.guest, null),
      (SessionStatus.starting, null),
      (SessionStatus.signedIn, null),
      (SessionStatus.signedIn, _id('u1', role: null)),
      (SessionStatus.signedIn, _id('u1', role: 'ADMIN')),
      (SessionStatus.signedIn, _id('')),
    ]) {
      final MemoryGuideSeenStore store = MemoryGuideSeenStore();
      await tester.pumpWidget(_host(_FakeSession(c.$1, c.$2), store));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('guide-tour')), findsNothing);
      expect(store.seen, isEmpty);
    }
  });

  testWidgets('a store that fails never shows it and does not crash', (WidgetTester tester) async {
    final MemoryGuideSeenStore store = MemoryGuideSeenStore(failing: true);
    await tester.pumpWidget(_host(_FakeSession(SessionStatus.signedIn, _id('u1')), store));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-tour')), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('it follows the account: another account after logout sees it, the first one does not again', (WidgetTester tester) async {
    final MemoryGuideSeenStore store = MemoryGuideSeenStore();
    final _FakeSession session = _FakeSession(SessionStatus.signedIn, _id('u1'));
    await tester.pumpWidget(_host(session, store));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-tour')), findsOneWidget);

    session.set(SessionStatus.guest, null);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-tour')), findsNothing);

    session.set(SessionStatus.signedIn, _id('u2'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-tour')), findsOneWidget);
    await tester.tap(find.byKey(const Key('guide-skip')));
    await tester.pumpAndSettle();

    session.set(SessionStatus.guest, null);
    await tester.pumpAndSettle();
    session.set(SessionStatus.signedIn, _id('u1'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-tour')), findsNothing);
    expect(store.seen, <String>{guideSeenKey(HelpApp.food, 'u1'), guideSeenKey(HelpApp.food, 'u2')});
  });

  testWidgets('the flag is per app: the same account in the other app is separate', (WidgetTester tester) async {
    final MemoryGuideSeenStore store = MemoryGuideSeenStore(seen: <String>{guideSeenKey(HelpApp.food, 'u1')});
    await tester.pumpWidget(_host(_FakeSession(SessionStatus.signedIn, _id('u1', driver: 'ACTIVE')), store, app: HelpApp.ship));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-tour')), findsOneWidget);
    expect(find.textContaining('robot của 11Ship'), findsOneWidget);
  });

  testWidgets('ship shows only to an active shipper; shop owner gets shop steps', (WidgetTester tester) async {
    await tester.pumpWidget(_host(_FakeSession(SessionStatus.signedIn, _id('u1')), MemoryGuideSeenStore(), app: HelpApp.ship));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-tour')), findsNothing);

    await tester.pumpWidget(_host(_FakeSession(SessionStatus.signedIn, _id('u3', role: 'SHOP_OWNER')), MemoryGuideSeenStore()));
    await tester.pumpAndSettle();
    expect(find.text('Chào chủ quán!'), findsOneWidget);
  });

  testWidgets('rotating and backgrounding keep the same step and it is not stuck', (WidgetTester tester) async {
    final MemoryGuideSeenStore store = MemoryGuideSeenStore();
    final _FakeSession session = _FakeSession(SessionStatus.signedIn, _id('u1'));
    tester.view.physicalSize = const Size(400, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(_host(session, store));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('guide-next')));
    await tester.pump();
    tester.view.physicalSize = const Size(800, 400);
    await tester.pumpAndSettle();
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpAndSettle();
    expect(find.text('Bước 2/5'), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.tap(find.byKey(const Key('guide-skip')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-tour')), findsNothing);
  });

  testWidgets('small screen with the largest text does not overflow on any step', (WidgetTester tester) async {
    final MemoryGuideSeenStore store = MemoryGuideSeenStore();
    tester.view.physicalSize = const Size(320, 480);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(_host(_FakeSession(SessionStatus.signedIn, _id('u1')), store, textScale: 2));
    await tester.pumpAndSettle();
    for (int i = 0; i < 4; i++) {
      expect(tester.takeException(), isNull);
      await tester.ensureVisible(find.byKey(const Key('guide-next')));
      await tester.tap(find.byKey(const Key('guide-next')));
      await tester.pump();
    }
    expect(find.byKey(const Key('guide-done')), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('the last step opens the help center', (WidgetTester tester) async {
    final MemoryGuideSeenStore store = MemoryGuideSeenStore();
    await tester.pumpWidget(_host(_FakeSession(SessionStatus.signedIn, _id('u1')), store));
    await tester.pumpAndSettle();
    for (int i = 0; i < 4; i++) {
      await tester.tap(find.byKey(const Key('guide-next')));
      await tester.pump();
    }
    await tester.tap(find.byKey(const Key('guide-open-help')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-tour')), findsNothing);
    expect(find.byKey(const Key('help-search')), findsOneWidget);
  });

  testWidgets('help center replays the tour, and a guest has no replay entry', (WidgetTester tester) async {
    await tester.pumpWidget(MaterialApp(theme: buildN11Theme(), home: const HelpCenterScreen(app: HelpApp.food, role: HelpRole.customer)));
    await tester.pump();
    await tester.tap(find.byKey(const Key('help-replay-guide')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-tour')), findsOneWidget);
    await tester.tap(find.byKey(const Key('guide-skip')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-tour')), findsNothing);

    await tester.pumpWidget(MaterialApp(theme: buildN11Theme(), home: const HelpCenterScreen(app: HelpApp.food, role: HelpRole.guest)));
    await tester.pump();
    expect(find.byKey(const Key('help-replay-guide')), findsNothing);
  });

  testWidgets('every role has 4 to 5 steps and the robot paints', (WidgetTester tester) async {
    for (final HelpRole r in <HelpRole>[HelpRole.customer, HelpRole.shopOwner, HelpRole.shipper]) {
      expect(guideStepsFor(r).length, inInclusiveRange(4, 5));
    }
    expect(guideStepsFor(HelpRole.guest), isEmpty);
    await tester.pumpWidget(const MaterialApp(home: GuideRobot()));
    expect(find.byType(GuideRobot), findsOneWidget);
  });
}
