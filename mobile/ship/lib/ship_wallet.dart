import 'package:flutter/material.dart';
import 'package:n11_shared/n11_shared.dart';

const bool kM04UiPreview = bool.fromEnvironment('M04_UI_PREVIEW');

final Expando<({int epoch, WalletSource source})> _sources =
    Expando<({int epoch, WalletSource source})>('ship-wallet-source');

WalletSource buildWalletSource(
    {bool preview = kM04UiPreview, SessionController? session}) {
  if (preview) {
    return SampleWalletSource();
  }
  if (session == null) {
    return const NotWiredWalletSource();
  }
  final ({int epoch, WalletSource source})? known = _sources[session];
  if (known != null && known.epoch == session.sessionEpoch) {
    return known.source;
  }
  final WalletSource fresh = HttpWalletSource(session: session);
  _sources[session] = (epoch: session.sessionEpoch, source: fresh);
  return fresh;
}

Route<void> walletHomeRoute(SessionController session, WalletSource source,
        {DriverController? driver}) =>
    n11Route(guardForWalletSource(source,
        shipWalletPage(source: source, session: session, driver: driver)));

Widget shipWalletPage(
        {required WalletSource source,
        SessionController? session,
        DriverController? driver}) =>
    WalletRouteGuard(
      child: WalletHomeScreen(
        source: source,
        title: 'Phí dịch vụ',
        showWithdrawalShortcut: true,
        extraSections: <Widget>[
          Builder(
              builder: (BuildContext context) =>
                  _ShipWalletActions(session: session, driver: driver)),
        ],
      ),
    );

class _ShipWalletActions extends StatelessWidget {
  const _ShipWalletActions({this.session, this.driver});
  final SessionController? session;
  final DriverController? driver;

  @override
  Widget build(BuildContext context) {
    final SessionController? s = session;
    final DriverController? d = driver;
    if (s == null || s.status != SessionStatus.signedIn) {
      return const SizedBox.shrink();
    }
    return N11List(
      title: 'Yêu cầu & dừng hoạt động',
      children: <Widget>[
        N11ListItem(
          key: const Key('wallet-requests-entry'),
          icon: Icons.chat_outlined,
          title: 'Yêu cầu & trao đổi tài chính',
          sub: 'Yêu cầu nạp, chưa đọc và lịch sử xử lý',
          onTap: () => Navigator.of(context)
              .push(n11Route(FinanceRequestsScreen(session: s))),
        ),
        if (d != null)
          N11ListItem(
            key: const Key('wallet-closure-entry'),
            icon: Icons.account_balance_outlined,
            title: 'Dừng hoạt động / Yêu cầu hoàn',
            sub: 'Gửi yêu cầu dừng; yêu cầu hoàn số dư khi tài khoản đã đóng',
            onTap: () => Navigator.of(context).push(driverWalletRoute(
                s,
                (WalletSource wallet) =>
                    DriverActivityScreen(controller: d, walletSource: wallet))),
          ),
      ],
    );
  }
}

class WalletListItem extends StatelessWidget {
  const WalletListItem({super.key, this.source, this.session, this.driver});

  final WalletSource? source;
  final SessionController? session;
  final DriverController? driver;

  @override
  Widget build(BuildContext context) {
    final WalletSource wallet = source ?? buildWalletSource(session: session);
    return N11ListItem(
      icon: Icons.account_balance_wallet_outlined,
      title: 'Phí dịch vụ',
      soon: !isWired(FeatureId.wallet, context),
      sub: wallet.isSample
          ? kSampleLabel
          : (wallet is NotWiredWalletSource
              ? 'Chưa kết nối máy chủ'
              : 'Số dư, yêu cầu, nạp và yêu cầu hoàn'),
      onTap: () => Navigator.of(context).push(session == null
          ? n11Route(shipWalletPage(source: wallet, driver: driver))
          : walletHomeRoute(session!, wallet, driver: driver)),
    );
  }
}

class WalletEntry extends StatelessWidget {
  const WalletEntry({super.key, this.source, this.session, this.driver});

  final WalletSource? source;
  final SessionController? session;
  final DriverController? driver;

  @override
  Widget build(BuildContext context) =>
      session != null && session!.status != SessionStatus.signedIn
          ? const SizedBox.shrink()
          : N11List(children: <Widget>[
              WalletListItem(
                  key: const Key('wallet-entry'),
                  source: source,
                  session: session,
                  driver: driver)
            ]);
}

Route<void> driverWalletRoute(
    SessionController session, Widget Function(WalletSource wallet) build) {
  final WalletSource wallet = buildWalletSource(session: session);
  return n11Route(guardForWalletSource(wallet, build(wallet)));
}
