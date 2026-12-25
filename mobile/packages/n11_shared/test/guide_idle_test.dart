import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';

class _Session extends ChangeNotifier implements SessionController {
  @override
  SessionStatus get status => SessionStatus.signedIn;

  @override
  Identity? get identity => const Identity(
        userId: 'u1',
        phoneNormalized: '0901234567',
        availableRoles: <String>['DRIVER'],
        activeRole: 'DRIVER',
        profile: Profile(fullName: 'A', version: 1),
        customerAccess: false,
        onboardingRequired: false,
        roleSelectionRequired: false,
        sessionExpiresAt: null,
        driverOnboarding: 'ACTIVE',
      );

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _State {
  bool hasOrder = false;
  late void Function() refresh;
}

class _Home extends StatefulWidget {
  const _Home(this.state);

  final _State state;

  @override
  State<_Home> createState() => _HomeState();
}

class _HomeState extends State<_Home> {
  @override
  void initState() {
    super.initState();
    widget.state.refresh = () => setState(() {});
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        body: ListView(children: <Widget>[
          GuideAnchor(
              id: 'online-button',
              child: ElevatedButton(
                  key: const Key('t-online'),
                  onPressed: () {},
                  child: const Text('Online'))),
          if (widget.state.hasOrder)
            GuideAnchor(
                id: 'offer-accept',
                child: ElevatedButton(
                    key: const Key('t-accept'),
                    onPressed: () {},
                    child: const Text('Nhận đơn'))),
          TextButton(
              key: const Key('t-open'),
              onPressed: () => Navigator.of(context).push(
                  MaterialPageRoute<void>(builder: (_) => const _Detail())),
              child: const Text('Chi tiết')),
        ]),
      );
}

class _Detail extends StatelessWidget {
  const _Detail();

  @override
  Widget build(BuildContext context) => Scaffold(
        body: Column(children: <Widget>[
          const Spacer(),
          GuideAnchor(
              id: 'm07-pickup',
              child:
                  ElevatedButton(onPressed: () {}, child: const Text('Nhận'))),
          GuideAnchor(
              id: 'm07-complete',
              child:
                  ElevatedButton(onPressed: () {}, child: const Text('Giao'))),
        ]),
      );
}

Widget _app(MemoryGuideProgressStore store, _State state) => MaterialApp(
      theme: buildN11Theme(),
      builder: (BuildContext context, Widget? child) => MediaQuery(
        data: MediaQuery.of(context).copyWith(disableAnimations: true),
        child: FirstRunGuideHost(
          session: _Session(),
          app: HelpApp.ship,
          store: store,
          child: child!,
        ),
      ),
      home: _Home(state),
    );

String _text(WidgetTester t) =>
    t.widget<Text>(find.byKey(const Key('guide-text'))).data!;

void main() {
  const String keyA = 'n11.guide.v2.ship';
  const String keyB = 'n11.guide.v2.ship.g1';

  testWidgets('finished guide leaves no frame and no timer',
      (WidgetTester t) async {
    final MemoryGuideProgressStore store =
        MemoryGuideProgressStore(values: <String, int>{keyA: 5, keyB: 3});
    await t.pumpWidget(_app(store, _State()));
    await t.pumpAndSettle();
    await t.pump(const Duration(seconds: 5));
    expect(find.byKey(const Key('guide-coach')), findsNothing);
    expect(t.binding.hasScheduledFrame, isFalse);
  });

  testWidgets('skipped guide leaves no frame and no timer',
      (WidgetTester t) async {
    final MemoryGuideProgressStore store = MemoryGuideProgressStore();
    await t.pumpWidget(_app(store, _State()));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('guide-skip')));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('guide-coach')), findsNothing);
    expect(t.binding.hasScheduledFrame, isFalse);
    await t.pump(const Duration(seconds: 5));
    expect(t.binding.hasScheduledFrame, isFalse);
  });

  testWidgets('waiting for the first order stops polling after a short window',
      (WidgetTester t) async {
    final MemoryGuideProgressStore store =
        MemoryGuideProgressStore(values: <String, int>{keyA: 5});
    await t.pumpWidget(_app(store, _State()));
    await t.pumpAndSettle();
    await t.pump(const Duration(seconds: 5));
    expect(find.byKey(const Key('guide-coach')), findsNothing);
    expect(t.binding.hasScheduledFrame, isFalse);
    await t.pump(const Duration(seconds: 5));
    expect(t.binding.hasScheduledFrame, isFalse);
  });

  testWidgets('an order that arrives after a minute still gets its step',
      (WidgetTester t) async {
    final _State state = _State();
    final MemoryGuideProgressStore store =
        MemoryGuideProgressStore(values: <String, int>{keyA: 5});
    await t.pumpWidget(_app(store, state));
    await t.pumpAndSettle();
    await t.pump(const Duration(minutes: 1));
    expect(t.binding.hasScheduledFrame, isFalse);
    state.hasOrder = true;
    state.refresh();
    await t.pumpAndSettle();
    expect(_text(t), contains('Có đơn rồi'));
  });

  testWidgets('steps on a screen that slides in still show up',
      (WidgetTester t) async {
    final MemoryGuideProgressStore store =
        MemoryGuideProgressStore(values: <String, int>{keyA: 5, keyB: 1});
    await t.pumpWidget(_app(store, _State()));
    await t.pumpAndSettle();
    await t.pump(const Duration(seconds: 10));
    await t.tap(find.byKey(const Key('t-open')));
    await t.pump();
    await t.pump(const Duration(milliseconds: 100));
    await t.pumpAndSettle();
    expect(_text(t), contains('cầm hàng'));
    await t.tap(find.byKey(const Key('guide-next')));
    await t.pumpAndSettle();
    expect(_text(t), contains('Giao tận tay'));
    await t.tap(find.byKey(const Key('guide-next')));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('guide-coach')), findsNothing);
    expect(t.binding.hasScheduledFrame, isFalse);
  });
}
