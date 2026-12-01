import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_shared/testing.dart';

const AppConfig _config = AppConfig(
  apiBaseUrl: 'https://api.example.test',
  deviceEnvironment: 'fixture-env',
);

class _Harness {
  _Harness(this.session, this.server);
  final SessionController session;
  final FakeShopServer server;
}

/// A signed-in 11Food account. [owner] = the server lists SHOP_OWNER (an approved shop).
Future<_Harness> _signIn(WidgetTester tester, {required bool owner}) async {
  tester.view.physicalSize = const Size(1080, 2340);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  final FakeApiTransport api = FakeApiTransport();
  installAccountRoutes(api);
  final FakeShopServer server = FakeShopServer(api);
  final SessionController session = createSessionController(ClientApp.food, _config, transport: api, bridge: FakeDeviceBridge());
  addTearDown(session.dispose);
  await session.start();
  await session.login(phone: '0901234567', password: 'Correct-Horse-9');
  if (owner) {
    server.owner = true;
    await session.refreshIdentity();
  }
  return _Harness(session, server);
}

Future<void> _mount(WidgetTester tester, SessionController session) async {
  await tester.pumpWidget(MaterialApp(
    theme: buildN11Theme(pageGradient: N11V5.homeGradient),
    home: Scaffold(
      body: AccountTab(
        session: session,
        brand: foodBrand,
        actions: ShellActions(goTab: (_) {}, openDiagnostics: () {}),
        entries: const <Widget>[],
      ),
    ),
  ));
  await tester.pumpAndSettle();
  expect(tester.takeException(), isNull);
}

Finder _segment(String label) => find.descendant(of: find.byKey(const Key('account-role-switch')), matching: find.text(label));

void main() {
  testWidgets('customer-only account: no role switch', (WidgetTester tester) async {
    final _Harness h = await _signIn(tester, owner: false);
    await _mount(tester, h.session);
    expect(find.byKey(const Key('account-role-switch')), findsNothing);
    expect(find.byKey(const Key('open-logout')), findsOneWidget);
  });

  testWidgets('shop owner: switch shows the active role and asks the server for the other one', (WidgetTester tester) async {
    final _Harness h = await _signIn(tester, owner: true);
    await _mount(tester, h.session);
    expect(find.byKey(const Key('account-role-switch')), findsOneWidget);
    SegmentedButton<String> control() => tester.widget<SegmentedButton<String>>(find.byKey(const Key('account-role-switch')));
    expect(control().selected, <String>{'CUSTOMER'});

    await tester.tap(_segment('Chủ quán'));
    await tester.pumpAndSettle();
    expect(h.server.contexts, <String>['SHOP_OWNER']);
    expect(h.session.identity!.activeRole, 'SHOP_OWNER');
    expect(control().selected, <String>{'SHOP_OWNER'});
    expect(find.byKey(const Key('account-role-error')), findsNothing);

    await tester.tap(_segment('Khách hàng'));
    await tester.pumpAndSettle();
    expect(h.server.contexts, <String>['SHOP_OWNER', 'CUSTOMER']);
    expect(h.session.identity!.activeRole, 'CUSTOMER');
    expect(control().selected, <String>{'CUSTOMER'});
  });

  testWidgets('a refused switch keeps the role and shows the failure', (WidgetTester tester) async {
    final _Harness h = await _signIn(tester, owner: true);
    // The identity still lists SHOP_OWNER, but the server now refuses the context (ROLE_NOT_AVAILABLE).
    h.server.owner = false;
    await _mount(tester, h.session);
    await tester.tap(_segment('Chủ quán'));
    await tester.pumpAndSettle();
    expect(h.server.contexts, <String>['SHOP_OWNER']);
    expect(h.session.identity!.activeRole, 'CUSTOMER');
    expect(find.byKey(const Key('account-role-error')), findsOneWidget);
    expect(find.byKey(const Key('account-role-busy')), findsNothing);
  });

  testWidgets('delete account comes before logout, and logout is the last row of the page', (WidgetTester tester) async {
    final _Harness h = await _signIn(tester, owner: true);
    await _mount(tester, h.session);
    final double deleteY = tester.getCenter(find.byKey(const Key('open-delete-account'))).dy;
    final double logoutY = tester.getCenter(find.byKey(const Key('open-logout'))).dy;
    expect(deleteY, lessThan(logoutY));
    await tester.ensureVisible(find.byKey(const Key('open-logout')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('open-logout')), findsOneWidget);
  });
}
