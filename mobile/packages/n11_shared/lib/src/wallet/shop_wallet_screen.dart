import 'dart:async';

import 'package:flutter/material.dart';

import '../account/account_views.dart';
import '../account/session_guard.dart';
import '../tokens.dart';
import '../widgets/components.dart';
import '../m07/m07_widgets.dart' show KeyValueRows;
import '../features.dart';
import 'shop_withdrawal_screen.dart';
import 'wallet_http.dart';
import 'wallet_models.dart';
import 'wallet_source.dart';
import 'wallet_views.dart';

class ShopWalletScreen extends StatefulWidget {
  const ShopWalletScreen({super.key, required this.source});
  final HttpShopWalletSource source;
  @override
  State<ShopWalletScreen> createState() => _ShopWalletScreenState();
}

class _ShopWalletScreenState extends State<ShopWalletScreen> {
  int revision = 0;

  Timer? _timer;
  bool _checking = false;

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<WalletLoad<List<TopupRequest>>> _loadRequests() async {
    final result = await widget.source.requests();
    if (!mounted || result is! WalletReady<List<TopupRequest>>) return result;
    _timer?.cancel();
    final pending = result.value.where((r) => r.status == TopupStatus.pending).map((r) => r.code).toSet();
    if (pending.isNotEmpty) {
      _timer = Timer.periodic(const Duration(seconds: 6), (_) => _checkCredits(pending));
    }
    return result;
  }

  Future<void> _checkCredits(Set<String> pending) async {
    if (_checking || ModalRoute.of(context)?.isCurrent != true) return;
    _checking = true;
    try {
      final result = await widget.source.requests();
      if (!mounted || result is! WalletReady<List<TopupRequest>>) return;
      final stillPending = result.value.where((r) => r.status == TopupStatus.pending).map((r) => r.code).toSet();
      if (pending.difference(stillPending).isNotEmpty) {
        _timer?.cancel();
        setState(() => revision++);
      }
    } finally {
      _checking = false;
    }
  }

  Future<void> open(Widget screen) async {
    await Navigator.of(context).push(n11Route(screen));
    if (mounted) setState(() => revision++);
  }

  @override
  Widget build(BuildContext context) {
    final source = widget.source;
    return guardForWalletSource(
        source,
        N11FormScaffold(title: 'Phí dịch vụ', session: null, children: [
          WalletLoader<ShopWalletOverview>(
              key: ValueKey('summary-$revision'),
              load: source.wallet,
              builder: (wallet) {
                final last = DateTime.utc(wallet.month.year, wallet.month.month + 1, 0);
                return vstack([
                  N11Card(
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    const Text('Số dư phí dịch vụ', style: N11Text.bodyStrong),
                    Text(formatWalletVnd(wallet.total), style: N11Text.title),
                    const Divider(),
                    if (!wallet.feeFreeNow) ...[
                      KeyValueRows([
                        ('Nợ tháng này', formatWalletVnd(wallet.monthFees)),
                        if (wallet.arrears > 0) ('Nợ từ tháng trước', formatWalletVnd(wallet.arrears)),
                        ('Khuyến mãi còn lại', formatWalletVnd(wallet.promo)),
                      ], responsive: true),
                      Text('Khuyến mãi có hiệu lực đến hết ngày ${last.day}/${last.month}/${last.year} (giờ Việt Nam).', style: N11Text.caption),
                    ],
                  ])),
                  if (wallet.feeFreeNow)
                    const N11Banner(key: Key('shop-fee-free-banner'), kind: BannerKind.info, title: 'Đang miễn phí nền tảng', text: kFeeFreeNotice),
                  if (!wallet.canAccept && !wallet.feeFreeNow)
                    const N11Banner(
                        kind: BannerKind.warn, title: 'Đang bị chặn nhận đơn', text: 'Phí dịch vụ chưa đủ để thanh toán nợ phí. Hãy nạp thêm tiền để quán có thể xác nhận đơn.'),
                  N11Button(label: 'Nạp tiền', onPressed: wallet.feeFreeNow ? null : () => open(TopupAmountScreen(source: source, minTopup: wallet.minimum))),
                ]);
              }),
          N11List(children: [
            for (final page in [ShopWalletPage.bank, ShopWalletPage.withdraw, ShopWalletPage.history])
              N11ListItem(icon: page == ShopWalletPage.bank ? Icons.account_balance : Icons.receipt_long_outlined,
                title: page.title, sub: isWired(FeatureId.wallet, context) ? null : FrameReasons.soon,
                onTap: isWired(FeatureId.wallet, context) ? () => open(ShopWithdrawalScreen(source: source, page: page)) : null),
          ]),
          const Text('Yêu cầu nạp tiền gần đây', style: N11Text.h2),
          WalletLoader<List<TopupRequest>>(
              key: ValueKey('requests-$revision'),
              load: _loadRequests,
              builder: (requests) {
                if (requests.isEmpty) {
                  return const EmptyState(icon: Icons.receipt_long_outlined, title: 'Chưa có yêu cầu nạp', text: 'Yêu cầu nạp tiền của quán sẽ xuất hiện ở đây.');
                }
                return N11List(children: [
                  for (final r in requests)
                    N11ListItem(
                        icon: Icons.receipt_long_outlined,
                        title: formatWalletVnd(r.amount),
                        sub: '${r.transferCode} · ${r.status == TopupStatus.pending ? 'Chờ chuyển tiền' : 'Đã ghi có'}\n${formatWalletTime(r.createdAt)}',
                        onTap: () => open(TopupDetailScreen(source: source, code: r.code))),
                ]);
              }),
          N11Button(kind: ButtonKind.secondary, label: 'Cập nhật phí dịch vụ', onPressed: () => setState(() => revision++)),
        ]));
  }
}
