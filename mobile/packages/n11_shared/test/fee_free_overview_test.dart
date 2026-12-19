import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';

Map<String, Object?> _json([Object? free]) => <String, Object?>{
      'month': '2026-12-01',
      'can_accept_orders': true,
      'balance_vnd': 0,
      'month_fees_vnd': 0,
      'arrears_vnd': 0,
      'promo_remaining_vnd': 0,
      'topup_min_vnd': 50000,
      if (free != null) 'fee_free_now': free,
    };

void main() {
  test('fee_free_now true is read, missing or non-bool counts as false', () {
    expect(ShopWalletOverview.fromJson(_json(true)).feeFreeNow, isTrue);
    expect(ShopWalletOverview.fromJson(_json(false)).feeFreeNow, isFalse);
    expect(ShopWalletOverview.fromJson(_json()).feeFreeNow, isFalse);
    expect(ShopWalletOverview.fromJson(_json('')).feeFreeNow, isFalse);
  });
}
