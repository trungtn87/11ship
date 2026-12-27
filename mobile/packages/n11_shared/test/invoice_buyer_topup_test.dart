import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_shared/testing.dart';

const String walletId = 'a1b2c3d4-0000-4000-8000-000000000001';
const AppConfig config = AppConfig(apiBaseUrl: 'https://api.example.test', deviceEnvironment: 'fixture-env');
const String path = '/v1/driver/wallet/topup-requests';

const Map<String, Object?> kLast = <String, Object?>{'type': 'personal', 'name': 'Nguyễn Văn An', 'national_id': '012345678901', 'address': '12 Lê Lợi, Quận 1', 'email': 'an@example.vn'};

Future<({SessionController session, FakeApiTransport api})> signedIn() async {
  final FakeApiTransport api = FakeApiTransport();
  installAccountRoutes(api);
  final SessionController session = createSessionController(ClientApp.food, config, transport: api, bridge: FakeDeviceBridge());
  await session.start();
  await session.login(phone: '0901234567', password: 'Correct-Horse-9');
  return (session: session, api: api);
}

Map<String, Object?> topupJson() => <String, Object?>{'request_id': walletId, 'amount_requested_vnd': 150000, 'state': 'PENDING', 'version': 1, 'created_at': '2026-10-18T09:00:00.000Z', 'resolved_at': null};

Map<String, Object?> summaryJson(Map<String, Object?> extra) => <String, Object?>{
      'wallet': <String, Object?>{'provisioned': true, 'balance_vnd': 150000, 'held_vnd': 0, 'available_vnd': 150000},
      'limits': <String, Object?>{'topup_min_vnd': 100000, 'withdraw_min_vnd': 15000},
      'driver_status': 'ACTIVE',
      ...extra,
    };

ApiResponse okData(int status, Object? data) => json(status, <String, Object?>{'data': data});

ApiResponse invalid(String? field) => json(400, <String, Object?>{
      'error': <String, Object?>{'code': 'INVOICE_BUYER_INVALID', 'message': 'x', 'request_id': 'r', 'details': <String, Object?>{if (field != null) 'field': field}},
    });

const InvoiceBuyer personal = InvoiceBuyer(type: InvoiceBuyerType.personal, name: 'Nguyễn Văn An', identity: '012345678901', address: '12 Lê Lợi, Quận 1');

class _PromptSource extends SampleWalletSource {
  _PromptSource({this.prompt = const InvoicePrompt(enabled: true), this.failure, this.gate});

  final InvoicePrompt prompt;
  final WalletFailure? failure;
  final Completer<void>? gate;
  final List<InvoiceBuyer?> sent = <InvoiceBuyer?>[];
  int calls = 0;
  bool expired = false;

  @override
  bool topupReplayExpired(int amount, {InvoiceBuyer? invoiceBuyer}) => expired;

  @override
  void clearExpiredTopupReplay(int amount, {InvoiceBuyer? invoiceBuyer}) => expired = false;

  @override
  Future<WalletLoad<Wallet>> wallet() async => WalletReady<Wallet>(Wallet(total: 150000, held: 0, invoicePrompt: prompt));

  @override
  Future<TopupRequest> createTopup(int amount, {String? proofName, InvoiceBuyer? invoiceBuyer}) async {
    calls++;
    sent.add(invoiceBuyer);
    if (gate != null) await gate!.future;
    final WalletFailure? error = failure;
    if (error != null) throw error;
    return super.createTopup(amount, proofName: proofName, invoiceBuyer: invoiceBuyer);
  }
}

Future<void> mount(WidgetTester tester, WalletSource source) async {
  tester.view.physicalSize = const Size(1080, 6200);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MaterialApp(theme: buildN11Theme(), home: TopupAmountScreen(source: source)));
  await tester.pump();
  await tester.pump();
}

Future<void> tapKey(WidgetTester tester, String key) async {
  await tester.ensureVisible(find.byKey(Key(key)));
  await tester.pumpAndSettle();
  await tester.tap(find.byKey(Key(key)));
  await tester.pumpAndSettle();
}

Future<void> typeKey(WidgetTester tester, String key, String text) async {
  await tester.enterText(find.byKey(Key(key)), text);
  await tester.pump();
}

