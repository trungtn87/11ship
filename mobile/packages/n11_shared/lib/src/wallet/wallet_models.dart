import 'invoice_buyer.dart';


const int kMinTopup = 100000;
const int kMinWithdraw = 10000;

String _group(int absolute) {
  final String digits = absolute.toString();
  final StringBuffer out = StringBuffer();
  for (int i = 0; i < digits.length; i++) {
    if (i > 0 && (digits.length - i) % 3 == 0) {
      out.write('.');
    }
    out.write(digits[i]);
  }
  return out.toString();
}

String formatWalletVnd(int value) => '${value < 0 ? '-' : ''}${_group(value.abs())}đ';

String formatWalletVndSigned(int value) => value > 0 ? '+${formatWalletVnd(value)}' : formatWalletVnd(value);

String formatWalletTime(DateTime at) {
  String two(int v) => v.toString().padLeft(2, '0');
  return '${two(at.day)}/${two(at.month)}/${at.year} ${two(at.hour)}:${two(at.minute)}';
}

int? parseVndInput(String text) {
  final String digits = text.replaceAll(RegExp(r'[^0-9]'), '');
  if (digits.isEmpty || digits.length > 12) {
    return null;
  }
  return int.parse(digits);
}

String walletShortCode(String code) => RegExp(r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-').hasMatch(code) ? code.substring(0, 8).toUpperCase() : code;

const String kFeeFreeNotice = 'Hiện nền tảng đang miễn phí phí nền tảng. Bạn chưa cần nạp tiền.';

class Wallet {
  const Wallet({required this.total, required this.held, this.driverStatus, this.withdrawalAllowed, this.limitedAccess = false, this.feeFreeNow = false, this.invoicePrompt = InvoicePrompt.off});

  final int total;
  final int held;

  final String? driverStatus;
  final bool? withdrawalAllowed;
  final bool limitedAccess;
  final bool feeFreeNow;
  final InvoicePrompt invoicePrompt;

  bool get topupBlocked => driverStatus == 'CLOSING' || driverStatus == 'CLOSED';

  int get available => total - held;
}

enum TopupStatus { pending, confirmed, rejected, cancelled }

String topupStatusLabel(TopupStatus status) => switch (status) {
      TopupStatus.pending => 'Chờ xác nhận',
      TopupStatus.confirmed => 'Thành công',
      TopupStatus.rejected => 'Từ chối',
      TopupStatus.cancelled => 'Đã hủy',
    };

enum WithdrawalStatus { pending, processing, needsReconcile, completed, cancelled }

String withdrawalStatusLabel(WithdrawalStatus status) => switch (status) {
      WithdrawalStatus.pending => 'Chờ xử lý',
      WithdrawalStatus.processing => 'Đang xử lý',
      WithdrawalStatus.needsReconcile => 'Cần đối soát',
      WithdrawalStatus.completed => 'Hoàn thành',
      WithdrawalStatus.cancelled => 'Đã hủy',
    };

class BankTransferInfo {
  const BankTransferInfo({required this.bankName, required this.accountNumber, required this.holder, this.content, this.bankCode});

  final String bankName;
  final String accountNumber;
  final String holder;

  final String? bankCode;

  final String? content;
}

class ReceivingAccount {
  const ReceivingAccount({required this.bankName, required this.maskedNumber, required this.holder});

  final String bankName;
  final String maskedNumber;
  final String holder;
}

class TopupRequest {
  const TopupRequest({required this.code, required this.amount, required this.createdAt, required this.status, this.transfer, this.proofName, this.displayCode, this.version, this.transferCode, this.reportedAt, this.creditedAmount});

  final String code;
  final int amount;
  final DateTime createdAt;
  final TopupStatus status;
  final BankTransferInfo? transfer;
  final String? proofName;

  final String? displayCode;

  final String? transferCode;

  final int? version;

  final DateTime? reportedAt;

  final int? creditedAmount;

  String get shownCode => displayCode ?? code;

  bool get canCancel => status == TopupStatus.pending && reportedAt == null;

  bool get awaitingTransfer => status == TopupStatus.pending && reportedAt == null;

  bool get reported => status == TopupStatus.pending && reportedAt != null;
}

class WithdrawalRequest {
  const WithdrawalRequest({required this.code, required this.amount, required this.createdAt, required this.status, required this.account, this.displayCode, this.version});

  final String code;
  final String? displayCode;
  final int? version;

  String get shownCode => displayCode ?? code;
  final int amount;
  final DateTime createdAt;
  final WithdrawalStatus status;

  final ReceivingAccount account;

  bool get canCancel => status == WithdrawalStatus.pending;
}

enum TxnType { topup, withdraw, commission, hold, release, adjustment }

enum TxnStatus { success, pending, processing, cancelled }

String txnStatusLabel(TxnStatus status) => switch (status) {
      TxnStatus.success => 'Thành công',
      TxnStatus.pending => 'Chờ xử lý',
      TxnStatus.processing => 'Đang xử lý',
      TxnStatus.cancelled => 'Đã hủy',
    };

enum TxnFilter { all, topup, withdraw, commission, hold }

String txnFilterLabel(TxnFilter filter) => switch (filter) {
      TxnFilter.all => 'Tất cả',
      TxnFilter.topup => 'Nạp tiền',
      TxnFilter.withdraw => 'Yêu cầu hoàn',
      TxnFilter.commission => 'Phí nền tảng',
      TxnFilter.hold => 'Tạm giữ',
    };

bool txnMatches(TxnFilter filter, TxnType type) => switch (filter) {
      TxnFilter.all => true,
      TxnFilter.topup => type == TxnType.topup,
      TxnFilter.withdraw => type == TxnType.withdraw,
      TxnFilter.commission => type == TxnType.commission,
      TxnFilter.hold => type == TxnType.hold || type == TxnType.release,
    };

class WalletTxn {
  const WalletTxn({required this.id, required this.type, required this.amount, required this.at, required this.status, required this.title, this.orderRef, this.requestCode});

  final String id;
  final TxnType type;

  final int amount;
  final DateTime at;
  final TxnStatus status;
  final String title;

  final String? orderRef;

  final String? requestCode;

  bool get isLedgerMovement => type != TxnType.hold && type != TxnType.release;

  String get amountText => isLedgerMovement ? formatWalletVndSigned(amount) : formatWalletVnd(amount.abs());
}
