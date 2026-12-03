import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../account/account_views.dart';
import '../m02/m02_widgets.dart';
import '../m02/shop_contact.dart';
import '../tokens.dart';
import '../widgets/components.dart';

// "Góp ý": the customer messages 11 on Messenger or Zalo in the other app. These are fixed public contacts of 11, not server data.
const String kContactFacebookUrl = 'https://www.facebook.com/11foodship';
const String kContactFacebookName = '11 | Food & Ship';
const String kContactMessengerUrl = 'https://m.me/11foodship';
const String kContactZaloUrl = 'https://zalo.me/84819111247';
const String kContactZaloDisplay = '0819 111 247';

/// The "Góp ý" row of an Account tab, shown right under "Trợ giúp" for guests and signed-in users alike.
N11ListItem contactUsEntry(BuildContext context, {ContactLauncher launcher = const MethodChannelContactLauncher()}) {
  return N11ListItem(
    key: const Key('open-contact-us'),
    icon: Icons.chat_bubble_outline,
    title: 'Góp ý',
    sub: 'Nhắn cho 11 qua Messenger hoặc Zalo',
    onTap: () => Navigator.of(context).push(n11Route(ContactUsScreen(launcher: launcher))),
  );
}

/// Invites feedback or a bug report, with one card per channel. Opening a link that no app can handle copies the link instead.
class ContactUsScreen extends StatelessWidget {
  const ContactUsScreen({super.key, required this.launcher});

  final ContactLauncher launcher;

  Future<void> _open(BuildContext context, String url, String what) async {
    bool opened = false;
    try {
      opened = await launcher.openUrl(url);
    } on Object {
      opened = false;
    }
    if (opened || !context.mounted) return;
    await Clipboard.setData(ClipboardData(text: url));
    if (context.mounted) m02Toast(context, 'Không mở được $what. Đã sao chép để bạn dán vào ứng dụng khác.');
  }

  @override
  Widget build(BuildContext context) {
    return N11FormScaffold(
      title: 'Góp ý',
      session: null,
      children: <Widget>[
        const Text(
          'Bạn có góp ý hoặc gặp lỗi khi dùng 11Food/11Ship? Hãy nhắn cho 11, chúng tôi sẽ đọc và phản hồi.',
          key: Key('contact-us-intro'),
          style: N11Text.body,
        ),
        const SizedBox(height: N11Space.gap3),
        N11Card(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              const Text(kContactFacebookName, key: Key('contact-us-messenger-name'), style: N11Text.bodyStrong),
              const SizedBox(height: 2),
              const Text('Messenger', style: N11Text.caption),
              const SizedBox(height: N11Space.gap3),
              N11Button(
                key: const Key('contact-us-messenger-button'),
                label: 'Nhắn qua Messenger',
                onPressed: () => _open(context, kContactMessengerUrl, 'Messenger'),
              ),
            ],
          ),
        ),
        const SizedBox(height: N11Space.gap3),
        N11Card(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              const Text('Zalo', style: N11Text.bodyStrong),
              const SizedBox(height: 2),
              const Text(kContactZaloDisplay, key: Key('contact-us-zalo-number'), style: N11Text.body),
              const SizedBox(height: N11Space.gap3),
              N11Button(
                key: const Key('contact-us-zalo-button'),
                label: 'Nhắn qua Zalo',
                onPressed: () => _open(context, kContactZaloUrl, 'Zalo'),
              ),
            ],
          ),
        ),
      ],
    );
  }
}
