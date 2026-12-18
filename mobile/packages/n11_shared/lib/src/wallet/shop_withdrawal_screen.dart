import 'package:flutter/material.dart';

import '../account/account_views.dart';
import '../account/models.dart';
import '../account/session_guard.dart';
import '../features.dart';
import '../flows/driver_controller.dart' show BankOption;
import '../tokens.dart';
import '../widgets/components.dart';
import '../widgets/form_feedback.dart';
import 'wallet_http.dart';
import 'wallet_models.dart';
import 'wallet_source.dart';
import 'wallet_views.dart';

enum ShopWalletPage {
  bank('Tài khoản ngân hàng'),
  withdraw('Yêu cầu hoàn'),
  history('Yêu cầu hoàn'),
  detail('Chi tiết yêu cầu hoàn');

  const ShopWalletPage(this.title);
  final String title;
}

String shopWithdrawalLabel(WithdrawalStatus status) => switch (status) {
      WithdrawalStatus.completed => 'Đã chi',
      WithdrawalStatus.cancelled => 'Đã hủy / hoàn tiền',
      _ => withdrawalStatusLabel(status),
    };

class ShopWithdrawalScreen extends StatefulWidget {
  const ShopWithdrawalScreen(
      {super.key, required this.source, required this.page, this.id});
  final HttpShopWalletSource source;
  final ShopWalletPage page;
  final String? id;
  @override
  State<ShopWithdrawalScreen> createState() => _ShopWithdrawalScreenState();
}

class _ShopWithdrawalScreenState extends State<ShopWithdrawalScreen> {
  final number = TextEditingController();
  final holder = TextEditingController();
  final bankCode = TextEditingController();
  final otp = TextEditingController();
  final amount = TextEditingController();
  String? challenge, proof, error, cursor;
  bool busy = false, delivered = false;
  bool retryAmount = false;
  int revision = 0;
  HttpShopWalletSource get source => widget.source;
  Map<String, String> get fields => {
        'bank_code': bankCode.text.trim().toUpperCase(),
        'account_number': number.text.trim(),
        'account_holder': holder.text.trim()
      };

  @override
  void dispose() {
    for (final field in [number, holder, bankCode, otp, amount]) {
      field.dispose();
    }
    super.dispose();
  }

