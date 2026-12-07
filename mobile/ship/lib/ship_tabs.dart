import 'package:flutter/material.dart';
import 'package:n11_shared/n11_shared.dart';

import 'ship_home.dart';
import 'ship_m07.dart';
import 'ship_income_data.dart';
import 'ship_income_view.dart';
import 'ship_online.dart';
import 'ship_profile_hub.dart';
import 'ship_wallet.dart';

// M01 phone tabs. Home follows the approved Offline/Online reference; later-module actions remain gated.

/// How an opened notification reaches its object in 11Ship: a delivery opens its detail (which loads the CURRENT state and decides the right again, so a
/// delivery this Shipper gave back shows no contact), the offers/active lists open the Orders tab, a top-up opens the wallet, a profile result opens the profile.
NotificationRouter shipNotificationRouter(SessionController session, AppFlows flows, ValueNotifier<bool> openOffers) => (BuildContext context, NotificationItem? item, OpenOutcome outcome, ShellActions actions) async {
      final NotificationTarget? target = outcome.target;
      if (target == null) {
        return;
      }
      if ((target.type == TargetType.walletTxn || target.type == TargetType.financeRequest) &&
          !isWired(FeatureId.wallet, context)) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(featureReason(FeatureId.wallet, context))));
        return;
      }
      final NavigatorState navigator = Navigator.of(context);
      switch (target.type) {
        case TargetType.financeRequest:
          if (target.id != null) await navigator.push(n11Route(WalletRouteGuard(child: FinanceRequestsScreen(session: flows.session, shopPayments: false, requestId: target.id))));
        case TargetType.delivery:
          final ShipperDeliverySource? source = flows.shipperDeliveries;
          if (source != null && target.id != null) {
            await navigator.push(n11Route(ShipperDeliveryDetailScreen(
              source: source,
              deliveryId: target.id!,
              mapBuilder: shipMapBuilder(),
              pinPicker: shipPinPicker(),
              locationSlot: (BuildContext context) => ShipLocationStatusLine(online: shipOnlineFor(session, driver: flows.driver)..attach()),
              feedbackSlot: _feedbackSlot(flows),
            )));
          } else {
            navigator.popUntil((Route<dynamic> r) => r.isFirst);
            actions.goTab('orders');
          }
        case TargetType.deliveryList:
          if (target.list == TargetList.offers) openOffers.value = true;
          navigator.popUntil((Route<dynamic> r) => r.isFirst);
          actions.goTab('orders');
        case TargetType.walletTxn:
          // Only a live signed-in session reaches the wallet; a notification opened after logout does nothing (#295).
          if (session.status == SessionStatus.signedIn) await navigator.push(walletHomeRoute(session, buildWalletSource(session: session), driver: flows.driver));
        case TargetType.profile:
          final DriverController? driver = flows.driver;
          if (driver != null) {
            await navigator.push(driverWalletRoute(session, (WalletSource wallet) => DriverProfileScreen(controller: driver, walletSource: wallet)));
          }
        case TargetType.complaint:
          final M11Source? feedback = flows.feedback;
          if (feedback != null && target.id != null) {
            await navigator.push(n11Route(complaintRoute(source: feedback, role: M11Role.shipper, complaintId: target.id!, picker: flows.picker)));
          }
        case TargetType.order || TargetType.none:
          break;
      }
    };

/// M11: the complaint entry under a finished delivery. Null while the app has no M11 source.
M07FeedbackSlot? _feedbackSlot(AppFlows? flows) => flows?.feedback == null ? null : shipperDeliveryFeedbackSlot(source: flows!.feedback!, picker: flows.picker);

WidgetBuilder? _settingsBuilder(AppFlows? flows) {
  final NotificationSource? source = flows?.notificationSource;
  final PushSync? push = flows?.push;
  return source == null || push == null ? null : (BuildContext context) => NotificationSettingsScreen(source: source, push: push, shipper: true);
}

List<TabSpec> buildShipTabs(SessionController session, {AppFlows? flows, ValueNotifier<bool>? openOffersRequest}) {
  // Home's offers open the Orders tab on "Có thể nhận": the tap sets this request, and the Orders hub takes it (whether mounted or built later).
  final ValueNotifier<bool> openOffers = openOffersRequest ?? ValueNotifier<bool>(false);
  return <TabSpec>[
    TabSpec(id: 'home', label: 'Trang chủ', icon: Icons.home_outlined, title: 'Trang chủ', fullBleed: true, showAppBar: false, ownsConnectionBanner: true, body: (BuildContext context, ShellActions actions) => ShipHome(session: session, driver: flows?.driver, walletSource: buildWalletSource(session: session), deliverySource: _isShipper(session) ? flows?.shipperDeliveries : null, onOpenOrders: () {
          openOffers.value = true;
          actions.goTab('orders');
        }, reset: flows?.reset, notifications: flows?.notifications, onNotifications: () => actions.goTab('notifications'))),
    TabSpec(id: 'orders', label: 'Đơn hàng', icon: Icons.receipt_long_outlined, title: 'Đơn hàng', body: (BuildContext context, ShellActions actions) => _orders(session, flows, actions, openOffers)),
    TabSpec(id: 'income', label: 'Thu nhập', icon: Icons.bar_chart_outlined, title: 'Thu nhập', body: (BuildContext context, ShellActions actions) => _income(context, actions, session, flows)),
    TabSpec(id: 'notifications', label: 'Thông báo', icon: Icons.notifications_outlined, title: 'Thông báo', fullBleed: true, body: (BuildContext context, ShellActions actions) => _notifications(session, flows, actions, openOffers)),
    TabSpec(id: 'account', label: 'Tài khoản', icon: Icons.person_outline, title: 'Tài khoản', body: (BuildContext context, ShellActions actions) => _account(session, actions, flows)),
  ];
}

