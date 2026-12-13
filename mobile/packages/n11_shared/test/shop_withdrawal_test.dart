import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_shared/src/wallet/shop_withdrawal_screen.dart';

import 'wallet_http_views_test.dart' show id, mount, ok, signedIn, withdrawal;

void main() {
  const base = '/v1/shop/me/wallet';
  const fields = {
    'bank_code': 'VCB',
    'account_number': '00123456',
    'account_holder': 'AN'
  };
  final bank = {
    'bank_name': 'Vietcombank',
    'account_number_masked': '****3456',
    'account_holder': 'AN',
    'verification_state': 'UNVERIFIED'
  };

  test('Bank and options parse strictly and require a verified destination',
      () {
    final raw = {
      'bank': bank,
      'max_withdrawable_vnd': 42000,
      'min_withdrawal_vnd': 10000,
      'can_withdraw': true
    };
    final options = ShopWithdrawalOptions.parse(raw);
    expect(options.maximum, 42000);
    expect(options.allowed, isFalse);
    expect(options.bank!.label, 'Chờ Admin xác minh');
    expect(ShopBank.parse({'bank': null}), isNull);
    expect(() => ShopBank.parse({}), throwsFormatException);
    expect(
        () => ShopBank.parse({
              'bank': {...bank, 'verification_state': 'OTHER'}
            }),
        throwsFormatException);
  });

  test(
      'OTP delivery is read live; bank save, create and cancellation replay identical commands after lost responses',
      () async {
    final t = await signedIn();
    final source = HttpShopWalletSource(t.session);
    Future<void> replay(String method, String path, Map<String, Object?> body,
        Future<dynamic> Function() send) async {
      t.api.failNext = const AuthFailure(AuthFailureKind.unknownOutcome);
      await expectLater(
          send(),
          throwsA(isA<WalletFailure>()
              .having((e) => e.outcomeUnknown, 'unknown', true)));
      await send();
      final calls = t.api.to(method, path);
      expect(calls, hasLength(2));
      expect(calls.first.headers['idempotency-key'], isNotEmpty);
      expect(calls.last.headers['idempotency-key'],
          calls.first.headers['idempotency-key']);
      for (final call in calls) {
        expect(jsonDecode(call.body), body);
      }
    }

    t.api.routes['POST $base/bank/otp'] = (m, p, h, b) async =>
        ok(200, {'verification_id': id, 'delivery_status': 'FAILED'});
    await replay('POST', '$base/bank/otp', fields,
        () => source.requestBankCode({...fields}));
    t.api.routes['GET /v1/auth/phone-verifications/$id'] =
        (m, p, h, b) async => ok(200, {'delivery_status': 'SENT'});
    expect(await source.bankDelivery(id), 'SENT');
    t.api.routes['POST $base/bank/otp/verify'] = (m, p, h, b) async {
      expect(jsonDecode(b), {'verification_id': id, 'otp': '012345'});
      return ok(200, {'verification_token': 'test-proof'});
    };
    final proof = await source.verifyBankCode(id, '012345');
    t.api.routes['PUT $base/bank'] =
        (m, p, h, b) async => ok(200, {'bank': bank});
    await replay('PUT', '$base/bank', {...fields, 'verification_token': proof},
        () => source.saveBank(fields, proof));
    t.api.routes['POST $base/withdrawals'] =
        (m, p, h, b) async => ok(201, withdrawal('PENDING'));
    await replay('POST', '$base/withdrawals', {'amount_vnd': 50000},
        () => source.requestWithdrawal(50000));
    t.api.routes['GET $base/withdrawals/$id'] =
        (m, p, h, b) async => ok(200, {...withdrawal('PENDING'), 'version': 7});
    final result =
        await source.withdrawal(id) as WalletReady<WithdrawalRequest>;
    t.api.routes['POST $base/withdrawals/$id/cancel'] =
        (m, p, h, b) async => ok(200, withdrawal('CANCELLED'));
    await replay(
        'POST',
        '$base/withdrawals/$id/cancel',
        {'expected_version': 7},
        () => source.cancelShopWithdrawal(result.value));
  });

  testWidgets(
      'Bank form uses live delivery and retries PUT without consuming the OTP twice',
      (tester) async {
    final t = await signedIn();
    t.api.routes['GET $base/bank'] = (m, p, h, b) async =>
        ok(200, {'bank': t.api.to('PUT', '$base/bank').isEmpty ? null : bank});
    t.api.routes['GET /v1/driver/banks'] = (m, p, h, b) async => ok(200, {
          'banks': [
            {'code': 'VCB', 'name': 'Vietcombank'}
          ]
        });
    t.api.routes['POST $base/bank/otp'] = (m, p, h, b) async =>
        ok(200, {'verification_id': id, 'delivery_status': 'FAILED'});
    t.api.routes['GET /v1/auth/phone-verifications/$id'] =
        (m, p, h, b) async => ok(200, {'delivery_status': 'SENT'});
    t.api.routes['POST $base/bank/otp/verify'] =
        (m, p, h, b) async => ok(200, {'verification_token': 'proof'});
    t.api.routes['PUT $base/bank'] = (m, p, h, b) async {
      if (t.api.to(m, p).length == 1) {
        throw const AuthFailure(AuthFailureKind.unknownOutcome);
      }
      return ok(200, {'bank': bank});
    };
    await mount(
        tester,
        FeatureScope(
            walletUiEnabled: true,
            child: ShopWithdrawalScreen(
                source: HttpShopWalletSource(t.session),
                page: ShopWalletPage.bank)));
    await tester.tap(find.byKey(const Key('bank-code')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Vietcombank').last);
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('bank-number')), '00123456');
    await tester.enterText(find.byKey(const Key('bank-holder')), 'AN');
    await tester.pump();
    await tester.tap(find.text('Nhận mã xác nhận'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('bank-otp')), '012345');
    await tester.pump();
    for (int attempt = 0; attempt < 2; attempt++) {
      await tester.tap(find.text('Xác nhận và lưu tài khoản'));
      await tester.pumpAndSettle();
    }
    expect(t.api.to('POST', '$base/bank/otp/verify'), hasLength(1));
    final puts = t.api.to('PUT', '$base/bank');
    expect(puts, hasLength(2));
    expect(puts.first.headers['idempotency-key'],
        puts.last.headers['idempotency-key']);
    expect(find.text('Chờ Admin xác minh'), findsOneWidget);
  });

  testWidgets(
      'Missing flag locks all three shop pages before the first wallet read',
      (tester) async {
    final t = await signedIn();
    for (final page in [
      ShopWalletPage.bank,
      ShopWalletPage.withdraw,
      ShopWalletPage.history
    ]) {
      await mount(
          tester,
          ShopWithdrawalScreen(
              source: HttpShopWalletSource(t.session), page: page));
      expect(find.text('Sắp có'), findsOneWidget);
    }
    expect(t.api.requests.where((r) => r.path.startsWith(base)), isEmpty);
  });
}