  Future<void> run(Future<void> Function() action) async {
    if (busy || !isWired(FeatureId.wallet, context)) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await action();
    } catch (e) {
      if (mounted) {
        setState(() => error = switch (e) {
              WalletFailure() => e.message,
              AuthFailure(code: 'SHOP_WITHDRAWAL_OPEN') =>
                'Quán còn yêu cầu hoàn chưa hoàn tất. Hãy chờ xử lý hoặc hủy yêu cầu đang chờ trước khi đổi tài khoản.',
              AuthFailure() => failureMessage(e),
              _ =>
                failureMessage(const AuthFailure(AuthFailureKind.badResponse)),
            });
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> openDetail(String id) async {
    await Navigator.of(context).push(n11Route(ShopWithdrawalScreen(
        source: source, page: ShopWalletPage.detail, id: id)));
    if (mounted) {
      setState(() {
        cursor = null;
        revision++;
      });
    }
  }

  Future<void> poll(String id) async {
    String? lastStatus;
    for (int i = 0; i < 30 && mounted && challenge == id; i++) {
      String? status;
      try {
        status = await source.bankDelivery(id);
      // ignore: empty_catches
      } catch (_) {}
      if (!mounted || challenge != id) return;
      if (status == 'SENT' || status == 'UNCERTAIN') {
        setState(() => delivered = true);
        return;
      }
      lastStatus = status;
      if (['FAILED', 'CLOSED', 'EXPIRED'].contains(status)) break;
      await Future<void>.delayed(const Duration(seconds: 3));
    }
    if (mounted && challenge == id) {
      setState(() {
        challenge = null;
        error = switch (lastStatus) {
          'FAILED' => 'Không gửi được tin nhắn. Hãy gửi lại mã.',
          'CLOSED' => 'Mã này không dùng được nữa. Hãy gửi mã mới.',
          _ => 'Mã đã hết hạn hoặc chưa gửi được. Hãy gửi lại mã.',
        };
      });
    }
  }

  Widget bankForm(ShopBank? bank) {
    final editable = !busy && challenge == null;
    return vstack([
      N11Card(
          child:
              Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(bank?.label ?? 'Chưa có tài khoản ngân hàng', style: N11Text.h2),
        if (bank != null) Text('${bank.name} · ${bank.masked}\n${bank.holder}'),
      ])),
      WalletLoader<List<BankOption>>(
          load: source.bankChoices,
          builder: (banks) => DropdownButtonFormField<String>(
              key: const Key('bank-code'),
              decoration: const InputDecoration(labelText: 'Ngân hàng'),
              initialValue: bankCode.text.isEmpty ? null : bankCode.text,
              items: [
                for (final bank in banks)
                  DropdownMenuItem(value: bank.code, child: Text(bank.name))
              ],
              onChanged: editable
                  ? (code) => setState(() => bankCode.text = code ?? '')
                  : null)),
      N11Field(
          fieldKey: const Key('bank-number'),
          label: 'Số tài khoản',
          controller: number,
          keyboard: TextInputType.number,
          enabled: editable,
          onChanged: refresh),
      N11Field(
          fieldKey: const Key('bank-holder'),
          label: 'Tên chủ tài khoản',
          controller: holder,
          enabled: editable,
          onChanged: refresh),
      const Text(
          'Mã xác nhận được gửi tới số điện thoại của tài khoản đang đăng nhập.'),
      if (challenge == null)
        N11Button(
            label: 'Nhận mã xác nhận',
            onPressed: editable &&
                    bankCode.text.trim().isNotEmpty &&
                    bankNumberError(number.text.trim()) == null &&
                    holder.text.trim().isNotEmpty
                ? () => run(() async {
                      final id = await source.requestBankCode(fields);
                      if (!mounted) return;
                      setState(() => challenge = id);
                      poll(id);
                    })
                : null)
      else ...[
        if (!delivered) const Text('Đang kiểm tra trạng thái gửi mã…'),
        N11Field(
            fieldKey: const Key('bank-otp'),
            label: 'Mã xác nhận',
            controller: otp,
            maxLength: 6,
            keyboard: TextInputType.number,
            enabled: delivered && !busy && proof == null,
            onChanged: refresh),
        N11Button(
            label: 'Xác nhận và lưu tài khoản',
            onPressed:
                !busy && delivered && RegExp(r'^\d{6}$').hasMatch(otp.text)
                    ? () => run(() async {
                          proof ??=
                              await source.verifyBankCode(challenge!, otp.text);
                          if (!mounted || !isWired(FeatureId.wallet, context)) {
                            return;
                          }
                          try {
                            await source.saveBank(fields, proof!);
                          } on AuthFailure {
                            if (mounted) resetBank();
                            rethrow;
                          } on WalletFailure catch (failure) {
                            if (!failure.outcomeUnknown && mounted) resetBank();
                            rethrow;
                          }
                          if (mounted) {
                            setState(() {
                              resetBank();
                              number.clear();
                              holder.clear();
                              bankCode.clear();
                              revision++;
                            });
                          }
                        })
                    : null),
        N11Button(
            kind: ButtonKind.secondary,
            label: 'Nhập lại thông tin',
            onPressed:
                !busy && proof == null ? () => setState(resetBank) : null),
      ],
    ]);
  }

  void resetBank() {
    challenge = proof = null;
    delivered = false;
    otp.clear();
  }

