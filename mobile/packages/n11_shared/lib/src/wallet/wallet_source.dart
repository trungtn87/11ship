import 'invoice_buyer.dart';
import 'wallet_models.dart';

const String kWalletNotWiredReason = 'Phí dịch vụ chưa được nối với máy chủ.';

sealed class WalletLoad<T> {
  const WalletLoad();
}

class WalletNotWired<T> extends WalletLoad<T> {
  const WalletNotWired(this.reason);
  final String reason;
}

class WalletLoading<T> extends WalletLoad<T> {
  const WalletLoading();
}

class WalletFailed<T> extends WalletLoad<T> {
  const WalletFailed(this.message);
  final String message;
}

class WalletEmpty<T> extends WalletLoad<T> {
  const WalletEmpty();
}

class WalletReady<T> extends WalletLoad<T> {
  const WalletReady(this.value);
  final T value;
}

class WalletFailure implements Exception {
  const WalletFailure(this.message, {this.outcomeUnknown = false, this.invoiceField});

  final String message;
  final bool outcomeUnknown;
  final InvoiceBuyerField? invoiceField;

  @override
  String toString() => 'WalletFailure($message, unknown: $outcomeUnknown)';
}

abstract interface class TopupWriter {
  Future<TopupRequest> createTopup(int amount, {String? proofName, InvoiceBuyer? invoiceBuyer});
}

abstract class WalletWrites implements TopupWriter {
  Future<WithdrawalRequest> createWithdrawal(int amount);

  Future<void> cancelTopup(String code);

  Future<TopupRequest> reportTopup(String code);

  Future<void> cancelWithdrawal(String code);
}

abstract class WalletSource {
  const WalletSource();

  bool get isSample;

  WalletWrites? get writes;

  TopupWriter? get topupWriter => writes;

  bool get canWrite => writes != null;

  String get notWiredReason => kWalletNotWiredReason;

  int get minTopup => kMinTopup;
  int get minWithdraw => kMinWithdraw;

  bool topupReplayExpired(int amount, {InvoiceBuyer? invoiceBuyer}) => false;

  void clearExpiredTopupReplay(int amount, {InvoiceBuyer? invoiceBuyer}) {}

  Future<WalletLoad<Wallet>> wallet();
  Future<WalletLoad<List<WalletTxn>>> recentTxns();
  Future<WalletLoad<List<WalletTxn>>> txns(TxnFilter filter);

  bool hasMoreTxns(TxnFilter filter) => false;

  Future<WalletLoad<List<WalletTxn>>> moreTxns(TxnFilter filter) async => const WalletReady<List<WalletTxn>>(<WalletTxn>[]);

  Future<WalletLoad<TopupRequest>> topup(String code);
  Future<WalletLoad<WithdrawalRequest>> withdrawal(String code);

  Future<WalletLoad<ReceivingAccount>> bankAccount();

  Future<WalletLoad<BankTransferInfo>> transferInfo();
}

class NotWiredWalletSource extends WalletSource {
  const NotWiredWalletSource();

  @override
  bool get isSample => false;

  @override
  WalletWrites? get writes => null;

  @override
  Future<WalletLoad<Wallet>> wallet() async => WalletNotWired<Wallet>(notWiredReason);

  @override
  Future<WalletLoad<List<WalletTxn>>> recentTxns() async => WalletNotWired<List<WalletTxn>>(notWiredReason);

  @override
  Future<WalletLoad<List<WalletTxn>>> txns(TxnFilter filter) async => WalletNotWired<List<WalletTxn>>(notWiredReason);

  @override
  Future<WalletLoad<TopupRequest>> topup(String code) async => WalletNotWired<TopupRequest>(notWiredReason);

  @override
  Future<WalletLoad<WithdrawalRequest>> withdrawal(String code) async => WalletNotWired<WithdrawalRequest>(notWiredReason);

  @override
  Future<WalletLoad<ReceivingAccount>> bankAccount() async => WalletNotWired<ReceivingAccount>(notWiredReason);

  @override
  Future<WalletLoad<BankTransferInfo>> transferInfo() async => WalletNotWired<BankTransferInfo>(notWiredReason);
}
