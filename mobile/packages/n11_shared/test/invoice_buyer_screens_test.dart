import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';

class _Source extends SampleWalletSource {
  @override
  Future<WalletLoad<Wallet>> wallet() async => const WalletReady<Wallet>(Wallet(total: 150000, held: 0, invoicePrompt: InvoicePrompt(enabled: true)));
}

void main() {
  final String? out = Platform.environment['N11_SCREENSHOTS'];
  final GlobalKey boundary = GlobalKey();

  setUpAll(() async {
    if (out == null) return;
    final FontLoader loader = FontLoader('packages/n11_shared/PlusJakartaSans');
    for (final String w in <String>['Regular', 'Medium', 'SemiBold', 'Bold', 'ExtraBold']) {
      final Uint8List bytes = File('assets/fonts/PlusJakartaSans-$w.ttf').readAsBytesSync();
      loader.addFont(Future<ByteData>.value(ByteData.sublistView(bytes)));
    }
    await loader.load();
    final FontLoader icons = FontLoader('MaterialIcons');
    icons.addFont(rootBundle.load('fonts/MaterialIcons-Regular.otf'));
    await icons.load();
  });

  Future<void> shot(WidgetTester tester, String name) async {
    final RenderRepaintBoundary object = tester.renderObject(find.byKey(boundary));
    final ui.Image image = (await tester.runAsync(() => object.toImage(pixelRatio: 2)))!;
    final ByteData? data = await tester.runAsync<ByteData?>(() => image.toByteData(format: ui.ImageByteFormat.png));
    Directory(out!).createSync(recursive: true);
    File('$out/$name.png').writeAsBytesSync(data!.buffer.asUint8List());
  }

  Future<void> open(WidgetTester tester) async {
    tester.view.physicalSize = const Size(720, 1480);
    tester.view.devicePixelRatio = 2;
    addTearDown(tester.view.reset);
    final _Source source = _Source();
    await tester.pumpWidget(RepaintBoundary(
      key: boundary,
      child: MaterialApp(
        debugShowCheckedModeBanner: false,
        theme: buildN11Theme(),
        home: Builder(builder: (BuildContext context) => Scaffold(body: TextButton(key: const Key('open'), onPressed: () => Navigator.of(context).push(n11Route(TopupAmountScreen(source: source))), child: const Text('mở')))),
      ),
    ));
    await tester.tap(find.byKey(const Key('open')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('topup-amount')), '150000');
    await tester.pump();
  }

  Future<void> tap(WidgetTester tester, String key) async {
    await tester.ensureVisible(find.byKey(Key(key)));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(Key(key)));
    await tester.pumpAndSettle();
  }

  Future<void> type(WidgetTester tester, String key, String text) async {
    await tester.enterText(find.byKey(Key(key)), text);
    await tester.pump();
  }

  testWidgets('screenshots of the invoice steps', skip: out == null, (WidgetTester tester) async {
    await open(tester);
    await shot(tester, 'invoice-1a-trang1-khong-lay');
    await tap(tester, 'invoice-want');
    await shot(tester, 'invoice-1b-trang1-lay-hoa-don');
    await tap(tester, 'topup-continue');
    await type(tester, 'invoice-name', 'Nguyễn Văn An');
    await type(tester, 'invoice-identity', '012345678901');
    await type(tester, 'invoice-address', '12 Lê Lợi, Phường Bến Nghé, Quận 1, Thành phố Hồ Chí Minh');
    await shot(tester, 'invoice-2a-trang2-ca-nhan');
    await tap(tester, 'invoice-next');
    await shot(tester, 'invoice-3a-trang3-ca-nhan');
    await tap(tester, 'invoice-edit');
    await tap(tester, 'invoice-type-company');
    await type(tester, 'invoice-name', 'Công ty TNHH Thương mại và Dịch vụ Vận tải Nguyễn Thị Thanh Hương');
    await type(tester, 'invoice-identity', '12345');
    await type(tester, 'invoice-address', '');
    await type(tester, 'invoice-email', 'ketoan@@congty');
    await tap(tester, 'invoice-next');
    await shot(tester, 'invoice-2b-trang2-doanh-nghiep-loi');
    await type(tester, 'invoice-identity', '0101234567-001');
    await type(tester, 'invoice-address', 'Số 123, Đường Nguyễn Thị Minh Khai, Phường Võ Thị Sáu, Quận 3, Thành phố Hồ Chí Minh, Việt Nam');
    await type(tester, 'invoice-email', 'ketoan@thanhhuong.vn');
    await tap(tester, 'invoice-next');
    await shot(tester, 'invoice-3b-trang3-doanh-nghiep-dai');
  });
}
