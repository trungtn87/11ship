import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_shared/testing.dart';
import 'package:ship/ship_tabs.dart';
import 'package:ship/ship_wallet.dart';

// #295: the wallet is reachable only while the session is the live, signed-in one. Guest, logout, ended / revoked session and starting / unverified show no
// "Ví của tôi" anywhere (Tài khoản, Thu nhập, Trang chủ, notification target); a valid driver and a locked wallet-only driver keep it; a wallet left open
// closes at logout and the next account never sees the previous one's numbers, not even from a late answer.

const AppConfig config = AppConfig(apiBaseUrl: 'https://api.example.test', deviceEnvironment: 'fixture-env');
const String idA = '11111111-1111-4111-8111-111111111111';
const String idB = '22222222-2222-4222-8222-222222222222';

HealthTransport healthy() => (Uri uri, Duration t) async => RawHealthResponse(status: 200, body: uri.path == kLivePath ? '{"data":{"status":"ok"}}' : '{"data":{"status":"ready"}}');

Map<String, Object?> driverJson({String id = idA, bool locked = false, bool deletionLocked = false}) => <String, Object?>{
      ...identityJson(active: 'DRIVER'),
      'user_id': id,
      'available_roles': <String>['CUSTOMER', 'DRIVER'],
      'onboarding': <String, Object?>{'shop': 'NOT_STARTED', 'driver': 'ACTIVE'},
      if (locked) 'account_status': 'LOCKED',
      if (locked) 'limited_access': 'WALLET_ONLY',
      if (deletionLocked) 'deletion_locked': true,
    };

Map<String, Object?> walletJson(int balance) => <String, Object?>{
      'wallet': <String, Object?>{'provisioned': true, 'balance_vnd': balance, 'held_vnd': 0, 'available_vnd': balance},
      'limits': <String, Object?>{'topup_min_vnd': 100000, 'withdraw_min_vnd': 10000},
      'commission_vnd': 1000,
      'open_withdrawals': 0,
      'driver_status': 'ACTIVE',
      'limited_access': false,
    };

class Rig {
  Rig(this.api, this.session);
  late final updates = AppUpdateController(component: 'SHIP', installedVersionCode: 9, installedVersionName: '1.1.0',
      transport: api, platform: const MethodChannelUpdatePlatform());
  bool walletEnabled = true;
  final FakeApiTransport api;
  final SessionController session;

  /// The identity the server answers to the next login / me.
  Map<String, Object?> who = driverJson();

  Future<void> login() => session.login(phone: '0901234567', password: 'Correct-Horse-9');
}

Rig rig({FakeDeviceBridge? bridge}) {
  final FakeApiTransport api = FakeApiTransport();
  installAccountRoutes(api);
  final SessionController session = createSessionController(ClientApp.ship, config, transport: api, bridge: bridge ?? FakeDeviceBridge());
  final Rig r = Rig(api, session);
  api.routes['POST /v1/client-auth/login'] = (String m, String p, Map<String, String> h, String b) async =>
      json(200, <String, Object?>{'data': <String, Object?>{...r.who, 'access_token': 'fake-access-token-0123456789'}}, headers: <String, String>{'x-device-binding-id': '33333333-3333-4333-8333-333333333333', 'x-device-binding-generation': '1'});
  api.routes['GET /v1/client-auth/me'] = (String m, String p, Map<String, String> h, String b) async => json(200, <String, Object?>{'data': r.who});
  api.routes['GET /v1/driver/wallet'] = (String m, String p, Map<String, String> h, String b) async => json(200, <String, Object?>{'data': walletJson(150000)});
  api.routes['GET /v1/driver/wallet/transactions'] = (String m, String p, Map<String, String> h, String b) async => json(200, <String, Object?>{'data': <String, Object?>{'items': <Object?>[], 'next_cursor': null}});
  api.routes['GET /v1/app-updates/check?component=SHIP&version_code=9'] = (_, __, ___, ____) async =>
      json(200, {'data': {'update_available': false, 'wallet_ui_enabled': r.walletEnabled}});
  return r;
}

