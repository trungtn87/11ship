import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../guide/guide_robot.dart';
import '../m02/m02_widgets.dart';
import '../m02/shop_contact.dart';
import '../tokens.dart';
import '../widgets/components.dart';
import 'help_articles.dart';

const String kHelpPhoneDial = '+84819111247';
const String kHelpPhoneDisplay = '0819 111 247';
const String kHelpEmail = '11foodship@gmail.com';

class HelpRobotBubble extends StatelessWidget {
  const HelpRobotBubble({super.key, required this.text, this.robotSize = 56});

  final String text;
  final double robotSize;

  @override
  Widget build(BuildContext context) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.center,
      children: <Widget>[
        GuideRobot(size: robotSize),
        const SizedBox(width: N11Space.gap3),
        Expanded(
          child: Semantics(
            container: true,
            label: 'Robot 11 nói: $text',
            excludeSemantics: true,
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: N11Space.gap4, vertical: N11Space.gap3),
              decoration: BoxDecoration(
                color: N11Colors.white,
                border: Border.all(color: N11Colors.line),
                borderRadius: const BorderRadius.only(
                  topLeft: Radius.circular(4),
                  topRight: Radius.circular(kRadiusCard),
                  bottomLeft: Radius.circular(kRadiusCard),
                  bottomRight: Radius.circular(kRadiusCard),
                ),
              ),
              child: Text(text, key: const Key('help-bubble'), style: N11Text.body),
            ),
          ),
        ),
      ],
    );
  }
}

class HelpPopularGrid extends StatelessWidget {
  const HelpPopularGrid({super.key, required this.articles, required this.onOpen});

  final List<HelpArticle> articles;
  final ValueChanged<HelpArticle> onOpen;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (BuildContext context, BoxConstraints box) {
        final bool wide = box.maxWidth >= 300 && MediaQuery.textScalerOf(context).scale(16) <= 20;
        final double width = wide ? (box.maxWidth - N11Space.gap3) / 2 : box.maxWidth;
        return Wrap(
          spacing: N11Space.gap3,
          runSpacing: N11Space.gap3,
          children: <Widget>[
            for (final HelpArticle article in articles)
              SizedBox(
                width: width,
                child: Semantics(
                  button: true,
                  label: article.title,
                  excludeSemantics: true,
                  onTap: () => onOpen(article),
                  child: Material(
                    color: N11Colors.yellowSoft,
                    borderRadius: BorderRadius.circular(kRadiusCard),
                    child: InkWell(
                      key: Key('help-popular-${article.id}'),
                      borderRadius: BorderRadius.circular(kRadiusCard),
                      onTap: () => onOpen(article),
                      child: ConstrainedBox(
                        constraints: const BoxConstraints(minHeight: 64),
                        child: Padding(
                          padding: const EdgeInsets.all(N11Space.gap3),
                          child: Row(
                            children: <Widget>[
                              const Icon(Icons.lightbulb_outline, size: 22, color: N11Colors.yellowStrong),
                              const SizedBox(width: N11Space.gap2),
                              Expanded(child: Text(article.title, style: N11Text.bodyStrong)),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
          ],
        );
      },
    );
  }
}

class HelpContactFooter extends StatelessWidget {
  const HelpContactFooter({super.key, this.launcher = const MethodChannelContactLauncher()});

  final ContactLauncher launcher;

  Future<void> _call(BuildContext context) async {
    bool opened = false;
    try {
      opened = await launcher.dial(kHelpPhoneDial);
    } on Object {
      opened = false;
    }
    if (opened || !context.mounted) return;
    await Clipboard.setData(const ClipboardData(text: '0819111247'));
    if (context.mounted) m02Toast(context, 'Không mở được cuộc gọi. Đã sao chép số $kHelpPhoneDisplay để bạn gọi.');
  }

  Future<void> _copyEmail(BuildContext context) async {
    await Clipboard.setData(const ClipboardData(text: kHelpEmail));
    if (context.mounted) m02Toast(context, 'Đã sao chép email $kHelpEmail');
  }

  @override
  Widget build(BuildContext context) {
    return N11List(
      title: 'Chưa được? Liên hệ hỗ trợ',
      children: <Widget>[
        N11ListItem(
          key: const Key('help-contact-phone'),
          icon: Icons.call_outlined,
          title: 'Gọi $kHelpPhoneDisplay',
          sub: 'Bấm để gọi cho 11',
          onTap: () => _call(context),
        ),
        N11ListItem(
          key: const Key('help-contact-email'),
          icon: Icons.mail_outline,
          title: kHelpEmail,
          sub: 'Bấm để sao chép email',
          onTap: () => _copyEmail(context),
        ),
      ],
    );
  }
}
