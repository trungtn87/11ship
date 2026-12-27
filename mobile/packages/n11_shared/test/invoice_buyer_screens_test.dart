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
    tester.view.physicalSize = const Size(720, 3000);
    tester.view.devicePixelRatio = 2;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(RepaintBoundary(key: boundary, child: MaterialApp(debugShowCheckedModeBanner: false, theme: buildN11Theme(), home: TopupAmountScreen(source: _Source()))));
    await tester.pump();
    await tester.pump();
    await tester.enterText(find.byKey(const Key('topup-amount')), '150000');
    await tester.pump();
  }

  Future<void> tap(WidgetTester tester, String key) async {
    await tester.tap(find.byKey(Key(key)));
    await tester.pumpAndSettle();
  }

  testWidgets('screenshots of the invoice question', skip: out == null, (WidgetTester tester) async {
    await open(tester);
    await shot(tester, 'invoice-1-khong-lay');
    await tap(tester, 'invoice-want');
    await tester.enterText(find.byKey(const Key('invoice-name')), 'Nguyễn Văn An');
    await tester.enterText(find.byKey(const Key('invoice-identity')), '012345678901');
    await tester.enterText(find.byKey(const Key('invoice-address')), '12 Lê Lợi, Phường Bến Nghé, Quận 1, Thành phố Hồ Chí Minh');
    await tester.pump();
    await shot(tester, 'invoice-2-ca-nhan');
    await tap(tester, 'invoice-type-company');
    await tester.enterText(find.byKey(const Key('invoice-name')), 'Công ty TNHH Thương mại và Dịch vụ Vận tải Nguyễn Thị Thanh Hương');
    await tester.enterText(find.byKey(const Key('invoice-identity')), '12345');
    await tester.enterText(find.byKey(const Key('invoice-address')), '');
    await tester.enterText(find.byKey(const Key('invoice-email')), 'ketoan@@congty');
    await tester.pump();
    await tap(tester, 'topup-continue');
    await shot(tester, 'invoice-3-doanh-nghiep-loi');
  });
}
