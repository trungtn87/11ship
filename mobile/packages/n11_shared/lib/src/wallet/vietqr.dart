
import 'wallet_models.dart';

const Map<String, String> kNapasBinByBankCode = <String, String>{
  'MB': '970422',
};

String? napasBinOf(String? bankCode) => bankCode == null ? null : kNapasBinByBankCode[bankCode.toUpperCase()];

int crc16Ccitt(String data) {
  int crc = 0xFFFF;
  for (final int unit in data.codeUnits) {
    crc ^= (unit & 0xFF) << 8;
    for (int bit = 0; bit < 8; bit++) {
      crc = (crc & 0x8000) != 0 ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
    }
  }
  return crc;
}

String _tlv(String id, String value) => '$id${value.length.toString().padLeft(2, '0')}$value';

String? buildVietQrPayload({required String napasBin, required String accountNumber, required int amount, required String content}) {
  final String account = accountNumber.replaceAll(' ', '');
  if (!RegExp(r'^[0-9]{6}$').hasMatch(napasBin) || !RegExp(r'^[0-9]{4,19}$').hasMatch(account) || amount < 1 || !RegExp(r'^[A-Z0-9]{1,25}$').hasMatch(content)) {
    return null;
  }
  final String merchant = _tlv('00', 'A000000727') + _tlv('01', _tlv('00', napasBin) + _tlv('01', account)) + _tlv('02', 'QRIBFTTA');
  final String body = '000201'
      '010212'
      '${_tlv('38', merchant)}'
      '${_tlv('53', '704')}'
      '${_tlv('54', amount.toString())}'
      '${_tlv('58', 'VN')}'
      '${_tlv('62', _tlv('08', content))}'
      '6304';
  final String crc = crc16Ccitt(body).toRadixString(16).toUpperCase().padLeft(4, '0');
  return '$body$crc';
}

String? vietQrForTopup(BankTransferInfo info, TopupRequest request) {
  final String? content = request.transferCode ?? info.content;
  final String? bin = napasBinOf(info.bankCode);
  if (content == null || bin == null) {
    return null;
  }
  return buildVietQrPayload(napasBin: bin, accountNumber: info.accountNumber, amount: request.amount, content: content);
}