Future<void> fillPersonal(WidgetTester tester, {String name = 'Nguyễn Văn An', String id = '012345678901', String address = '12 Lê Lợi, Quận 1', String email = ''}) async {
  await typeKey(tester, 'invoice-name', name);
  await typeKey(tester, 'invoice-identity', id);
  await typeKey(tester, 'invoice-address', address);
  await typeKey(tester, 'invoice-email', email);
}

void main() {
  group('checking the buyer on the phone, same rules as the server', () {
    InvoiceBuyerCheck check({InvoiceBuyerType type = InvoiceBuyerType.personal, String name = 'An', String identity = '012345678901', String address = 'HCM', String email = ''}) =>
        checkInvoiceBuyer(type: type, name: name, identity: identity, address: address, email: email);

    test('accepts a clean buyer and trims, collapses spaces, drops an empty email', () {
      final InvoiceBuyerCheck result = check(name: '  Nguyễn   Văn  An  ', address: ' 12  Lê Lợi ', email: '  ');
      expect(result.errors, isEmpty);
      expect(result.buyer!.name, 'Nguyễn Văn An');
      expect(result.buyer!.address, '12 Lê Lợi');
      expect(result.buyer!.email, isNull);
    });

    test('name 100, address 200, email 100 counted in characters, accents included', () {
      expect(check(name: 'Ế' * 100).errors, isEmpty);
      expect(check(name: 'Ế' * 101).errors.keys, <InvoiceBuyerField>[InvoiceBuyerField.name]);
      expect(check(address: 'ệ' * 200).errors, isEmpty);
      expect(check(address: 'ệ' * 201).errors.keys, <InvoiceBuyerField>[InvoiceBuyerField.address]);
      expect(check(email: '${'a' * 90}@example.com').errors.keys, <InvoiceBuyerField>[InvoiceBuyerField.email]);
    });

    test('national id is exactly 12 digits; tax code is 10, 12 or 10-3 digits', () {
      for (final String bad in <String>['', '12345678901', '1234567890123', '01234567890a']) {
        expect(check(identity: bad).errors.keys, <InvoiceBuyerField>[InvoiceBuyerField.identity], reason: bad);
      }
      for (final String good in <String>['0101234567', '010123456789', '0101234567-001']) {
        expect(check(type: InvoiceBuyerType.company, identity: good).errors, isEmpty, reason: good);
      }
      for (final String bad in <String>['01012345678', '0101234567-01', '0101234567001', '0101234567-']) {
        expect(check(type: InvoiceBuyerType.company, identity: bad).errors.keys, <InvoiceBuyerField>[InvoiceBuyerField.identity], reason: bad);
      }
      expect(check(type: InvoiceBuyerType.company, identity: '012345678901').errors, isEmpty);
      expect(check(identity: '0101234567').errors.keys, <InvoiceBuyerField>[InvoiceBuyerField.identity]);
    });

    test('email follows the server: dots, hyphens, TLD length', () {
      for (final String bad in <String>['a@b..com', 'a@.example.com', 'a@b.com.', '.a@b.com', 'a.@b.com', 'a..b@b.com', 'a@-b.com', 'a@b-.com', 'a@b.c', 'a@b', 'a@b@c.com']) {
        expect(check(email: bad).errors.keys, <InvoiceBuyerField>[InvoiceBuyerField.email], reason: bad);
      }
      for (final String good in <String>['a@b.com', 'a.b+c@mail.example.co.uk', 'A_b-c@sub.domain-x.vn']) {
        expect(check(email: good).errors, isEmpty, reason: good);
      }
    });

    test('control characters and empty required fields are refused', () {
      expect(check(name: 'a\nb').errors.keys, <InvoiceBuyerField>[InvoiceBuyerField.name]);
      expect(check(name: ' ', address: '', identity: '').errors.keys.toSet(), <InvoiceBuyerField>{InvoiceBuyerField.name, InvoiceBuyerField.address, InvoiceBuyerField.identity});
    });

    test('toJson sends only the fields of the chosen type and leaves email out when empty', () {
      expect(personal.toJson(), <String, Object?>{'type': 'personal', 'name': 'Nguyễn Văn An', 'national_id': '012345678901', 'address': '12 Lê Lợi, Quận 1'});
      final InvoiceBuyer company = check(type: InvoiceBuyerType.company, identity: '0101234567', email: 'ke@toan.vn').buyer!;
      expect(company.toJson(), <String, Object?>{'type': 'company', 'name': 'An', 'tax_code': '0101234567', 'address': 'HCM', 'email': 'ke@toan.vn'});
    });

    test('the fingerprint is stable, differs when any detail changes and shows no personal text', () {
      final InvoiceBuyer same = check().buyer!;
      expect(same.fingerprint, check().buyer!.fingerprint);
      expect(check(name: 'Bình').buyer!.fingerprint, isNot(same.fingerprint));
      expect(check(email: 'a@b.com').buyer!.fingerprint, isNot(same.fingerprint));
      expect(same.fingerprint, matches(RegExp(r'^[0-9a-f]{24}$')));
    });
  });

  group('what the wallet answer says', () {
    test('missing fields, false or a non-bool mean no prompt', () {
      for (final Map<String, Object?> data in <Map<String, Object?>>[
        <String, Object?>{},
        <String, Object?>{'invoice_prompt_enabled': false, 'last_invoice_buyer': kLast},
        <String, Object?>{'invoice_prompt_enabled': 'true'},
        <String, Object?>{'invoice_prompt_enabled': 1},
      ]) {
        final InvoicePrompt prompt = InvoicePrompt.fromWallet(data);
        expect(prompt.enabled, isFalse);
        expect(prompt.last, isNull);
      }
    });

    test('a last buyer of the wrong shape is ignored and does not turn the prompt off', () {
      for (final Object? bad in <Object?>[5, 'x', <String, Object?>{'type': 'robot'}, <String, Object?>{...kLast, 'national_id': '123'}, <String, Object?>{...kLast, 'name': 7}, <String, Object?>{...kLast, 'email': 5}]) {
        final InvoicePrompt prompt = InvoicePrompt.fromWallet(<String, Object?>{'invoice_prompt_enabled': true, 'last_invoice_buyer': bad});
        expect(prompt.enabled, isTrue);
        expect(prompt.last, isNull, reason: '$bad');
      }
      expect(InvoicePrompt.fromWallet(<String, Object?>{'invoice_prompt_enabled': true, 'last_invoice_buyer': kLast}).last!.name, 'Nguyễn Văn An');
    });

    test('the shipper wallet and the shop overview both carry it', () async {
      final t = await signedIn();
      t.api.routes['GET /v1/driver/wallet'] = (String m, String p, Map<String, String> h, String b) async =>
          okData(200, summaryJson(<String, Object?>{'invoice_prompt_enabled': true, 'last_invoice_buyer': kLast}));
      final WalletLoad<Wallet> load = await HttpWalletSource(session: t.session).wallet();
      expect((load as WalletReady<Wallet>).value.invoicePrompt.enabled, isTrue);
      final ShopWalletOverview shop = ShopWalletOverview.fromJson(<String, Object?>{
        'month': '2026-12-01',
        'can_accept_orders': true,
        'balance_vnd': 0,
        'month_fees_vnd': 0,
        'arrears_vnd': 0,
        'promo_remaining_vnd': 0,
        'topup_min_vnd': 50000,
        'invoice_prompt_enabled': true,
        'last_invoice_buyer': null,
      });
      expect(shop.invoicePrompt.enabled, isTrue);
      expect(shop.invoicePrompt.last, isNull);
    });
  });

  group('sending it', () {
    test('without a buyer the body and the key are exactly as before', () async {
      final t = await signedIn();
      final HttpWalletSource source = HttpWalletSource(session: t.session);
      t.api.routes['POST $path'] = (String m, String p, Map<String, String> h, String b) async => okData(201, topupJson());
      await source.createTopup(150000);
      expect(jsonDecode(t.api.to('POST', path).single.body) as Map<String, Object?>, <String, Object?>{'amount_vnd': 150000});
    });

    test('with a buyer the body carries invoice_buyer; same info after a lost network reuses the key, changed info takes a new one', () async {
      final t = await signedIn();
      final HttpWalletSource source = HttpWalletSource(session: t.session);
      t.api.routes['POST $path'] = (String m, String p, Map<String, String> h, String b) async => throw const AuthFailure(AuthFailureKind.unknownOutcome);
      await expectLater(source.createTopup(150000, invoiceBuyer: personal), throwsA(isA<WalletFailure>().having((WalletFailure f) => f.outcomeUnknown, 'unknown', isTrue)));
      await expectLater(source.createTopup(150000, invoiceBuyer: personal), throwsA(isA<WalletFailure>()));
      const InvoiceBuyer changed = InvoiceBuyer(type: InvoiceBuyerType.personal, name: 'Nguyễn Văn An', identity: '012345678901', address: '99 Hai Bà Trưng');
      await expectLater(source.createTopup(150000, invoiceBuyer: changed), throwsA(isA<WalletFailure>()));
      await expectLater(source.createTopup(150000), throwsA(isA<WalletFailure>()));
      final List<RecordedRequest> posts = t.api.to('POST', path);
      expect(jsonDecode(posts[0].body)['invoice_buyer'], personal.toJson());
      expect(posts[1].headers['idempotency-key'], posts[0].headers['idempotency-key']);
      expect(posts[2].headers['idempotency-key'], isNot(posts[0].headers['idempotency-key']));
      expect(posts[3].headers['idempotency-key'], isNot(posts[0].headers['idempotency-key']));
      expect((jsonDecode(posts[3].body) as Map<String, Object?>).containsKey('invoice_buyer'), isFalse);
      for (final RecordedRequest post in posts) {
        expect(post.headers['idempotency-key'], isNot(contains('Nguyễn')));
        expect(post.headers['idempotency-key'], isNot(contains('012345678901')));
      }
    });

    test('an expired replay is tracked per buyer, and clearing it frees only that buyer', () async {
      final t = await signedIn();
      final HttpWalletSource source = HttpWalletSource(session: t.session);
      t.api.routes['POST $path'] = (String m, String p, Map<String, String> h, String b) async => apiError(409, 'IDEMPOTENCY_REPLAY_EXPIRED');
      await expectLater(source.createTopup(150000, invoiceBuyer: personal), throwsA(isA<WalletFailure>()));
      expect(source.topupReplayExpired(150000, invoiceBuyer: personal), isTrue);
      expect(source.topupReplayExpired(150000), isFalse);
      expect(source.topupReplayExpired(120000, invoiceBuyer: personal), isFalse);
      source.clearExpiredTopupReplay(150000, invoiceBuyer: personal);
      expect(source.topupReplayExpired(150000, invoiceBuyer: personal), isFalse);
    });

    test('INVOICE_BUYER_INVALID names the field; an unknown field gets the general sentence', () async {
      final t = await signedIn();
      final HttpWalletSource source = HttpWalletSource(session: t.session);
      final Map<String, InvoiceBuyerField?> cases = <String, InvoiceBuyerField?>{
        'invoice_buyer.name': InvoiceBuyerField.name,
        'invoice_buyer.national_id': InvoiceBuyerField.identity,
        'invoice_buyer.tax_code': InvoiceBuyerField.identity,
        'invoice_buyer.address': InvoiceBuyerField.address,
        'invoice_buyer.email': InvoiceBuyerField.email,
        'invoice_buyer.type': null,
        'invoice_buyer': null,
        'something.else': null,
      };
      for (final MapEntry<String, InvoiceBuyerField?> entry in cases.entries) {
        t.api.routes['POST $path'] = (String m, String p, Map<String, String> h, String b) async => invalid(entry.key);
        await expectLater(source.createTopup(150000, invoiceBuyer: personal), throwsA(isA<WalletFailure>().having((WalletFailure f) => f.invoiceField, entry.key, entry.value).having((WalletFailure f) => f.outcomeUnknown, 'unknown', isFalse)));
      }
      t.api.routes['POST $path'] = (String m, String p, Map<String, String> h, String b) async => invalid(null);
      await expectLater(source.createTopup(150000, invoiceBuyer: personal), throwsA(isA<WalletFailure>().having((WalletFailure f) => f.message, 'message', contains('Thông tin hóa đơn chưa hợp lệ'))));
    });
  });

  group('the Nạp tiền flow in steps', () {
    Future<void> pump(WidgetTester tester, WalletSource source, {double scale = 1, double keyboard = 0, Size size = const Size(1080, 6200)}) async {
      tester.view.physicalSize = size;
      tester.view.devicePixelRatio = 3;
      tester.view.viewInsets = FakeViewPadding(bottom: keyboard * 3);
      addTearDown(tester.view.reset);
      await tester.pumpWidget(MaterialApp(
        theme: buildN11Theme(),
        builder: (BuildContext c, Widget? w) => MediaQuery(data: MediaQuery.of(c).copyWith(textScaler: TextScaler.linear(scale)), child: w!),
        home: Builder(builder: (BuildContext context) => Scaffold(body: TextButton(key: const Key('open-topup'), onPressed: () => Navigator.of(context).push(n11Route(TopupAmountScreen(source: source))), child: const Text('mở')))),
      ));
      await tester.tap(find.byKey(const Key('open-topup')));
      await tester.pumpAndSettle();
    }

    Future<void> toInfo(WidgetTester tester) async {
      await tapKey(tester, 'invoice-want');
      await typeKey(tester, 'topup-amount', '150000');
      await tapKey(tester, 'topup-continue');
    }

    Future<void> toReview(WidgetTester tester, {String email = ''}) async {
      await toInfo(tester);
      await fillPersonal(tester, email: email);
      await tapKey(tester, 'invoice-next');
    }

    bool onHost(WidgetTester tester) => find.byKey(const Key('open-topup')).hitTestable().evaluate().isNotEmpty;

    testWidgets('an old server: no question, the button creates at once with no buyer', (WidgetTester tester) async {
      final _PromptSource source = _PromptSource(prompt: InvoicePrompt.off);
      await pump(tester, source);
      expect(find.byKey(const Key('invoice-section')), findsNothing);
      await typeKey(tester, 'topup-amount', '150000');
      await tapKey(tester, 'topup-continue');
      expect(source.sent, <InvoiceBuyer?>[null]);
    });

    testWidgets('page 1 has the question and no input field; "Không lấy" is chosen and creates at once', (WidgetTester tester) async {
      final _PromptSource source = _PromptSource();
      await pump(tester, source);
      expect(find.text('Bạn có muốn lấy hóa đơn không?'), findsOneWidget);
      expect(find.text('Hóa đơn vẫn được xuất cho người tiêu dùng, không ghi tên bạn.'), findsOneWidget);
      expect(find.byKey(const Key('invoice-name')), findsNothing);
      expect(find.text('Tạo yêu cầu nạp'), findsOneWidget);
      await typeKey(tester, 'topup-amount', '150000');
      await tapKey(tester, 'topup-continue');
      expect(source.sent, <InvoiceBuyer?>[null]);
      expect(find.byKey(const Key('topup-cancel')), findsOneWidget);
    });

    testWidgets('"Lấy hóa đơn" turns the button into "Tiếp tục", checks the amount, then opens page 2 without calling the server', (WidgetTester tester) async {
      final _PromptSource source = _PromptSource();
      await pump(tester, source);
      await tapKey(tester, 'invoice-want');
      expect(find.text('Tiếp tục'), findsOneWidget);
      expect(find.text('Tạo yêu cầu nạp'), findsNothing);
      await tapKey(tester, 'topup-continue');
      expect(find.text('Hãy nhập số tiền muốn nạp.'), findsOneWidget);
      expect(find.byKey(const Key('invoice-name')), findsNothing);
      await typeKey(tester, 'topup-amount', '150000');
      await tapKey(tester, 'topup-continue');
      expect(find.text('Thông tin hóa đơn'), findsOneWidget);
      expect(find.byKey(const Key('invoice-identity')), findsOneWidget);
      expect(tester.widget<TextField>(find.byKey(const Key('invoice-identity'))).keyboardType, TextInputType.number);
      expect(source.calls, 0);
    });

    testWidgets('page 2 marks every wrong field and scrolls to the first wrong one on a short screen', (WidgetTester tester) async {
      final _PromptSource source = _PromptSource();
      await pump(tester, source);
      await toInfo(tester);
      tester.view.physicalSize = const Size(1080, 1500);
      await tester.pumpAndSettle();
      await typeKey(tester, 'invoice-name', 'Nguyễn Văn An');
      await typeKey(tester, 'invoice-identity', '012345678901');
      await typeKey(tester, 'invoice-address', '12 Lê Lợi');
      await typeKey(tester, 'invoice-email', 'a@b..com');
      await tapKey(tester, 'invoice-next');
      await tester.pumpAndSettle();
      expect(find.text('Email chưa đúng. Có thể để trống.'), findsOneWidget);
      expect(find.text('Kiểm tra và xác nhận'), findsNothing);
      final Rect email = tester.getRect(find.byKey(const Key('invoice-email')));
      expect(email.top >= 0 && email.bottom <= 1500 / 3, isTrue, reason: '$email');
      await typeKey(tester, 'invoice-name', '');
      await typeKey(tester, 'invoice-identity', '123');
      await tapKey(tester, 'invoice-next');
      await tester.pumpAndSettle();
      expect(find.text('Nhập họ tên người mua.'), findsOneWidget);
      expect(find.text('Số định danh cá nhân gồm đúng 12 số.'), findsOneWidget);
      expect(tester.getRect(find.byKey(const Key('invoice-name'))).top >= 0, isTrue);
      expect(source.calls, 0);
    });

    testWidgets('page 3 only reads: amount, type, name, id, address, email (empty = "Không có"), nothing cut, and the server is not called yet', (WidgetTester tester) async {
      final _PromptSource source = _PromptSource();
      await pump(tester, source);
      await tapKey(tester, 'invoice-want');
      await typeKey(tester, 'topup-amount', '150000');
      await tapKey(tester, 'topup-continue');
      const String longName = 'Nguyễn Thị Thanh Hương Trần Lê Phạm Hoàng Vũ Đặng Bùi Đỗ Ngô Dương Lý';
      const String longAddress = 'Số 123, Đường Nguyễn Thị Minh Khai, Phường Võ Thị Sáu, Quận 3, Thành phố Hồ Chí Minh, Việt Nam';
      await fillPersonal(tester, name: longName, address: longAddress);
      await tapKey(tester, 'invoice-next');
      expect(find.text('Kiểm tra và xác nhận'), findsOneWidget);
      expect(tester.widget<Text>(find.byKey(const Key('review-amount'))).data, '150.000đ');
      expect(tester.widget<Text>(find.byKey(const Key('review-type'))).data, 'Cá nhân');
      expect(tester.widget<Text>(find.byKey(const Key('review-name'))).data, longName);
      expect(tester.widget<Text>(find.byKey(const Key('review-identity'))).data, '012345678901');
      expect(tester.widget<Text>(find.byKey(const Key('review-address'))).data, longAddress);
      expect(tester.widget<Text>(find.byKey(const Key('review-address'))).maxLines, isNull);
      expect(tester.widget<Text>(find.byKey(const Key('review-email'))).data, 'Không có');
      expect(find.text('Kiểm tra kỹ: thông tin in lên hóa đơn không tự sửa được sau khi xuất.'), findsOneWidget);
      expect(find.byKey(const Key('invoice-name')), findsNothing);
      expect(source.calls, 0);
    });

    testWidgets('a company shows its tax code on page 3 and sends no personal field', (WidgetTester tester) async {
      final _PromptSource source = _PromptSource();
      await pump(tester, source);
      await toInfo(tester);
      await tapKey(tester, 'invoice-type-company');
      await typeKey(tester, 'invoice-name', 'Công ty TNHH An Phát');
      await typeKey(tester, 'invoice-identity', '0101234567-001');
      await typeKey(tester, 'invoice-address', '1 Pasteur');
      await typeKey(tester, 'invoice-email', 'ketoan@anphat.vn');
      await tapKey(tester, 'invoice-next');
      expect(tester.widget<Text>(find.byKey(const Key('review-type'))).data, 'Doanh nghiệp');
      expect(find.text('Mã số thuế'), findsOneWidget);
      expect(tester.widget<Text>(find.byKey(const Key('review-email'))).data, 'ketoan@anphat.vn');
      await tapSoft(tester, 'invoice-confirm');
      final Map<String, Object?> json = source.sent.single!.toJson();
      expect(json['tax_code'], '0101234567-001');
      expect(json.containsKey('national_id'), isFalse);
    });

    testWidgets('going back from 3 to 2 to 1 keeps everything; switching to "Không lấy" then creates at once with no buyer', (WidgetTester tester) async {
      final _PromptSource source = _PromptSource();
      await pump(tester, source);
      await toReview(tester, email: 'an@example.vn');
      await tapKey(tester, 'invoice-edit');
      expect(find.text('Thông tin hóa đơn'), findsOneWidget);
      expect(tester.widget<TextField>(find.byKey(const Key('invoice-name'))).controller!.text, 'Nguyễn Văn An');
      expect(tester.widget<TextField>(find.byKey(const Key('invoice-email'))).controller!.text, 'an@example.vn');
      await back(tester);
      await tester.pumpAndSettle();
      expect(tester.widget<TextField>(find.byKey(const Key('topup-amount'))).controller!.text, '150000');
      expect(find.text('Tiếp tục'), findsOneWidget);
      await tapKey(tester, 'topup-continue');
      expect(tester.widget<TextField>(find.byKey(const Key('invoice-identity'))).controller!.text, '012345678901');
      await back(tester);
      await tester.pumpAndSettle();
      await tapKey(tester, 'invoice-none');
      expect(find.text('Tạo yêu cầu nạp'), findsOneWidget);
      await tapKey(tester, 'topup-continue');
      expect(source.sent, <InvoiceBuyer?>[null]);
    });

    testWidgets('confirming creates once with the buyer and lands on the request; Back from there leaves the whole flow', (WidgetTester tester) async {
      final _PromptSource source = _PromptSource();
      await pump(tester, source);
      await toReview(tester);
      await tapSoft(tester, 'invoice-confirm');
      expect(source.sent.single!.toJson(), personal.toJson());
      expect(find.byKey(const Key('topup-cancel')), findsOneWidget);
      await back(tester);
      await tester.pumpAndSettle();
      expect(onHost(tester), isTrue);
      expect(find.byKey(const Key('topup-amount')), findsNothing);
      expect(find.byKey(const Key('invoice-confirm')), findsNothing);
      expect(find.byKey(const Key('invoice-name')), findsNothing);
    });

    testWidgets('Back from the request after "Không lấy" also leaves the flow', (WidgetTester tester) async {
      final _PromptSource source = _PromptSource();
      await pump(tester, source);
      await typeKey(tester, 'topup-amount', '150000');
      await tapKey(tester, 'topup-continue');
      await back(tester);
      await tester.pumpAndSettle();
      expect(onHost(tester), isTrue);
    });

    testWidgets('a field the server rejects sends the user back to page 2 with that field marked and everything kept', (WidgetTester tester) async {
      final _PromptSource source = _PromptSource(failure: const WalletFailure('Hãy sửa ô được đánh dấu.', invoiceField: InvoiceBuyerField.address));
      await pump(tester, source);
      await toReview(tester, email: 'an@example.vn');
      await tapSoft(tester, 'invoice-confirm');
      expect(find.text('Thông tin hóa đơn'), findsOneWidget);
      expect(find.text('Máy chủ báo ô này chưa hợp lệ. Hãy sửa lại.'), findsOneWidget);
      expect(tester.widget<TextField>(find.byKey(const Key('invoice-name'))).controller!.text, 'Nguyễn Văn An');
      expect(tester.widget<TextField>(find.byKey(const Key('invoice-email'))).controller!.text, 'an@example.vn');
    });

    testWidgets('a lost network stays on page 3 with the details, and pressing again sends the same buyer', (WidgetTester tester) async {
      final _PromptSource source = _PromptSource(failure: const WalletFailure('Mất kết nối.', outcomeUnknown: true));
      await pump(tester, source);
      await toReview(tester);
      await tapSoft(tester, 'invoice-confirm');
      expect(find.text('Mất kết nối.'), findsOneWidget);
      expect(find.byKey(const Key('review-name')), findsOneWidget);
      await tapSoft(tester, 'invoice-confirm');
      expect(source.sent.length, 2);
      expect(source.sent[0]!.fingerprint, source.sent[1]!.fingerprint);
    });

    testWidgets('while sending the buttons are locked, a second press does nothing and Back is refused', (WidgetTester tester) async {
      final Completer<void> gate = Completer<void>();
      final _PromptSource source = _PromptSource(gate: gate);
      await pump(tester, source);
      await toReview(tester);
      await tester.tap(find.byKey(const Key('invoice-confirm')));
      await tester.pump();
      await tester.tap(find.byKey(const Key('invoice-confirm')), warnIfMissed: false);
      await tester.pump();
      expect(source.calls, 1);
      expect(tester.widget<N11Button>(find.byKey(const Key('invoice-edit'))).onPressed, isNull);
      await back(tester);
      await tester.pump();
      expect(find.byKey(const Key('invoice-confirm')), findsOneWidget);
      gate.complete();
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('topup-cancel')), findsOneWidget);
    });

    testWidgets('an expired earlier request asks "Tạo yêu cầu nạp mới?" on page 3: No keeps the page, Yes creates', (WidgetTester tester) async {
      final _PromptSource source = _PromptSource()..expired = true;
      await pump(tester, source);
      await toReview(tester);
      await tapSoft(tester, 'invoice-confirm');
      expect(find.text('Tạo yêu cầu nạp mới?'), findsOneWidget);
      await tapSoft(tester, 'confirm-no');
      expect(source.calls, 0);
      expect(tester.widget<N11Button>(find.byKey(const Key('invoice-confirm'))).onPressed, isNotNull);
      await tapSoft(tester, 'invoice-confirm');
      await tapSoft(tester, 'confirm-yes');
      expect(source.calls, 1);
      expect(find.byKey(const Key('topup-cancel')), findsOneWidget);
    });

    testWidgets('the last buyer fills page 2 and can be edited; a malformed one leaves it empty', (WidgetTester tester) async {
      final _PromptSource source = _PromptSource(prompt: InvoicePrompt.fromWallet(<String, Object?>{'invoice_prompt_enabled': true, 'last_invoice_buyer': kLast}));
      await pump(tester, source);
      await toInfo(tester);
      expect(tester.widget<TextField>(find.byKey(const Key('invoice-name'))).controller!.text, 'Nguyễn Văn An');
      await typeKey(tester, 'invoice-address', '5 Pasteur');
      await tapKey(tester, 'invoice-next');
      await tapSoft(tester, 'invoice-confirm');
      expect(source.sent.single!.address, '5 Pasteur');
      expect(source.sent.single!.email, 'an@example.vn');
    });

    testWidgets('a malformed last buyer leaves page 2 empty', (WidgetTester tester) async {
      final _PromptSource broken = _PromptSource(prompt: InvoicePrompt.fromWallet(<String, Object?>{'invoice_prompt_enabled': true, 'last_invoice_buyer': <String, Object?>{'type': 'x'}}));
      await pump(tester, broken);
      await toInfo(tester);
      expect(tester.widget<TextField>(find.byKey(const Key('invoice-name'))).controller!.text, '');
    });

    testWidgets('wide text, a low screen and the keyboard up do not overflow on pages 1, 2 and 3', (WidgetTester tester) async {
      final _PromptSource source = _PromptSource();
      await pump(tester, source, scale: 1.6, keyboard: 300, size: const Size(900, 1700));
      await toInfo(tester);
      await typeKey(tester, 'invoice-name', 'Công ty Trách nhiệm hữu hạn Thương mại và Dịch vụ Vận tải Nguyễn Thị Thanh Hương');
      await typeKey(tester, 'invoice-identity', '0101234567');
      await typeKey(tester, 'invoice-address', 'Số 123, Đường Nguyễn Thị Minh Khai, Phường Võ Thị Sáu, Quận 3, Thành phố Hồ Chí Minh');
      await tapKey(tester, 'invoice-type-company');
      await typeKey(tester, 'invoice-identity', '0101234567');
      expect(tester.takeException(), isNull);
      await tapKey(tester, 'invoice-next');
      expect(tester.takeException(), isNull);
      expect(find.byKey(const Key('invoice-confirm')), findsOneWidget);
    });
  });
}

Future<void> back(WidgetTester tester) async {
  await Navigator.of(tester.element(find.byType(Scaffold).last)).maybePop();
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 500));
}

Future<void> tapSoft(WidgetTester tester, String key) async {
  await tester.ensureVisible(find.byKey(Key(key)));
  await tester.pump(const Duration(milliseconds: 400));
  await tester.tap(find.byKey(Key(key)));
  for (int i = 0; i < 6; i++) {
    await tester.pump(const Duration(milliseconds: 150));
  }
}