Future<void> boot(WidgetTester tester, Rig r, {bool start = true}) async {
  tester.view.physicalSize = const Size(1080, 2340);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  if (start) {
    await r.session.start();
  }
  await r.updates.check();
  await tester.pumpWidget(ListenableBuilder(
    listenable: r.session,
    builder: (BuildContext context, Widget? child) => N11App(updates: r.updates, navigationIdentity: r.session.identity?.userId, brand: shipBrand, tabs: buildShipTabs(r.session), config: config, transport: healthy(), pollInterval: Duration.zero),
  ));
  await tester.pump();
  await tester.pump();
}

Future<void> openTab(WidgetTester tester, String id) async {
  await tester.tap(find.byKey(Key('tab-$id')));
  await tester.pump();
  await tester.pump();
}

const Key accountEntry = Key('account-wallet-entry');
const Key incomeEntry = Key('wallet-entry');
const String homeButton = 'Ví tiền / Nạp tiền';

/// The entries the issue names: Tài khoản, Thu nhập and the Trang chủ button.
Future<({bool account, bool income, bool home})> entries(WidgetTester tester) async {
  await openTab(tester, 'home');
  final bool home = find.text(homeButton).evaluate().isNotEmpty;
  await openTab(tester, 'income');
  final bool income = find.byKey(incomeEntry).evaluate().isNotEmpty;
  await openTab(tester, 'account');
  final bool account = find.byKey(accountEntry).evaluate().isNotEmpty;
  return (account: account, income: income, home: home);
}

Future<void> loginAndSettle(WidgetTester tester, Rig r) async {
  await r.login();
  await tester.pump();
  await tester.pump();
}