Widget _soonChip() => const Center(child: N11Chip('Sắp có', kind: ChipKind.soon));

// ---- S02: orders -----------------------------------------------------------------------------------------------------

/// A signed-in account whose shipper profile is ACTIVE or CLOSING: the only accounts that see offers and deliveries.
bool _isShipper(SessionController session) {
  final String onboarding = session.identity?.driverOnboarding ?? 'NOT_STARTED';
  return session.status == SessionStatus.signedIn && (onboarding == 'ACTIVE' || onboarding == 'CLOSING');
}

Widget _orders(SessionController session, AppFlows? flows, ShellActions actions, ValueNotifier<bool> openOffers) {
  final ShipperDeliverySource? deliveries = flows?.shipperDeliveries;
  final bool shipper = _isShipper(session);
  if (deliveries != null && shipper) {
    // M07: offers, my deliveries, drop-off and pickup confirmation, result and history.
    return ShipperDeliveryHub(source: deliveries, mapBuilder: shipMapBuilder(), pinPicker: shipPinPicker(), locationSlot: (BuildContext context) => ShipLocationStatusLine(online: shipOnlineFor(session, driver: flows?.driver)..attach()), feedbackSlot: _feedbackSlot(flows), openOffersRequest: openOffers);
  }
  return OrdersBody(onHome: () => actions.goTab('home'));
}

enum OrdersView { active, history }

class OrdersBody extends StatefulWidget {
  const OrdersBody({super.key, this.onHome});

  /// "Về trang chủ": switches to the Home tab (S01) where the receiving status is set. Null = no button.
  final VoidCallback? onHome;

  @override
  State<OrdersBody> createState() => _OrdersBodyState();
}

class _OrdersBodyState extends State<OrdersBody> {
  OrdersView _view = OrdersView.active;

  @override
  Widget build(BuildContext context) {
    return vstack(<Widget>[
      Wrap(
        spacing: N11Space.gap3,
        runSpacing: N11Space.gap2,
        children: <Widget>[
          N11Button(key: const Key('orders-active'), label: 'Đang giao', compact: true, kind: _view == OrdersView.active ? ButtonKind.primary : ButtonKind.secondary, onPressed: () => setState(() => _view = OrdersView.active)),
          N11Button(key: const Key('orders-history'), label: 'Lịch sử', compact: true, kind: _view == OrdersView.history ? ButtonKind.primary : ButtonKind.secondary, onPressed: () => setState(() => _view = OrdersView.history)),
        ],
      ),
      const EmptyState(icon: Icons.receipt_long_outlined, title: 'Chưa có đơn hàng', text: 'Chưa có đơn nào được giao cho bạn. Đơn chỉ hiện khi bạn đang nhận đơn.'),
      if (widget.onHome != null)
        N11Button(key: const Key('orders-home'), label: 'Về trang chủ', kind: ButtonKind.secondary, onPressed: widget.onHome),
      _soonChip(),
    ]);
  }
}

// ---- S03: income -----------------------------------------------------------------------------------------------------

Widget _income(BuildContext context, ShellActions actions, SessionController session, AppFlows? flows) {
  if (session.status != SessionStatus.signedIn) {
    // S03 guest (Owner 14/11): only the process & benefits card and the sign-in / sign-up actions. No income figures, no wallet.
    return vstack(<Widget>[
      _processCard(),
      N11Button(key: const Key('income-guest-login'), label: 'Đăng nhập', kind: ButtonKind.secondary, onPressed: () => Navigator.of(context).push(n11Route(LoginScreen(session: session, brand: shipBrand, reset: flows?.reset)))),
      N11Button(key: const Key('income-guest-register'), label: 'Đăng ký làm shipper', onPressed: () => Navigator.of(context).push(n11Route(RegisterScreen(session: session, brand: shipBrand)))),
    ]);
  }
  // #395: the income dashboard (period filters, daily chart, statistics, wallet entry), read from the server.
  return IncomeBody(
    source: HttpIncomeSource(session: session),
    walletEntry: WalletEntry(session: session, driver: flows?.driver),
  );
}

