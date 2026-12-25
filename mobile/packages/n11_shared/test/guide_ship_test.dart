import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';

class _FakeSession extends ChangeNotifier implements SessionController {
  _FakeSession(this._status, this._driverOnboarding);

  SessionStatus _status;
  String _driverOnboarding;

  void set(SessionStatus status, String onboarding) {
    _status = status;
    _driverOnboarding = onboarding;
    notifyListeners();
  }

  @override
  SessionStatus get status => _status;

  @override
  Identity? get identity => _status != SessionStatus.signedIn
      ? null
      : Identity(
          userId: 'u1',
          phoneNormalized: '0901234567',
          availableRoles: const <String>['DRIVER'],
          activeRole: 'DRIVER',
          profile: const Profile(fullName: 'A', version: 1),
          customerAccess: false,
          onboardingRequired: false,
          roleSelectionRequired: false,
          sessionExpiresAt: null,
          driverOnboarding: _driverOnboarding,
        );

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Shared {
  int online = 0;
  int accept = 0;
  int pickup = 0;
  int complete = 0;
  int loginOpened = 0;
  bool onlineEnabled = true;
  bool offline = true;
  bool offers = true;
  bool hasOrder = false;
  bool detail = false;
  bool held = false;
  bool needsFee = false;
  late void Function() refresh;
}

class _Harness extends StatefulWidget {
  const _Harness(this.shared, this.session);

  final _Shared shared;
  final _FakeSession session;

  @override
  State<_Harness> createState() => _HarnessState();
}

class _HarnessState extends State<_Harness> {
  @override
  void initState() {
    super.initState();
    widget.shared.refresh = () => setState(() {});
  }

