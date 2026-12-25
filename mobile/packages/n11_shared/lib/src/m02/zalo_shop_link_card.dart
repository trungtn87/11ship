import 'package:flutter/material.dart';

import '../account/api_client.dart';
import '../m07/tracking_link_share.dart';
import '../tokens.dart';
import '../widgets/components.dart';

typedef ZaloLinkFetch = Future<ApiResponse> Function();

String zaloShopLinkText(String url) => 'Mời bạn xem menu và đặt món tại quán mình: $url';

class ZaloShopLinkCard extends StatefulWidget {
  const ZaloShopLinkCard({super.key, required this.fetch});

  final ZaloLinkFetch fetch;

  @override
  State<ZaloShopLinkCard> createState() => _ZaloShopLinkCardState();
}

class _ZaloShopLinkCardState extends State<ZaloShopLinkCard> {
  bool _busy = false;
  String? _message;

  Future<void> _send() async {
    if (_busy) {
      return;
    }
    setState(() {
      _busy = true;
      _message = null;
    });
    String? message;
    try {
      final ApiResponse response = await widget.fetch();
      final Object? data = response.status == 200 ? response.data : null;
      final Object? url = data is Map ? data['url'] : null;
      final Object? enabled = data is Map ? data['enabled'] : null;
      if (data == null) {
        message = 'Chưa lấy được link. Hãy thử lại sau.';
      } else if (enabled != true || url is! String || url.isEmpty) {
        message = 'Link Zalo của quán chưa được bật. Hãy báo quản trị 11Food.';
      } else {
        await shareText(zaloShopLinkText(url), 'Menu quán');
      }
    } catch (_) {
      message = 'Chưa lấy được link. Hãy thử lại sau.';
    }
    if (!mounted) {
      return;
    }
    setState(() {
      _busy = false;
      _message = message;
    });
  }

  @override
  Widget build(BuildContext context) {
    return N11Card(
      key: const Key('zalo-link-card'),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          const Text('Gửi menu cho khách qua Zalo', style: N11Text.title),
          const SizedBox(height: N11Space.gap1),
          const Text('Khách mở link là xem menu và đặt món ngay trong Zalo, không cần tải app.', style: N11Text.caption),
          const SizedBox(height: N11Space.gap3),
          N11Button(key: const Key('zalo-link-send'), label: 'Gửi link menu', icon: Icons.send_outlined, loading: _busy, onPressed: _busy ? null : _send),
          if (_message != null) Padding(padding: const EdgeInsets.only(top: N11Space.gap2), child: Text(_message!, key: const Key('zalo-link-message'), style: N11Text.caption)),
        ],
      ),
    );
  }
}
