import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../config.dart';
import '../tokens.dart';
import 'session_controller.dart';

const String kPrivacyPagePath = '/chinh-sach-quyen-rieng-tu';
const String kTermsPagePath = '/dieu-khoan-su-dung';

Uri? legalOriginOf(SessionController session) {
  final String? base = session.apiBaseUrl;
  return base == null ? null : parseApiBaseUrl(base);
}

Uri? legalPageUri(Uri? origin, String path) => origin?.replace(path: path);

class LegalPageLauncher {
  const LegalPageLauncher({MethodChannel? channel}) : _channel = channel;

  final MethodChannel? _channel;

  MethodChannel get _c => _channel ?? const MethodChannel('vn.eleven.n11/launch');

  Future<bool> open(Uri url) async {
    try {
      return await _c.invokeMethod<bool>('browse', <String, Object?>{'url': url.toString()}) ?? false;
    } on PlatformException {
      return false;
    } on MissingPluginException {
      return false;
    }
  }
}

class LegalPageLinks extends StatelessWidget {
  const LegalPageLinks({super.key, required this.origin, this.launcher = const LegalPageLauncher()});

  final Uri? origin;
  final LegalPageLauncher launcher;

  @override
  Widget build(BuildContext context) {
    final Uri? privacy = legalPageUri(origin, kPrivacyPagePath);
    final Uri? terms = legalPageUri(origin, kTermsPagePath);
    if (privacy == null || terms == null) {
      return const SizedBox.shrink();
    }
    return Wrap(
      spacing: 8,
      runSpacing: 4,
      children: <Widget>[
        TextButton(
          key: const Key('legal-link-privacy'),
          onPressed: () => _open(context, privacy),
          child: const Text('Chính sách quyền riêng tư', style: N11Text.link),
        ),
        TextButton(
          key: const Key('legal-link-terms'),
          onPressed: () => _open(context, terms),
          child: const Text('Điều khoản sử dụng', style: N11Text.link),
        ),
      ],
    );
  }

  Future<void> _open(BuildContext context, Uri url) async {
    final ScaffoldMessengerState? messenger = ScaffoldMessenger.maybeOf(context);
    if (await launcher.open(url)) {
      return;
    }
    await Clipboard.setData(ClipboardData(text: url.toString()));
    messenger?.showSnackBar(const SnackBar(content: Text('Không mở được trình duyệt. Đã chép liên kết.')));
  }
}