  @override
  Widget build(BuildContext context) {
    final _Shared s = widget.shared;
    final bool guest = widget.session.status == SessionStatus.guest;
    GuideScope.maybeOf(context)?.hold(shipIntroGroup, s.held);
    return Scaffold(
      body: s.detail
          ? Column(children: <Widget>[
              const Spacer(),
              if (!s.needsFee)
                GuideAnchor(
                    id: 'm07-pickup',
                    child: ElevatedButton(
                        key: const Key('t-pickup'),
                        onPressed: () => s.pickup++,
                        child: const Text('Đã nhận hàng'))),
              GuideAnchor(
                  id: 'm07-complete',
                  child: ElevatedButton(
                      key: const Key('t-complete'),
                      onPressed: () => s.complete++,
                      child: const Text('Giao thành công'))),
            ])
          : ListView(children: <Widget>[
              if (guest)
                GuideAnchor(
                    id: 'guest-login',
                    child: TextButton(
                        key: const Key('t-login'),
                        onPressed: () => s.loginOpened++,
                        child: const Text('Đăng nhập'))),
              GuideAnchor(
                  id: 'online-button',
                  enabled: s.onlineEnabled && s.offline,
                  child: ElevatedButton(
                      key: const Key('t-online'),
                      onPressed: () => s.online++,
                      child: const Text('Online'))),
              if (s.offers && !guest)
                GuideAnchor(
                    id: 'home-offers',
                    child: Container(
                        key: const Key('t-offers'),
                        height: 80,
                        color: Colors.grey)),
              if (s.hasOrder)
                GuideAnchor(
                    id: 'offer-accept',
                    child: ElevatedButton(
                        key: const Key('t-accept'),
                        onPressed: () => s.accept++,
                        child: const Text('Nhận đơn'))),
            ]),
      bottomNavigationBar: N11BottomNav(
        items: const <NavItem>[
          NavItem(id: 'home', label: 'Trang chủ', icon: Icons.home),
          NavItem(id: 'orders', label: 'Đơn hàng', icon: Icons.list),
          NavItem(id: 'income', label: 'Thu nhập', icon: Icons.bar_chart),
        ],
        activeIndex: 0,
        onSelect: (int _) {},
      ),
    );
  }
}

Widget _app(_FakeSession session, MemoryGuideProgressStore store, _Shared s,
    {double textScale = 1}) {
  return MaterialApp(
    theme: buildN11Theme(),
    builder: (BuildContext context, Widget? child) => MediaQuery(
      data: MediaQuery.of(context).copyWith(
        textScaler: TextScaler.linear(textScale),
        disableAnimations: true,
      ),
      child: FirstRunGuideHost(
        session: session,
        app: HelpApp.ship,
        store: store,
        child: child!,
      ),
    ),
    home: _Harness(s, session),
  );
}

String _text(WidgetTester t) =>
    t.widget<Text>(find.byKey(const Key('guide-text'))).data!;

void main() {
  const String keyA = 'n11.guide.v2.ship';
  const String keyB = 'n11.guide.v2.ship.g1';

  Future<void> boot(WidgetTester t, _FakeSession session,
      MemoryGuideProgressStore store, _Shared s,
      {double textScale = 1}) async {
    await t.pumpWidget(_app(session, store, s, textScale: textScale));
    await t.pumpAndSettle();
  }

  testWidgets('guest sees only the login step, unnumbered, with skip',
      (WidgetTester t) async {
    final _Shared s = _Shared();
    final MemoryGuideProgressStore store = MemoryGuideProgressStore();
    await boot(t, _FakeSession(SessionStatus.guest, 'NOT_STARTED'), store, s);
    expect(_text(t), contains('robot 11Ship'));
    expect(find.byKey(const Key('guide-step-count')), findsNothing);
    expect(find.byKey(const Key('guide-skip')), findsOneWidget);
    await t.tap(find.byKey(const Key('t-login')));
    await t.pumpAndSettle();
    expect(s.loginOpened, 1);
    expect(find.byKey(const Key('guide-coach')), findsNothing);
    expect(store.values[keyA], 1);
  });

  testWidgets('after login the guide continues from the online button',
      (WidgetTester t) async {
    final _Shared s = _Shared();
    final _FakeSession session = _FakeSession(SessionStatus.guest, 'NOT_STARTED');
    await boot(t, session, MemoryGuideProgressStore(), s);
    await t.tap(find.byKey(const Key('t-login')));
    await t.pumpAndSettle();
    session.set(SessionStatus.signedIn, 'ACTIVE');
    s.refresh();
    await t.pumpAndSettle();
    expect(_text(t), contains('bật online'));
    expect(find.text('Bước 1 trên 3'), findsOneWidget);
    expect(find.byKey(const Key('guide-next')), findsOneWidget);
    expect(find.byKey(const Key('guide-skip')), findsOneWidget);
  });

  testWidgets('signed-in shipper walks A2 to A5 and the guide never returns',
      (WidgetTester t) async {
    final _Shared s = _Shared();
    final MemoryGuideProgressStore store = MemoryGuideProgressStore();
    final _FakeSession session = _FakeSession(SessionStatus.signedIn, 'ACTIVE');
    await boot(t, session, store, s);
    expect(_text(t), contains('bật online'));
    await t.tap(find.byKey(const Key('t-online')));
    await t.pumpAndSettle();
    expect(s.online, 1);
    expect(_text(t), contains('Đơn gần bạn'));
    expect(find.text('Bước 2 trên 3'), findsOneWidget);
    await t.tap(find.byKey(const Key('guide-next')));
    await t.pumpAndSettle();
    expect(_text(t), contains('Đơn đang giao'));
    expect(find.text('Bước 3 trên 3'), findsOneWidget);
    await t.tap(find.byKey(const Key('guide-next')));
    await t.pumpAndSettle();
    expect(_text(t), contains('Tiền kiếm'));
    expect(find.byKey(const Key('guide-step-count')), findsNothing);
    expect(find.byKey(const Key('guide-skip')), findsNothing);
    await t.tap(find.byKey(const Key('guide-next')));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('guide-coach')), findsNothing);
    expect(store.values[keyA], 5);
    await t.pumpWidget(const SizedBox());
    await boot(t, session, store, _Shared());
    expect(find.byKey(const Key('guide-coach')), findsNothing);
  });

  testWidgets('online button disabled or already online is skipped',
      (WidgetTester t) async {
    final _Shared s = _Shared()..offline = false;
    await boot(t, _FakeSession(SessionStatus.signedIn, 'ACTIVE'),
        MemoryGuideProgressStore(), s);
    expect(_text(t), contains('Đơn gần bạn'));
    expect(find.text('Bước 1 trên 2'), findsOneWidget);
    await t.pumpWidget(const SizedBox());
    final _Shared blocked = _Shared()..onlineEnabled = false;
    await boot(t, _FakeSession(SessionStatus.signedIn, 'ACTIVE'),
        MemoryGuideProgressStore(), blocked);
    expect(_text(t), contains('Đơn gần bạn'));
  });

  testWidgets('a shipper who is not approved yet sees nothing',
      (WidgetTester t) async {
    await boot(t, _FakeSession(SessionStatus.signedIn, 'PENDING'),
        MemoryGuideProgressStore(), _Shared());
    expect(find.byKey(const Key('guide-coach')), findsNothing);
  });

  testWidgets('no intro group while the shipper already has a delivery',
      (WidgetTester t) async {
    final _Shared s = _Shared()..held = true;
    final MemoryGuideProgressStore store = MemoryGuideProgressStore();
    await boot(t, _FakeSession(SessionStatus.signedIn, 'ACTIVE'), store, s);
    expect(find.byKey(const Key('guide-coach')), findsNothing);
    s.held = false;
    s.refresh();
    await t.pumpAndSettle();
    expect(find.byKey(const Key('guide-coach')), findsOneWidget);
  });

  testWidgets('order group stays quiet without orders and is not lost',
      (WidgetTester t) async {
    final _Shared s = _Shared();
    final MemoryGuideProgressStore store =
        MemoryGuideProgressStore(values: <String, int>{keyA: 5});
    await boot(t, _FakeSession(SessionStatus.signedIn, 'ACTIVE'), store, s);
    expect(find.byKey(const Key('guide-coach')), findsNothing);
    expect(store.values[keyB], isNull);
    s.hasOrder = true;
    s.refresh();
    await t.pumpAndSettle();
    expect(_text(t), contains('Có đơn rồi'));
    expect(find.byKey(const Key('guide-step-count')), findsNothing);
    expect(find.byKey(const Key('guide-skip')), findsOneWidget);
  });

  testWidgets('tapping the accept hole accepts exactly once',
      (WidgetTester t) async {
    final _Shared s = _Shared()..hasOrder = true;
    final MemoryGuideProgressStore store =
        MemoryGuideProgressStore(values: <String, int>{keyA: 5});
    await boot(t, _FakeSession(SessionStatus.signedIn, 'ACTIVE'), store, s);
    await t.tap(find.byKey(const Key('t-accept')));
    await t.pumpAndSettle();
    expect(s.accept, 1);
    expect(store.values[keyB], 1);
    expect(find.byKey(const Key('guide-coach')), findsNothing);
  });

  testWidgets('pickup and complete steps never press the real buttons',
      (WidgetTester t) async {
    final _Shared s = _Shared()..detail = true;
    final MemoryGuideProgressStore store = MemoryGuideProgressStore(
        values: <String, int>{keyA: 5});
    await boot(t, _FakeSession(SessionStatus.signedIn, 'ACTIVE'), store, s);
    expect(_text(t), contains('cầm hàng'));
    expect(find.byKey(const Key('guide-hand')), findsNothing);
    expect(find.byKey(const Key('guide-step-count')), findsNothing);
    expect(find.byKey(const Key('guide-skip')), findsOneWidget);
    final Rect hole = t.getRect(find.byKey(const Key('t-pickup')));
    await t.tapAt(hole.center);
    await t.pumpAndSettle();
    expect(s.pickup, 0);
    expect(_text(t), contains('cầm hàng'));
    await t.tap(find.byKey(const Key('guide-next')));
    await t.pumpAndSettle();
    expect(_text(t), contains('Giao tận tay'));
    final Rect hole2 = t.getRect(find.byKey(const Key('t-complete')));
    await t.tapAt(hole2.center);
    await t.pumpAndSettle();
    expect(s.complete, 0);
    expect(find.byKey(const Key('guide-skip')), findsOneWidget);
    await t.tap(find.byKey(const Key('guide-next')));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('guide-coach')), findsNothing);
    expect(s.pickup + s.complete, 0);
    expect(store.values[keyB], 3);
  });

  testWidgets('pickup waits until the fee is confirmed and the button shows',
      (WidgetTester t) async {
    final _Shared s = _Shared()
      ..detail = true
      ..needsFee = true;
    final MemoryGuideProgressStore store =
        MemoryGuideProgressStore(values: <String, int>{keyA: 5});
    await boot(t, _FakeSession(SessionStatus.signedIn, 'ACTIVE'), store, s);
    expect(_text(t), contains('Giao tận tay'));
  });

  testWidgets('skip in one group turns off both groups',
      (WidgetTester t) async {
    final _Shared s = _Shared()..hasOrder = true;
    final MemoryGuideProgressStore store = MemoryGuideProgressStore();
    await boot(t, _FakeSession(SessionStatus.signedIn, 'ACTIVE'), store, s);
    expect(_text(t), contains('Có đơn rồi'));
    await t.tap(find.byKey(const Key('guide-skip')));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('guide-coach')), findsNothing);
    expect(store.values[keyA], 5);
    expect(store.values[keyB], 3);
    s.detail = true;
    s.refresh();
    await t.pumpAndSettle();
    expect(find.byKey(const Key('guide-coach')), findsNothing);
  });

  testWidgets('small screen with large text keeps skip reachable',
      (WidgetTester t) async {
    t.view.physicalSize = const Size(320, 568);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    final _Shared s = _Shared();
    await boot(t, _FakeSession(SessionStatus.signedIn, 'ACTIVE'),
        MemoryGuideProgressStore(), s,
        textScale: 2);
    expect(find.byKey(const Key('guide-skip')), findsOneWidget);
    expect(t.takeException(), isNull);
    final Rect skip = t.getRect(find.byKey(const Key('guide-skip')));
    expect(skip.bottom <= 568 && skip.top >= 0, isTrue);
  });
}
