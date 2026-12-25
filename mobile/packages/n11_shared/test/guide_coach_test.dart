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

Identity _id({String role = 'CUSTOMER'}) => Identity(
      userId: 'u1',
      phoneNormalized: '0901234567',
      availableRoles: <String>[role],
      activeRole: role,
      profile: const Profile(fullName: 'A', version: 1),
      customerAccess: true,
      onboardingRequired: false,
      roleSelectionRequired: false,
      sessionExpiresAt: null,
      driverOnboarding: 'NOT_STARTED',
    );

class _Counts {
  int area = 0;
  int shop = 0;
  int dish = 0;
  int cartBar = 0;
  int cont = 0;
  int address = 0;
  int send = 0;
  bool continueEnabled = true;
  bool showDishBelow = false;
}

Widget _tapTarget(String id, String label, VoidCallback? onTap,
        {bool enabled = true}) =>
    GuideAnchor(
      id: id,
      enabled: enabled,
      child: ElevatedButton(
          key: Key('t-$id'), onPressed: onTap, child: Text(label)),
    );

class _Harness extends StatelessWidget {
  const _Harness(this.counts);

  final _Counts counts;

  @override
  Widget build(BuildContext context) => _home(context);

  Widget _home(BuildContext context) => Scaffold(
        body: ListView(children: <Widget>[
          _tapTarget('home-area', 'Khu vực', () => counts.area++),
          if (counts.showDishBelow) const SizedBox(height: 700),
          _tapTarget('shop-card', 'Quán', () {
            counts.shop++;
            Navigator.of(context).push(MaterialPageRoute<void>(builder: _shop));
          }),
        ]),
      );

  Widget _shop(BuildContext context) => Scaffold(
        body: Column(children: <Widget>[
          _tapTarget('dish-add', 'Thêm', () => counts.dish++),
          _tapTarget('cart-bar', 'Giỏ', () {
            counts.cartBar++;
            Navigator.of(context).push(MaterialPageRoute<void>(builder: _cart));
          }),
        ]),
      );

  Widget _cart(BuildContext context) => Scaffold(
        body: Column(children: <Widget>[
          _tapTarget('cart-continue', 'Tiếp tục', () {
            counts.cont++;
            Navigator.of(context)
                .push(MaterialPageRoute<void>(builder: _checkout));
          }, enabled: counts.continueEnabled),
        ]),
      );

  Widget _checkout(BuildContext context) => Scaffold(
        body: Column(children: <Widget>[
          GuideAnchor(
              id: 'checkout-address',
              child: Container(
                  key: const Key('addr'),
                  height: 60,
                  color: Colors.grey,
                  child: const Text('Địa chỉ'))),
          GuideAnchor(
              id: 'checkout-summary',
              child: Container(
                  key: const Key('sum'),
                  height: 60,
                  color: Colors.grey,
                  child: const Text('Tổng'))),
          _tapTarget('checkout-send', 'Gửi đơn', () {
            counts.send++;
            Navigator.of(context)
                .pushReplacement(MaterialPageRoute<void>(builder: _sent));
          }),
        ]),
      );

  Widget _sent(BuildContext context) => const Scaffold(
        body: GuideAnchor(
            id: 'order-sent', child: Text('Đã gửi đơn', key: Key('sent'))),
      );
}

Widget _app(
    _FakeSession session, MemoryGuideProgressStore store, _Counts counts,
    {HelpApp app = HelpApp.food,
    double textScale = 1,
    double keyboard = 0,
    GuidePopupObserver? popups}) {
  return MaterialApp(
    theme: buildN11Theme(),
    navigatorObservers: <NavigatorObserver>[if (popups != null) popups],
    builder: (BuildContext context, Widget? child) => MediaQuery(
      data: MediaQuery.of(context).copyWith(
        textScaler: TextScaler.linear(textScale),
        disableAnimations: true,
        viewInsets: EdgeInsets.only(bottom: keyboard),
      ),
      child: FirstRunGuideHost(
        session: session,
        app: app,
        store: store,
        popups: popups,
        child: child!,
      ),
    ),
    home: _Harness(counts),
  );
}

