import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:image/image.dart' as img;
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_shared/testing.dart';
import 'package:n11_shared/src/flows/shop_logo_data.dart';
import 'package:n11_shared/src/flows/shop_logo_widgets.dart';

import 'm02_shop_views_test.dart' show harness, tapKey;

const String png = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAAEklEQVR4nGN8tEOeAQaYGJAAACppAb0V3EgsAAAAAElFTkSuQmCC';
const ShopLogoData banner = ShopLogoData(contentType: 'image/png', encoded: png);

ShopMenuView menuView({String? bannerUrl, Uint8List? bannerBytes}) => ShopMenuView(
      name: 'Ốc 11',
      address: '12 Phố Kim Đồng',
      availabilityReason: 'ONLINE',
      serverNow: null,
      hours: emptyWeek(),
      categories: const <PublicCategory>[],
      bannerUrl: bannerUrl,
      bannerBytes: bannerBytes,
    );

Uint8List noisePng(int width, int height) {
  final Random random = Random(11);
  final img.Image image = img.Image(width: width, height: height);
  for (final img.Pixel pixel in image) {
    pixel.setRgb(random.nextInt(256), random.nextInt(256), random.nextInt(256));
  }
  return img.encodePng(image);
}

void main() {
  test('a banner above 1 MB becomes a smaller JPEG, a small one is untouched, junk is refused', () async {
    final PickedImage small = PickedImage(bytes: base64Decode(png), contentType: 'image/png');
    expect(await encodeShopBanner(small), same(small));

    final Uint8List large = noisePng(1600, 900);
    expect(large.length, greaterThan(shopLogoMaxBytes));
    final PickedImage encoded = await encodeShopBanner(PickedImage(bytes: large, contentType: 'image/png'));
    expect(encoded.contentType, 'image/jpeg');
    expect(encoded.bytes.length, lessThanOrEqualTo(shopLogoMaxBytes));
    final img.Image decoded = img.decodeJpg(encoded.bytes)!;
    expect((decoded.width, decoded.height), (1280, 720));

    await expectLater(
      encodeShopBanner(PickedImage(bytes: Uint8List(shopLogoMaxBytes + 1), contentType: 'image/png')),
      throwsA(isA<ShopLogoException>()),
    );
  });

  testWidgets('the banner is saved only when it changed, and removal sends null', (WidgetTester tester) async {
    final h = await harness(tester);
    final ShopOpsController ops = h.flows.ops;
    await ops.load();
    expect(ops.profileDirty, isFalse);

    ops.setBanner(banner);
    expect(ops.profileDirty, isTrue);
    expect(await ops.saveProfile(), isTrue);
    expect(h.server.effects.last['banner'], banner.toWire());
    expect(h.server.effects.last.containsKey('logo'), isFalse);
    expect(ops.overview!.banner, banner);

    ops.profile.name = 'Ốc 12';
    expect(await ops.saveProfile(), isTrue);
    expect(h.server.effects.last.containsKey('banner'), isFalse);
    expect(ops.overview!.banner, banner);

    ops.setBanner(null);
    expect(await ops.saveProfile(), isTrue);
    expect(h.server.effects.last.containsKey('banner'), isTrue);
    expect(h.server.effects.last['banner'], isNull);
    expect(ops.overview!.banner, isNull);
  });

  testWidgets('pick without cropping, refuse a picture that cannot be shrunk, remove; disabled keeps the banner', (WidgetTester tester) async {
    final h = await harness(tester);
    final FakeImagePicker picker = FakeImagePicker()..next = PickedImage(bytes: base64Decode(png), contentType: 'image/png');
    ShopLogoData? value;
    await tester.pumpWidget(MaterialApp(theme: buildN11Theme(), home: StatefulBuilder(builder: (BuildContext context, StateSetter set) => Scaffold(body: ShopBannerField(
      value: value, picker: picker, session: h.session, onChanged: (ShopLogoData? next) => set(() => value = next),
    )))));
    await tapKey(tester, 'shop-banner-pick');
    expect(value, banner);
    expect(tester.widget<AspectRatio>(find.byType(AspectRatio)).aspectRatio, 16 / 9);

    picker.next = PickedImage(bytes: Uint8List(shopLogoMaxBytes + 1), contentType: 'image/jpeg');
    await tapKey(tester, 'shop-banner-pick');
    await tester.runAsync(() async { await Future<void>.delayed(const Duration(seconds: 1)); });
    await tester.pumpAndSettle();
    expect(value, banner);
    expect(find.text('Không thể xử lý ảnh dưới 1 MB. Vui lòng chọn ảnh khác.'), findsOneWidget);

    picker.next = null;
    await tapKey(tester, 'shop-banner-pick');
    expect(value, banner);
    await tapKey(tester, 'shop-banner-remove');
    expect(value, isNull);

    await tester.pumpWidget(MaterialApp(home: Scaffold(body: ShopBannerField(value: banner, picker: picker, session: h.session, enabled: false, onChanged: (_) => fail('disabled')))));
    expect(tester.widget<N11Button>(find.byKey(const Key('shop-banner-pick'))).onPressed, isNull);
    expect(tester.widget<TextButton>(find.byKey(const Key('shop-banner-remove'))).onPressed, isNull);
  });

  testWidgets('the shop page shows the owner banner above the name, or the default cover', (WidgetTester tester) async {
    await tester.pumpWidget(MaterialApp(theme: buildN11Theme(), home: Scaffold(body: SingleChildScrollView(child: ShopMenuContent(view: menuView(), preview: false, onHours: () {})))));
    expect(find.byKey(const Key('shop-view-banner-default')), findsOneWidget);
    await tester.pumpWidget(MaterialApp(theme: buildN11Theme(), home: Scaffold(body: SingleChildScrollView(child: ShopMenuContent(view: menuView(bannerBytes: base64Decode(png)), preview: false, onHours: () {})))));
    final Finder shown = find.byKey(const Key('shop-view-banner'));
    expect(shown, findsOneWidget);
    expect(find.byKey(const Key('shop-view-banner-default')), findsNothing);
    expect(tester.getTopLeft(shown).dy, lessThan(tester.getTopLeft(find.byKey(const Key('shop-view-name'))).dy));
  });

  test('banner refusals have their own message', () {
    for (final String code in <String>['INVALID_SHOP_BANNER', 'SHOP_BANNER_TOO_LARGE']) {
      expect(shopLogoFailureText(AuthFailure(AuthFailureKind.badRequest, code: code)), 'Banner không hợp lệ hoặc vượt dung lượng cho phép.');
    }
  });
}