void main() {
  testWidgets('ship account: no voucher-entry for guest or signedIn (OD-28)', (WidgetTester tester) async {
    final Rig r = rig();
    await boot(tester, r);
    await openTab(tester, 'account');
    expect(find.byKey(const Key('voucher-entry')), findsNothing);
    expect(find.text('Voucher của tôi'), findsNothing);
    await loginAndSettle(tester, r);
    expect(r.session.status, SessionStatus.signedIn);
    await openTab(tester, 'account');
    expect(find.byKey(const Key('open-logout')), findsOneWidget);
    expect(find.byKey(const Key('voucher-entry')), findsNothing);
    expect(find.text('Voucher của tôi'), findsNothing);
  });

  testWidgets('guest: no wallet entry anywhere', (WidgetTester tester) async {
    final Rig r = rig();
    await boot(tester, r);
    expect(r.session.status, SessionStatus.guest);
    final e = await entries(tester);
    expect((e.account, e.income, e.home), (false, false, false));
    expect(find.text('Ví tiền'), findsNothing);
    // #396: a guest sees neither the profile hub nor any wallet / financial action (#295).
    expect(find.byKey(const Key('account-profile-hub')), findsNothing);
    expect(find.text('Thông tin & Hồ sơ'), findsNothing);
    expect(find.text('Trao đổi nạp tiền'), findsNothing);
    expect(find.text('Dừng hoạt động / Rút tiền'), findsNothing);
  });

  testWidgets('starting (the token is still being read): no wallet entry', (WidgetTester tester) async {
    final Rig r = rig();
    await boot(tester, r, start: false);
    expect(r.session.status, SessionStatus.starting);
    final e = await entries(tester);
    expect((e.account, e.income, e.home), (false, false, false));
  });

  testWidgets('unverified (a token exists but the server cannot be asked): no wallet entry', (WidgetTester tester) async {
    final Rig r = rig(bridge: FakeDeviceBridge()..token = 'fake-access-token-0123456789');
    r.api.routes['GET /v1/client-auth/me'] = (String m, String p, Map<String, String> h, String b) async => apiError(503, 'SERVICE_UNAVAILABLE');
    await boot(tester, r);
    expect(r.session.status, SessionStatus.unverified);
    final e = await entries(tester);
    expect((e.account, e.income, e.home), (false, false, false));
  });

  testWidgets('wallet off locks account, income shortcut and notification targets', (tester) async {
    final r = rig()..walletEnabled = false;
    await boot(tester, r);
    await loginAndSettle(tester, r);
    for (final tab in [('income', incomeEntry), ('account', accountEntry)]) {
      await openTab(tester, tab.$1);
      final entry = find.byKey(tab.$2);
      await tester.ensureVisible(entry);
      expect(find.descendant(of: entry, matching: find.text('Sắp có')), findsOneWidget);
      await tester.tap(entry);
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('wallet-card')), findsNothing);
    }
    final flows = createFlows(ClientApp.ship, r.session, config, transport: r.api);
    final router = shipNotificationRouter(r.session, flows, ValueNotifier(false));
    final actions = ShellActions(goTab: (_) {}, openDiagnostics: () {});
    for (final target in [TargetType.walletTxn, TargetType.financeRequest]) {
      await router(tester.element(find.byKey(accountEntry)), null,
          OpenOutcome(kind: OpenKind.ok, target: NotificationTarget(type: target, id: idA), expired: false), actions);
      await tester.pump();
      expect(find.byKey(const Key('wallet-card')), findsNothing);
      expect(find.byType(FinanceRequestsScreen), findsNothing);
    }
    expect(r.api.to('GET', '/v1/driver/wallet'), isEmpty);
  });

  testWidgets('a valid driver sees the wallet in Tài khoản and Thu nhập', (WidgetTester tester) async {
    final Rig r = rig();
    await boot(tester, r);
    await loginAndSettle(tester, r);
    expect(r.session.status, SessionStatus.signedIn);
    final e = await entries(tester);
    expect(e.account, isTrue);
    expect(e.income, isTrue);
    expect(e.home, isFalse, reason: 'Home has no wallet button any more (#392)');
    // #396: Tài khoản has ONE profile entry and ONE wallet entry; the old separate rows are gone.
    expect(find.byKey(const Key('account-profile-hub')), findsOneWidget);
    expect(find.text('Ví của tôi'), findsNothing);
    expect(find.text('Trao đổi nạp tiền'), findsNothing);
    expect(find.text('Dừng hoạt động / Rút tiền'), findsNothing);
    expect(find.byKey(const Key('driver-entry')), findsNothing);
    // The wallet page holds the financial requests and stop / withdraw, both for a valid driver.
    await tester.ensureVisible(find.byKey(accountEntry));
    await tester.tap(find.byKey(accountEntry));
    await tester.pumpAndSettle();
    expect(find.text('Ví tiền'), findsWidgets);
    await tester.ensureVisible(find.byKey(const Key('wallet-requests-entry')));
    expect(find.byKey(const Key('wallet-requests-entry')), findsOneWidget);
    // This rig builds the tabs without the driver controller (flows), so the stop / withdraw row is not offered here: it needs a driver.
    expect(find.byKey(const Key('wallet-closure-entry')), findsNothing);
    Navigator.of(tester.element(find.byKey(const Key('wallet-card')))).pop();
    await tester.pumpAndSettle();
    // Thông tin & Hồ sơ holds the personal information and the shipper profile as two sections (no controller here: the profile is "not connected").
    await tester.ensureVisible(find.byKey(const Key('account-profile-hub')));
    await tester.tap(find.byKey(const Key('account-profile-hub')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('profile-personal-entry')), findsOneWidget);
    expect(find.byKey(const Key('profile-shipper-unavailable')), findsOneWidget);
    expect(find.byKey(const Key('shipper-profile-entry')), findsNothing);
  });

  testWidgets('turning the flag off while a top-up is open locks the wallet stack', (tester) async {
    final r = rig();
    await boot(tester, r);
    await loginAndSettle(tester, r);
    await openTab(tester, 'account');
    await tester.tap(find.byKey(accountEntry));
    await tester.pumpAndSettle();
    final topup = find.byKey(const Key('wallet-topup-button'));
    await tester.ensureVisible(topup);
    await tester.tap(topup);
    await tester.pumpAndSettle();
    expect(find.byType(TopupAmountScreen), findsOneWidget);
    r.walletEnabled = false;
    await r.updates.check(force: true);
    await tester.pumpAndSettle();
    expect(find.byType(TopupAmountScreen), findsNothing);
    expect(find.byType(WalletHomeScreen), findsNothing);
    expect(find.text('Sắp có'), findsOneWidget);
  });

  testWidgets('a locked wallet-only driver keeps the wallet entry', (WidgetTester tester) async {
    final Rig r = rig()..who = driverJson(locked: true);
    await boot(tester, r);
    await loginAndSettle(tester, r);
    expect(r.session.identity?.lockedWalletOnly, isTrue);
    final e = await entries(tester);
    expect(e.account, isTrue);
    expect(e.income, isTrue);
  });

  testWidgets('logout: the entries disappear at once and an open wallet closes', (WidgetTester tester) async {
    final Rig r = rig();
    await boot(tester, r);
    await loginAndSettle(tester, r);
    await openTab(tester, 'account');
    await tester.tap(find.byKey(accountEntry));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('wallet-card')), findsOneWidget);
    expect(find.textContaining('150.000'), findsWidgets);

    await r.session.logout();
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('wallet-card')), findsNothing);
    expect(find.textContaining('150.000'), findsNothing);
    final e = await entries(tester);
    expect((e.account, e.income, e.home), (false, false, false));
  });

  testWidgets('session ended by the server (401): an open wallet closes and the entries go', (WidgetTester tester) async {
    final Rig r = rig();
    await boot(tester, r);
    await loginAndSettle(tester, r);
    await openTab(tester, 'account');
    await tester.tap(find.byKey(accountEntry));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('wallet-card')), findsOneWidget);
    r.api.routes['GET /v1/driver/wallet'] = (String m, String p, Map<String, String> h, String b) async => apiError(401, 'UNAUTHENTICATED');
    await HttpWalletSource(session: r.session).wallet();
    await tester.pumpAndSettle();
    expect(r.session.status, SessionStatus.guest);
    expect(find.byKey(const Key('wallet-card')), findsNothing);
    final e = await entries(tester);
    expect((e.account, e.income, e.home), (false, false, false));
  });

  testWidgets('A logs out, B logs in: B never sees A\'s balance, not even from A\'s late answer', (WidgetTester tester) async {
    final Rig r = rig();
    await boot(tester, r);
    await loginAndSettle(tester, r);
    final Completer<ApiResponse> lateAnswer = Completer<ApiResponse>();
    r.api.routes['GET /v1/driver/wallet'] = (String m, String p, Map<String, String> h, String b) => lateAnswer.future;
    await openTab(tester, 'account');
    await tester.tap(find.byKey(accountEntry));
    await tester.pump();
    await tester.pump();
    expect(find.byKey(const Key('wallet-card')), findsNothing, reason: 'A\'s answer has not arrived');

    await r.session.logout();
    await tester.pumpAndSettle();
    r.who = driverJson(id: idB);
    r.api.routes['GET /v1/driver/wallet'] = (String m, String p, Map<String, String> h, String b) async => json(200, <String, Object?>{'data': walletJson(7000)});
    await loginAndSettle(tester, r);
    expect(r.session.identity?.userId, idB);

    lateAnswer.complete(json(200, <String, Object?>{'data': walletJson(150000)}));
    await tester.pumpAndSettle();
    expect(find.textContaining('150.000'), findsNothing);
    expect(find.byKey(const Key('wallet-card')), findsNothing, reason: 'A\'s wallet screen is gone');

    await openTab(tester, 'account');
    await tester.tap(find.byKey(accountEntry));
    await tester.pumpAndSettle();
    expect(find.textContaining('7.000'), findsWidgets);
    expect(find.textContaining('150.000'), findsNothing);
  });

  testWidgets('a wallet notification opens the wallet only for a signed-in session', (WidgetTester tester) async {
    final Rig r = rig();
    await boot(tester, r);
    final AppFlows flows = createFlows(ClientApp.ship, r.session, config, transport: r.api);
    final NotificationRouter router = shipNotificationRouter(r.session, flows, ValueNotifier<bool>(false));
    const OpenOutcome wallet = OpenOutcome(kind: OpenKind.ok, target: NotificationTarget(type: TargetType.walletTxn), expired: false);
    final ShellActions actions = ShellActions(goTab: (String id) {}, openDiagnostics: () {});
    BuildContext context() => tester.element(find.byKey(const Key('tab-home')));

    await router(context(), null, wallet, actions);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('wallet-card')), findsNothing, reason: 'guest');

    await loginAndSettle(tester, r);
    unawaited(router(context(), null, wallet, actions));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('wallet-card')), findsOneWidget, reason: 'signed in');

    await r.session.logout();
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('wallet-card')), findsNothing);
    await router(context(), null, wallet, actions);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('wallet-card')), findsNothing, reason: 'after logout');
  });

  // HIGH-1 / HIGH-2: the profile / activity routes and the withdrawal screen they push are not walletHomeRoute; they take the WalletSource directly.
  // The guard checks the epoch the source was CREATED under, fixed before the route exists, not the one seen at the first build.
  Future<void> pushWithdraw(WidgetTester tester, Route<void> route) async {
    unawaited(Navigator.of(tester.element(find.byKey(const Key('tab-home')))).push(route));
    await tester.pump();
    await tester.pump();
  }

  Route<void> withdrawRoute(SessionController session) => driverWalletRoute(session, (WalletSource wallet) => WithdrawScreen(source: wallet, closing: true));

  testWidgets('withdrawal route (driver activity): logout closes it and nothing of A stays', (WidgetTester tester) async {
    final Rig r = rig();
    await boot(tester, r);
    await loginAndSettle(tester, r);
    await pushWithdraw(tester, withdrawRoute(r.session));
    expect(find.byType(WithdrawScreen), findsOneWidget);
    await r.session.logout();
    await tester.pump();
    expect(find.byType(WithdrawScreen), findsNothing, reason: 'not even for the frame of the logout');
    await tester.pumpAndSettle();
    expect(find.byType(WithdrawScreen), findsNothing);
  });

  testWidgets('withdrawal route: a 401 closes it', (WidgetTester tester) async {
    final Rig r = rig();
    await boot(tester, r);
    await loginAndSettle(tester, r);
    await pushWithdraw(tester, withdrawRoute(r.session));
    expect(find.byType(WithdrawScreen), findsOneWidget);
    r.api.routes['GET /v1/driver/wallet'] = (String m, String p, Map<String, String> h, String b) async => apiError(401, 'UNAUTHENTICATED');
    await HttpWalletSource(session: r.session).wallet();
    await tester.pumpAndSettle();
    expect(r.session.status, SessionStatus.guest);
    expect(find.byType(WithdrawScreen), findsNothing);
  });

  testWidgets('withdrawal route: A -> B between creating the route and its first build is refused', (WidgetTester tester) async {
    final Rig r = rig();
    await boot(tester, r);
    await loginAndSettle(tester, r);
    final Route<void> routeOfA = withdrawRoute(r.session); // the source of A is created here
    await r.session.logout();
    await tester.pumpAndSettle();
    r.who = driverJson(id: idB);
    await loginAndSettle(tester, r);
    expect(r.session.identity?.userId, idB);
    await pushWithdraw(tester, routeOfA);
    expect(find.byType(WithdrawScreen), findsNothing, reason: 'B is signed in, but this route holds the source of A');
    await tester.pumpAndSettle();
    expect(find.byType(WithdrawScreen), findsNothing);
    await pushWithdraw(tester, withdrawRoute(r.session));
    expect(find.byType(WithdrawScreen), findsOneWidget, reason: 'a route created under B works');
  });

  testWidgets('a locked wallet-only driver (OD-31) still reaches the withdrawal screen', (WidgetTester tester) async {
    final Rig r = rig();
    r.who = driverJson(locked: true);
    await boot(tester, r);
    await loginAndSettle(tester, r);
    expect(r.session.status, SessionStatus.signedIn);
    await pushWithdraw(tester, withdrawRoute(r.session));
    expect(find.byType(WithdrawScreen), findsOneWidget);
  });

  // OD-31: the locked-account banner says the deletion sentence only for a deletion lock; any other lock (or an older server without the flag) keeps the general one.
  const String deletionSentence = 'Tài khoản đang trong quá trình xóa. Bạn chỉ có thể rút toàn bộ số dư ví; sau đó tài khoản sẽ được đóng.';
  const String generalLockSentence = 'Bạn không nhận đơn mới và không dùng các chức năng giao hàng.';

  Future<Rig> lockedRig(WidgetTester tester, Map<String, Object?> who) async {
    final Rig r = rig()..who = who;
    await boot(tester, r);
    await loginAndSettle(tester, r);
    expect(r.session.identity?.lockedWalletOnly, isTrue);
    await openTab(tester, 'account');
    return r;
  }

  testWidgets('OD-31: a driver locked for a deletion request sees the deletion sentence, and still reaches the wallet and the withdrawal screen', (WidgetTester tester) async {
    final Rig r = await lockedRig(tester, driverJson(locked: true, deletionLocked: true));
    expect(r.session.identity?.deletionLocked, isTrue);
    expect(find.byKey(const Key('locked-wallet-only')), findsOneWidget);
    expect(find.text(deletionSentence), findsOneWidget);
    expect(find.textContaining(generalLockSentence), findsNothing);
    r.api.routes['GET /v1/driver/wallet'] = (String m, String p, Map<String, String> h, String b) async => json(200, <String, Object?>{
          'data': <String, Object?>{...walletJson(50000), 'driver_status': 'ACTIVE', 'limited_access': true, 'withdrawal_allowed': true},
        });
    await tester.tap(find.byKey(accountEntry));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('wallet-card')), findsOneWidget);
    await tester.tap(find.byKey(const Key('wallet-withdrawal-shortcut')));
    await tester.pumpAndSettle();
    expect(find.byType(WithdrawScreen), findsOneWidget);
    expect(find.byKey(const Key('withdraw-submit')), findsOneWidget);
  });

  testWidgets('OD-31: a driver locked for another reason (no deletion_locked) keeps the general sentence, and still reaches the wallet and the withdrawal screen', (WidgetTester tester) async {
    final Rig r = await lockedRig(tester, driverJson(locked: true));
    expect(r.session.identity?.deletionLocked, isFalse);
    expect(find.byKey(const Key('locked-wallet-only')), findsOneWidget);
    expect(find.textContaining(generalLockSentence), findsOneWidget);
    expect(find.text(deletionSentence), findsNothing);
    await pushWithdraw(tester, withdrawRoute(r.session));
    expect(find.byType(WithdrawScreen), findsOneWidget);
    Navigator.of(tester.element(find.byType(WithdrawScreen))).pop();
    await tester.pumpAndSettle();
    // The account list is longer now ("Thông tin & Hồ sơ" sits above the wallet row): scroll the row into view as a user would.
    await tester.ensureVisible(find.byKey(accountEntry));
    await tester.tap(find.byKey(accountEntry));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('wallet-card')), findsOneWidget);
  });

  testWidgets('OD-31: a stray deletion_locked on an identity that is not wallet-only is ignored: no locked banner at all', (WidgetTester tester) async {
    final Rig r = rig()..who = <String, Object?>{...driverJson(), 'deletion_locked': true};
    await boot(tester, r);
    await loginAndSettle(tester, r);
    await openTab(tester, 'account');
    expect(r.session.identity?.deletionLocked, isFalse);
    expect(find.byKey(const Key('locked-wallet-only')), findsNothing);
    expect(find.text(deletionSentence), findsNothing);
  });
}
