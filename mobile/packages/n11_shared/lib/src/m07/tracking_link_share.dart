import 'package:flutter/foundation.dart';
import 'package:share_plus/share_plus.dart';

typedef TrackingLinkSender = Future<void> Function(String text, String subject);

Future<void> _systemShare(String text, String subject) async {
  await SharePlus.instance.share(ShareParams(text: text, subject: subject));
}

@visibleForTesting
TrackingLinkSender trackingLinkSender = _systemShare;

String trackingShareText(String url) => 'Bạn có thể theo dõi đơn giao hàng tại: $url';

Future<void> shareTrackingLink(String url) => trackingLinkSender(trackingShareText(url), 'Theo dõi đơn giao hàng');

String absoluteTrackingUrl(String raw) => raw.startsWith('http') ? raw : 'https://11ship.app${raw.startsWith('/') ? '' : '/'}$raw';

Future<void> shareText(String text, String subject) => trackingLinkSender(text, subject);
