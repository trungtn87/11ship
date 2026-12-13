import 'vn_mobile_prefixes.g.dart';

const String kInvalidMobileMessage = 'Số điện thoại không hợp lệ. Hãy nhập số di động Việt Nam.';

final RegExp _vietnamNumber = RegExp(r'^(?:\+84|84|0)([0-9]{9})$');

String? normalizeVnMobile(String input, {List<String> prefixes = vnMobilePrefixes}) {
  final RegExpMatch? match = _vietnamNumber.firstMatch(input.trim());
  if (match == null) {
    return null;
  }
  final String subscriber = match.group(1)!;
  final String national = '0$subscriber';
  for (final String prefix in prefixes) {
    if (national.startsWith(prefix)) {
      return '+84$subscriber';
    }
  }
  return null;
}

bool isVnMobile(String input, {List<String> prefixes = vnMobilePrefixes}) => normalizeVnMobile(input, prefixes: prefixes) != null;

String? otpPhoneError(String value) {
  if (value.trim().isEmpty) {
    return 'Nhập số điện thoại.';
  }
  return isVnMobile(value) ? null : kInvalidMobileMessage;
}