String _stepText(WidgetTester tester) =>
    tester.widget<Text>(find.byKey(const Key('guide-text'))).data!;

void main() {
  const String key = 'n11.guide.v2.food';

  testWidgets('guest sees step 1 on the real home screen with a skip button',
      (WidgetTester tester) async {
    final _Counts counts = _Counts();
    await tester.pumpWidget(_app(_FakeSession(SessionStatus.guest, null),
        MemoryGuideProgressStore(), counts));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-coach')), findsOneWidget);
    expect(_stepText(tester), contains('robot 11Food'));
    expect(find.text('Bước 1 trên 8'), findsOneWidget);
    expect(find.byKey(const Key('guide-skip')), findsOneWidget);
    expect(find.byKey(const Key('guide-next')), findsNothing);
    expect(find.byKey(const Key('guide-hand')), findsOneWidget);
  });

  testWidgets(
      'tapping the lit hole presses the real button once and moves to the next step',
      (WidgetTester tester) async {
    final _Counts counts = _Counts();
    final MemoryGuideProgressStore store = MemoryGuideProgressStore();
    await tester.pumpWidget(
        _app(_FakeSession(SessionStatus.guest, null), store, counts));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('t-home-area')));
    await tester.pumpAndSettle();
    expect(counts.area, 1);
    expect(_stepText(tester), contains('bấm vào một quán'));
    expect(store.values[key], 1);
  });

  testWidgets('the dim area does not let taps through',
      (WidgetTester tester) async {
    final _Counts counts = _Counts();
    await tester.pumpWidget(_app(_FakeSession(SessionStatus.guest, null),
        MemoryGuideProgressStore(), counts));
    await tester.pumpAndSettle();
    await tester.tapAt(const Offset(400, 300));
    await tester.pumpAndSettle();
    expect(counts.shop, 0);
    expect(find.byKey(const Key('guide-coach')), findsOneWidget);
  });

  testWidgets(
      'walks the whole order flow; robot never sends by itself and ends with the closing line',
      (WidgetTester tester) async {
    final _Counts counts = _Counts();
    final MemoryGuideProgressStore store = MemoryGuideProgressStore();
    await tester.pumpWidget(
        _app(_FakeSession(SessionStatus.signedIn, _id()), store, counts));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('t-home-area')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('t-shop-card')));
    await tester.pumpAndSettle();
    expect(_stepText(tester), contains('thêm vào giỏ'));
    await tester.tap(find.byKey(const Key('t-dish-add')));
    await tester.pumpAndSettle();
    expect(counts.dish, 1);
    await tester.tap(find.byKey(const Key('t-cart-bar')));
    await tester.pumpAndSettle();
    expect(_stepText(tester), contains('đi tiếp'));
    await tester.tap(find.byKey(const Key('t-cart-continue')));
    await tester.pumpAndSettle();
    expect(_stepText(tester), contains('nơi giao'));
    expect(find.byKey(const Key('guide-hand')), findsNothing);
    expect(find.byKey(const Key('guide-next')), findsOneWidget);
    await tester.tap(find.byKey(const Key('guide-next')));
    await tester.pumpAndSettle();
    expect(_stepText(tester), contains('phí giao'));
    await tester.tap(find.byKey(const Key('guide-next')));
    await tester.pumpAndSettle();
    expect(_stepText(tester), contains('gửi đơn'));
    expect(counts.send, 0);
    await tester.tap(find.byKey(const Key('t-checkout-send')));
    await tester.pumpAndSettle();
    expect(counts.send, 1);
    expect(_stepText(tester), contains('Đơn đã gửi tới quán'));
    expect(find.textContaining('Bước'), findsNothing);
    expect(find.byKey(const Key('guide-skip')), findsNothing);
    expect(find.text('Tiếp nhé'), findsNothing);
    expect(find.text('Xong'), findsOneWidget);
    await tester.tap(find.byKey(const Key('guide-next')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-coach')), findsNothing);
    expect(store.values[key], 9);
  });

  testWidgets('no coach when the screen of the step is not on show',
      (WidgetTester tester) async {
    final _Counts counts = _Counts();
    final MemoryGuideProgressStore store =
        MemoryGuideProgressStore(values: <String, int>{key: 5});
    await tester.pumpWidget(
        _app(_FakeSession(SessionStatus.guest, null), store, counts));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-coach')), findsNothing);
  });

  testWidgets('skip turns the guide off for good, across restarts',
      (WidgetTester tester) async {
    final _Counts counts = _Counts();
    final MemoryGuideProgressStore store = MemoryGuideProgressStore();
    final _FakeSession session = _FakeSession(SessionStatus.guest, null);
    await tester.pumpWidget(_app(session, store, counts));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('guide-skip')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-coach')), findsNothing);
    expect(store.values[key], 9);
    await tester.pumpWidget(const SizedBox());
    await tester.pumpWidget(_app(session, store, counts));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-coach')), findsNothing);
  });

  testWidgets('leaving halfway resumes from the saved step',
      (WidgetTester tester) async {
    final _Counts counts = _Counts();
    final MemoryGuideProgressStore store =
        MemoryGuideProgressStore(values: <String, int>{key: 1});
    await tester.pumpWidget(
        _app(_FakeSession(SessionStatus.guest, null), store, counts));
    await tester.pumpAndSettle();
    expect(_stepText(tester), contains('bấm vào một quán'));
  });

  testWidgets('steps seen as a guest are not shown again after signing in',
      (WidgetTester tester) async {
    final _Counts counts = _Counts();
    final MemoryGuideProgressStore store = MemoryGuideProgressStore();
    final _FakeSession session = _FakeSession(SessionStatus.guest, null);
    await tester.pumpWidget(_app(session, store, counts));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('t-home-area')));
    await tester.pumpAndSettle();
    session.set(SessionStatus.signedIn, _id());
    await tester.pumpAndSettle();
    expect(_stepText(tester), contains('bấm vào một quán'));
    expect(find.textContaining('robot 11Food'), findsNothing);
  });

  testWidgets('shop owner, shipper app and a failing store show nothing',
      (WidgetTester tester) async {
    final _Counts counts = _Counts();
    await tester.pumpWidget(_app(
        _FakeSession(SessionStatus.signedIn, _id(role: 'SHOP_OWNER')),
        MemoryGuideProgressStore(),
        counts));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-coach')), findsNothing);
    await tester.pumpWidget(const SizedBox());
    await tester.pumpWidget(_app(_FakeSession(SessionStatus.guest, null),
        MemoryGuideProgressStore(), counts,
        app: HelpApp.ship));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-coach')), findsNothing);
    await tester.pumpWidget(const SizedBox());
    await tester.pumpWidget(_app(_FakeSession(SessionStatus.guest, null),
        MemoryGuideProgressStore(failing: true), counts));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-coach')), findsNothing);
  });

  testWidgets('a disabled button is skipped and never traps the user',
      (WidgetTester tester) async {
    final _Counts counts = _Counts()..continueEnabled = false;
    final MemoryGuideProgressStore store =
        MemoryGuideProgressStore(values: <String, int>{key: 4});
    await tester.pumpWidget(
        _app(_FakeSession(SessionStatus.guest, null), store, counts));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('t-shop-card')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('t-cart-bar')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-coach')), findsNothing);
    await tester.tap(find.byKey(const Key('t-cart-continue')),
        warnIfMissed: false);
    await tester.pumpAndSettle();
    expect(counts.cont, 1);
    expect(_stepText(tester), contains('nơi giao'));
  });

  testWidgets('missing anchors show nothing and the app stays usable',
      (WidgetTester tester) async {
    final MemoryGuideProgressStore store =
        MemoryGuideProgressStore(values: <String, int>{key: 2});
    await tester.pumpWidget(
        _app(_FakeSession(SessionStatus.guest, null), store, _Counts()));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-coach')), findsNothing);
    await tester.tap(find.byKey(const Key('t-home-area')));
    expect(tester.takeException(), isNull);
  });

  testWidgets('hides while a dialog is open and returns after it closes',
      (WidgetTester tester) async {
    final _Counts counts = _Counts();
    await tester.pumpWidget(_app(_FakeSession(SessionStatus.guest, null),
        MemoryGuideProgressStore(), counts));
    await tester.pumpAndSettle();
    final BuildContext ctx =
        tester.element(find.byKey(const Key('t-home-area')));
    showDialog<void>(
        context: ctx,
        useRootNavigator: false,
        builder: (_) => const AlertDialog(content: Text('hộp thoại')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-coach')), findsNothing);
    Navigator.of(ctx).pop();
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-coach')), findsOneWidget);
  });

  testWidgets('hides while the keyboard is open', (WidgetTester tester) async {
    final _Counts counts = _Counts();
    final _FakeSession session = _FakeSession(SessionStatus.guest, null);
    final MemoryGuideProgressStore store = MemoryGuideProgressStore();
    await tester.pumpWidget(_app(session, store, counts, keyboard: 300));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-coach')), findsNothing);
    await tester.pumpWidget(_app(session, store, counts));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-coach')), findsOneWidget);
  });

  testWidgets('scrolls an off-screen target into view',
      (WidgetTester tester) async {
    final _Counts counts = _Counts()..showDishBelow = true;
    final MemoryGuideProgressStore store =
        MemoryGuideProgressStore(values: <String, int>{key: 1});
    await tester.pumpWidget(
        _app(_FakeSession(SessionStatus.guest, null), store, counts));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-coach')), findsOneWidget);
    expect(_stepText(tester), contains('bấm vào một quán'));
  });

  testWidgets(
      'small screen with large text does not overflow and keeps skip reachable',
      (WidgetTester tester) async {
    tester.view.physicalSize = const Size(320, 480);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final _Counts counts = _Counts();
    await tester.pumpWidget(_app(_FakeSession(SessionStatus.guest, null),
        MemoryGuideProgressStore(), counts,
        textScale: 2));
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    expect(find.byKey(const Key('guide-skip')), findsOneWidget);
    await tester.tap(find.byKey(const Key('guide-skip')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-coach')), findsNothing);
  });

  testWidgets('rotation keeps the coach on the target',
      (WidgetTester tester) async {
    final _Counts counts = _Counts();
    await tester.pumpWidget(_app(_FakeSession(SessionStatus.guest, null),
        MemoryGuideProgressStore(), counts));
    await tester.pumpAndSettle();
    tester.view.physicalSize = const Size(844, 390);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    await tester.tap(find.byKey(const Key('t-home-area')));
    await tester.pumpAndSettle();
    expect(counts.area, 1);
  });

  testWidgets('restart clears progress and sends the app home',
      (WidgetTester tester) async {
    final _Counts counts = _Counts();
    final MemoryGuideProgressStore store =
        MemoryGuideProgressStore(values: <String, int>{key: 9});
    await tester.pumpWidget(
        _app(_FakeSession(SessionStatus.guest, null), store, counts));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('guide-coach')), findsNothing);
    final GuideController g = GuideScope.maybeOf(
        tester.element(find.byKey(const Key('t-home-area'))))!;
    int home = 0;
    g.onRestart = () => home++;
    g.restart();
    await tester.pumpAndSettle();
    expect(home, 1);
    expect(store.values[key], 0);
    expect(_stepText(tester), contains('robot 11Food'));
  });
}