/// The process and benefits of a driver, for guests (S03 and S05). Text only: no new screen, no figures.
Widget _processCard() => N11Card(
      key: const Key('driver-process-card'),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          Row(children: <Widget>[const Icon(Icons.route_outlined, color: N11Colors.ink2), const SizedBox(width: N11Space.gap2), Expanded(child: Text(kDriverProcessTitle, style: N11Text.h2))]),
          const SizedBox(height: N11Space.gap2),
          const Text(kDriverProcessText, style: N11Text.body),
          const SizedBox(height: N11Space.gap2),
          const Text(kDriverProcessSteps, key: Key('driver-process-steps'), style: N11Text.caption),
          const SizedBox(height: N11Space.gap2),
          const Text(kDriverRegisterNote, key: Key('driver-register-note'), style: N11Text.caption),
        ],
      ),
    );

const String kDriverProcessTitle = 'Quy trình & quyền lợi tài xế 11Ship';
const String kDriverProcessText = 'Đăng ký tài khoản, gửi hồ sơ shipper để xét duyệt. Sau khi được duyệt và đáp ứng đủ điều kiện, bạn có thể bật nhận đơn. Thông tin thu nhập và ví được hiển thị trong tài khoản khi có quyền truy cập phù hợp.';
const String kDriverProcessSteps = 'Đăng ký · Duyệt hồ sơ · Nhận đơn';
const String kDriverRegisterNote = 'Đăng ký tài khoản không đồng nghĩa với việc được duyệt làm tài xế.';

// ---- S04: notifications (M08) ---------------------------------------------------------------------------------------------

Widget _notifications(SessionController session, AppFlows? flows, ShellActions actions, ValueNotifier<bool> openOffers) {
  final NotificationController? inbox = flows?.notifications;
  if (inbox == null || session.status != SessionStatus.signedIn) {
    return const EmptyState(icon: Icons.notifications_outlined, title: 'Chưa có thông báo', text: 'Đăng nhập để xem thông báo của bạn.');
  }
  return NotificationTabBody(controller: inbox, router: shipNotificationRouter(session, flows!, openOffers), actions: actions, settingsBuilder: _settingsBuilder(flows));
}

// ---- S05: account (guest) --------------------------------------------------------------------------------------------

Widget _account(SessionController session, ShellActions actions, AppFlows? flows) {
  final DriverController? driver = flows?.driver;
  // Rebuilt whenever the session (guest / signed in / role) or the shipper profile changes, so no entry of a previous state stays on screen (#295, #396).
  return ListenableBuilder(
    listenable: Listenable.merge(<Listenable>[session, if (driver != null) driver]),
    builder: (BuildContext context, Widget? _) => AccountTab(
    session: session,
    brand: shipBrand,
    actions: actions,
    registerLabel: 'Đăng ký làm shipper',
    registerKind: ButtonKind.outline,
    signedInTitle: 'Shipper',
    showAccountStatus: false,
    showDiagnostics: false,
    showProfileEntry: false,
    settingsEntries: <Widget>[
      N11ListItem(
        key: const Key('open-change-password'),
        icon: Icons.lock_outline,
        title: 'Đổi mật khẩu',
        sub: 'Cập nhật mật khẩu đăng nhập',
        onTap: () => Navigator.of(context).push(n11Route(ChangePasswordScreen(session: session))),
      ),
    ],
    reset: flows?.reset,
    signedInEntries: <Widget>[
      if (flows?.notificationSource != null && flows?.push != null)
        N11ListItem(
          key: const Key('open-notification-settings'),
          icon: Icons.notifications_outlined,
          title: 'Cài đặt thông báo',
          sub: 'Âm thanh, rung, nhóm thông báo và đơn có thể nhận',
          onTap: () => Navigator.of(context).push(n11Route(_settingsBuilder(flows)!(context))),
        ),
      // M11: the Shipper's scores by source and their complaints (no new tab).
      if (flows?.feedback != null) ...m11AccountEntries(context, source: flows!.feedback!, picker: flows.picker, role: M11Role.shipper),
    ],
    entries: <Widget>[
      // #396: ONE "Thông tin & Hồ sơ" and ONE "Ví tiền" (the wallet page holds the financial requests and stop / withdraw).
      if (session.status == SessionStatus.signedIn)
        N11ListItem(
          key: const Key('account-profile-hub'),
          icon: Icons.badge_outlined,
          title: 'Thông tin & Hồ sơ',
          sub: 'Tài khoản, hồ sơ shipper và điều kiện nhận đơn',
          onTap: () => Navigator.of(context).push(n11Route(ShipProfileHub(session: session, driver: driver))),
        ),
      if (session.status == SessionStatus.signedIn) WalletListItem(key: const Key('account-wallet-entry'), session: session, driver: driver),
      // S05 guest: no "Hồ sơ shipper" row; the process & benefits entry instead.
      if (session.status != SessionStatus.signedIn) ...<Widget>[
        N11ListItem(key: const Key('driver-process-entry'), icon: Icons.route_outlined, title: kDriverProcessTitle, sub: kDriverProcessSteps),
        const Padding(
          padding: EdgeInsets.fromLTRB(N11Space.pad, 0, N11Space.pad, N11Space.gap2),
          child: Text(kDriverRegisterNote, key: Key('driver-register-note-account'), style: N11Text.caption),
        ),
      ],
      helpCenterEntry(context, session: session, app: HelpApp.ship),
      contactUsEntry(context),
    ],
  ),
  );
}
