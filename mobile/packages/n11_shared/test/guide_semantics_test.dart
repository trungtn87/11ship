import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';

class _Session extends ChangeNotifier implements SessionController {
  _Session(this.guest);

  final bool guest;

  @override
  SessionStatus get status =>
      guest ? SessionStatus.guest : SessionStatus.signedIn;

  @override
  Identity? get identity => guest
      ? null
      : const Identity(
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

Widget _app(bool guest) => MaterialApp(
      theme: buildN11Theme(),
      builder: (BuildContext context, Widget? child) => MediaQuery(
        data: MediaQuery.of(context).copyWith(disableAnimations: true),
        child: FirstRunGuideHost(
          session: _Session(guest),
          app: HelpApp.ship,
          store: MemoryGuideProgressStore(),
          child: child!,
        ),
      ),
      home: Scaffold(
        body: ListView(children: <Widget>[
          GuideAnchor(
              id: guest ? 'guest-login' : 'online-button',
              child: ElevatedButton(onPressed: () {}, child: const Text('Go'))),
        ]),
      ),
    );

class _Found {
  _Found(this.node, this.rect);

  final SemanticsNode node;
  final Rect rect;
}

void _walk(SemanticsNode node, Matrix4 parent, String label, List<_Found> out) {
  final Matrix4 m = parent.clone();
  if (node.transform != null) {
    m.multiply(node.transform!);
  }
  if (node.label.contains(label)) {
    out.add(_Found(node, MatrixUtils.transformRect(m, node.rect)));
  }
  node.visitChildren((SemanticsNode c) {
    _walk(c, m, label, out);
    return true;
  });
}

List<_Found> _nodes(WidgetTester t, String label) {
  final List<_Found> out = <_Found>[];
  _walk(
      t
          .renderObject(find.byType(Scaffold))
          .owner!
          .semanticsOwner!
          .rootSemanticsNode!,
      Matrix4.identity(),
      label,
      out);
  return out;
}

void _expectButton(WidgetTester t, String label, String key) {
  final List<_Found> hits = _nodes(t, label);
  expect(hits, hasLength(1), reason: label);
  final _Found hit = hits.single;
  final Size screen = t.view.physicalSize / t.view.devicePixelRatio;
  final double dpr = t.view.devicePixelRatio;
  final Rect button = t.getRect(find.byKey(Key(key)));
  final Rect rect = Rect.fromLTRB(hit.rect.left / dpr, hit.rect.top / dpr,
      hit.rect.right / dpr, hit.rect.bottom / dpr);
  final SemanticsData data = hit.node.getSemanticsData();
  expect(data.flagsCollection.isButton, isTrue, reason: '$label button');
  expect(data.hasAction(SemanticsAction.tap), isTrue, reason: '$label tap');
  expect(rect.width * rect.height < screen.width * screen.height * 0.25, isTrue,
      reason: '$label must not cover the screen: $rect');
  expect((rect.center - button.center).distance < 2, isTrue,
      reason: '$label $rect vs $button');
}

void main() {
  testWidgets('single-button step: Bỏ qua is its own button node',
      (WidgetTester t) async {
    final SemanticsHandle h = t.ensureSemantics();
    await t.pumpWidget(_app(true));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('guide-next')), findsNothing);
    _expectButton(t, 'Bỏ qua', 'guide-skip');
    h.dispose();
  });

  testWidgets('two-button step: Tiếp nhé and Bỏ qua are separate button nodes',
      (WidgetTester t) async {
    final SemanticsHandle h = t.ensureSemantics();
    await t.pumpWidget(_app(false));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('guide-next')), findsOneWidget);
    _expectButton(t, 'Tiếp nhé', 'guide-next');
    _expectButton(t, 'Bỏ qua', 'guide-skip');
    h.dispose();
  });
}