  void refresh() => setState(() {});
  Widget withdrawForm(ShopWithdrawalOptions options) {
    final value = int.tryParse(amount.text) ?? 0;
    return vstack([
      N11Card(
          child:
              Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        const Text('Số tiền có thể hoàn', style: N11Text.bodyStrong),
        Text(formatWalletVnd(options.maximum), style: N11Text.title),
        const Text(
            'Từ số dư phí dịch vụ sau khi tính phí tháng hiện tại và các yêu cầu đang chờ. Tiền khuyến mãi không hoàn được.'),
      ])),
      Text(options.bank == null
          ? 'Chưa có tài khoản ngân hàng'
          : '${options.bank!.name} · ${options.bank!.masked} · ${options.bank!.label}'),
      N11Field(
          fieldKey: const Key('withdraw-amount'),
          label: 'Số tiền hoàn (đồng)',
          controller: amount,
          keyboard: TextInputType.number,
          enabled: !busy && !retryAmount && options.allowed,
          onChanged: refresh,
          hint: 'Tối thiểu ${formatWalletVnd(options.minimum)}'),
      const Text(
          'Tiền được trừ ngay khi tạo yêu cầu và được hoàn lại khi hủy.'),
      N11Button(
          label: retryAmount ? 'Gửi lại yêu cầu' : 'Tạo yêu cầu hoàn',
          onPressed: !busy &&
                  options.allowed &&
                  value > 0 &&
                  value >= options.minimum &&
                  value <= options.maximum
              ? () => run(() async {
                    final WithdrawalRequest request;
                    try {
                      request = await source.requestWithdrawal(value);
                      retryAmount = false;
                    } on WalletFailure catch (failure) {
                      retryAmount = failure.outcomeUnknown;
                      if (!retryAmount && mounted) setState(() => revision++);
                      rethrow;
                    }
                    if (mounted) {
                      amount.clear();
                      await openDetail(request.code);
                    }
                  })
              : null),
    ]);
  }

  Widget detail(WithdrawalRequest request) => vstack([
        Text(formatWalletVnd(request.amount), style: N11Text.title),
        Text(shopWithdrawalLabel(request.status), style: N11Text.bodyStrong),
        Text('${request.shownCode} · ${formatWalletTime(request.createdAt)}'),
        Text(
            '${request.account.bankName} · ${request.account.maskedNumber}\n${request.account.holder}'),
        if (request.canCancel) ...[
          const Text('Hủy yêu cầu sẽ hoàn lại số tiền vào phí dịch vụ.'),
          N11Button(
              kind: ButtonKind.secondary,
              label: 'Hủy yêu cầu hoàn',
              onPressed: busy
                  ? null
                  : () => run(() async {
                        try {
                          await source.cancelShopWithdrawal(request);
                        } on WalletFailure catch (failure) {
                          if (!failure.outcomeUnknown && mounted) {
                            setState(() => revision++);
                          }
                          rethrow;
                        }
                        if (mounted) setState(() => revision++);
                      })),
        ],
      ]);

  Widget content() => switch (widget.page) {
        ShopWalletPage.bank => WalletLoader(
            key: ValueKey(revision), load: source.shopBank, builder: bankForm),
        ShopWalletPage.withdraw => WalletLoader(
            key: ValueKey(revision),
            load: source.withdrawalOptions,
            builder: withdrawForm),
        ShopWalletPage.detail => WalletLoader(
            key: ValueKey(revision),
            load: () => source.withdrawal(widget.id!),
            builder: detail),
        ShopWalletPage.history => WalletLoader(
            key: ValueKey((revision, cursor)),
            load: () => source.withdrawalPage(cursor),
            builder: (page) => vstack([
                  if (page.items.isEmpty)
                    const Text('Chưa có yêu cầu hoàn.'),
                  for (final request in page.items)
                    N11ListItem(
                        icon: Icons.receipt_long_outlined,
                        title: formatWalletVnd(request.amount),
                        sub:
                            '${shopWithdrawalLabel(request.status)} · ${formatWalletTime(request.createdAt)}\n${request.shownCode}',
                        onTap: () => openDetail(request.code)),
                  if (page.next != null)
                    N11Button(
                        label: 'Trang tiếp',
                        onPressed: () => setState(() => cursor = page.next)),
                  if (cursor != null)
                    N11Button(
                        kind: ButtonKind.secondary,
                        label: 'Về trang đầu',
                        onPressed: () => setState(() => cursor = null)),
                ])),
      };

  @override
  Widget build(BuildContext context) => guardForWalletSource(
      source,
      N11FormScaffold(
          title: widget.page.title,
          session: null,
          children: isWired(FeatureId.wallet, context)
              ? [
                  content(),
                  if (error != null)
                    N11Banner(
                        kind: BannerKind.error,
                        title: 'Chưa hoàn tất',
                        text: error!)
                ]
              : [const Text(FrameReasons.soon)]));
}
