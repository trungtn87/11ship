import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_shared/src/wallet/shop_wallet_screen.dart';

import 'wallet_http_views_test.dart' show signedIn, mount, ok, id;

void main() {
  testWidgets('Quán tạo yêu cầu theo mức nạp của máy chủ, nhận QR và tự cập nhật khi ghi có', (tester) async {
    final t = await signedIn();
    const base = '/v1/shop/me/wallet';
    var created = false;
    var confirmed = false;
    Map<String, Object?> request() => {
          'request_id': id,
          'amount_vnd': 123456,
          'state': confirmed ? 'CONFIRMED' : 'PENDING',
          'transfer_code': 'NAPA1B2C3D4E5',
          'created_at': '2028-02-10T01:00:00Z',
          'version': confirmed ? 2 : 1,
        };
    t.api.routes['GET $base'] = (m, p, h, b) async => ok(200, {
          'balance_vnd': confirmed ? 123456 : 0,
          'month_fees_vnd': 1000,
          'arrears_vnd': 5000,
          'promo_remaining_vnd': 2000,
          'month': '2028-02-01',
          'can_accept_orders': confirmed,
          'topup_min_vnd': 123456,
        });
    t.api.routes['GET $base/topup-requests'] = (m, p, h, b) async => ok(200, {
          'requests': [if (created) request()]
        });
    t.api.routes['GET $base/topup-receiving-accounts'] = (m, p, h, b) async => ok(200, {
          'accounts': [
            {'bank_id': 'MB', 'account_number': '0123456789', 'account_holder': 'TAI KHOAN THU'}
          ]
        });
    t.api.routes['POST $base/topup-requests'] = (m, p, h, b) async {
      created = true;
      return ok(201, request());
    };
    t.api.routes['GET $base/topup-requests/$id'] = (m, p, h, b) async => ok(200, request());
    await mount(tester, ShopWalletScreen(source: HttpShopWalletSource(t.session)));
    expect(find.text('Đang bị chặn nhận đơn'), findsOneWidget);
    expect(find.textContaining('29/2/2028 (giờ Việt Nam)'), findsOneWidget);
    expect(find.text('Chưa có yêu cầu nạp'), findsOneWidget);
    await tester.tap(find.text('Nạp tiền'));
    await tester.pumpAndSettle();
    final amount = find.byKey(const Key('topup-amount'));
    final submit = find.byKey(const Key('topup-continue'));
    await tester.enterText(amount, '123455');
    await tester.tap(submit);
    await tester.pump();
    expect(t.api.to('POST', '$base/topup-requests'), isEmpty);
    await tester.enterText(amount, '123456');
    await tester.tap(submit);
    await tester.pumpAndSettle();
    expect(t.api.to('POST', '$base/topup-requests').single.headers['idempotency-key'], isNotEmpty);
    expect(find.byKey(const Key('topup-vietqr')), findsOneWidget);
    expect(find.text('NAPA1B2C3D4E5'), findsOneWidget);
    expect(find.byKey(const Key('topup-cancel')), findsNothing);
    expect(find.byKey(const Key('topup-reported')), findsNothing);
    confirmed = true;
    await tester.pump(const Duration(seconds: 7));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('topup-new-balance')), findsOneWidget);
    expect(find.byKey(const Key('topup-vietqr')), findsNothing);
    await tester.tap(find.byTooltip('Quay lại'));
    await tester.pumpAndSettle();
    expect(find.text('Đang bị chặn nhận đơn'), findsNothing);
    expect(find.textContaining('Đã ghi có'), findsOneWidget);
    confirmed = false;
    await tester.tap(find.text('Cập nhật phí dịch vụ'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Chờ chuyển tiền'), findsOneWidget);
    confirmed = true;
    await tester.pump(const Duration(seconds: 7));
    await tester.pumpAndSettle();
    expect(find.textContaining('Đã ghi có'), findsOneWidget);
    await tester.tap(find.textContaining('Đã ghi có'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('topup-new-balance')), findsOneWidget);
  });

  testWidgets('Quán nhận được lý do chặn và đường dẫn bằng lời khi xác nhận đơn', (tester) async {
    await mount(tester, const Scaffold(body: M07FailureBanner(failure: M07Failure(M07FailureKind.refused, code: 'SHOP_WALLET_DEBT_BLOCKED'))));
    expect(find.textContaining('không đủ để thanh toán nợ phí'), findsOneWidget);
    expect(find.textContaining('Mở Phí dịch vụ'), findsNothing);
    await mount(tester, const FeatureScope(walletUiEnabled: true,
        child: Scaffold(body: M07FailureBanner(failure: M07Failure(M07FailureKind.refused, code: 'SHOP_WALLET_DEBT_BLOCKED')))));
    expect(find.textContaining('Mở Phí dịch vụ'), findsOneWidget);
  });

  testWidgets('Quán lấy hóa đơn: 3 trang, tạo ở trang xác nhận, Quay lại từ chi tiết về thẳng ví', (tester) async {
    final t = await signedIn();
    const base = '/v1/shop/me/wallet';
    Map<String, Object?> request() => {
          'request_id': id,
          'amount_vnd': 123456,
          'state': 'PENDING',
          'transfer_code': 'NAPA1B2C3D4E5',
          'created_at': '2028-02-10T01:00:00Z',
          'version': 1,
        };
    t.api.routes['GET $base'] = (m, p, h, b) async => ok(200, {
          'balance_vnd': 0,
          'month_fees_vnd': 0,
          'arrears_vnd': 0,
          'promo_remaining_vnd': 0,
          'month': '2028-02-01',
          'can_accept_orders': true,
          'topup_min_vnd': 100000,
          'invoice_prompt_enabled': true,
        });
    t.api.routes['GET $base/topup-requests'] = (m, p, h, b) async => ok(200, {'requests': []});
    t.api.routes['GET $base/topup-receiving-accounts'] = (m, p, h, b) async => ok(200, {
          'accounts': [
            {'bank_id': 'MB', 'account_number': '0123456789', 'account_holder': 'TAI KHOAN THU'}
          ]
        });
    t.api.routes['POST $base/topup-requests'] = (m, p, h, b) async {
      return ok(201, request());
    };
    t.api.routes['GET $base/topup-requests/$id'] = (m, p, h, b) async => ok(200, request());
    await mount(tester, ShopWalletScreen(source: HttpShopWalletSource(t.session)));
    await tester.tap(find.text('Nạp tiền'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('topup-amount')), '123456');
    await tester.tap(find.byKey(const Key('invoice-want')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('topup-continue')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('invoice-name')), 'Nguyễn Văn An');
    await tester.enterText(find.byKey(const Key('invoice-identity')), '012345678901');
    await tester.enterText(find.byKey(const Key('invoice-address')), '12 Lê Lợi');
    await tester.tap(find.byKey(const Key('invoice-next')));
    await tester.pumpAndSettle();
    expect(t.api.to('POST', '$base/topup-requests'), isEmpty);
    await tester.tap(find.byKey(const Key('invoice-confirm')));
    await tester.pumpAndSettle();
    expect(t.api.to('POST', '$base/topup-requests').single.body, contains('invoice_buyer'));
    expect(find.byKey(const Key('topup-vietqr')), findsOneWidget);
    await tester.tap(find.byTooltip('Quay lại'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('topup-amount')), findsNothing);
    expect(find.byKey(const Key('invoice-confirm')), findsNothing);
    expect(find.byKey(const Key('invoice-name')), findsNothing);
    expect(find.text('Nạp tiền'), findsWidgets);
  });
}
