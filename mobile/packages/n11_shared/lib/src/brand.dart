import 'package:flutter/material.dart';

import 'tokens.dart';

const String kSharedPackage = 'n11_shared';

enum AppId { food, ship }

class AppBrand {
  const AppBrand({required this.id, required this.name, required this.slogan, required this.logoAsset});

  final AppId id;

  final String name;
  final String slogan;

  final String logoAsset;

  String get logoKey => 'packages/$kSharedPackage/$logoAsset';
}

const AppBrand foodBrand = AppBrand(id: AppId.food, name: '11Food', slogan: 'Thèm là có', logoAsset: 'assets/brand/logo-11food-ui.png');
const AppBrand shipBrand = AppBrand(id: AppId.ship, name: '11Ship', slogan: 'Gọi là có', logoAsset: 'assets/brand/logo-11ship-ui.png');

class BrandLogo extends StatelessWidget {
  const BrandLogo({super.key, required this.brand, this.height = 32});

  final AppBrand brand;
  final double height;

  @override
  Widget build(BuildContext context) {
    return Image.asset(
      brand.logoAsset,
      package: kSharedPackage,
      height: height,
      fit: BoxFit.contain,
      semanticLabel: brand.name,
      errorBuilder: (BuildContext context, Object error, StackTrace? stackTrace) =>
          Text(brand.name, style: N11Text.title.copyWith(fontSize: height * 0.7)),
    );
  }
}
