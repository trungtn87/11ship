import 'package:flutter/material.dart';

import '../account/account_views.dart';
import '../account/session_controller.dart';
import '../tokens.dart';
import '../widgets/components.dart';
import '../guide/guide_controller.dart';
import '../m02/shop_contact.dart';
import 'help_articles.dart';
import 'help_search.dart';
import 'help_widgets.dart';

HelpRole helpRoleFor(SessionController session, HelpApp app) {
  if (session.status != SessionStatus.signedIn) {
    return HelpRole.guest;
  }
  if (app == HelpApp.ship) {
    return HelpRole.shipper;
  }
  return session.identity?.activeRole == 'SHOP_OWNER' ? HelpRole.shopOwner : HelpRole.customer;
}

N11ListItem helpCenterEntry(BuildContext context, {required SessionController session, required HelpApp app}) {
  return N11ListItem(
    key: const Key('open-help-center'),
    icon: Icons.help_outline,
    title: 'Trợ giúp',
    sub: 'Hướng dẫn các việc thường gặp',
    onTap: () => Navigator.of(context).push(n11Route(HelpCenterScreen(app: app, role: helpRoleFor(session, app)))),
  );
}

class HelpCenterScreen extends StatefulWidget {
  const HelpCenterScreen({super.key, required this.app, required this.role, this.launcher = const MethodChannelContactLauncher()});

  final HelpApp app;
  final HelpRole role;
  final ContactLauncher launcher;

  @override
  State<HelpCenterScreen> createState() => _HelpCenterScreenState();
}

class _HelpCenterScreenState extends State<HelpCenterScreen> {
  final TextEditingController _search = TextEditingController();

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  void _open(HelpArticle article) {
    Navigator.of(context).push(n11Route(HelpArticleScreen(article: article, launcher: widget.launcher)));
  }

  @override
  Widget build(BuildContext context) {
    final List<HelpArticle> visible = helpArticlesFor(app: widget.app, role: widget.role);
    final bool searching = _search.text.trim().isNotEmpty;
    final List<HelpArticle> found = searchHelpArticles(visible, _search.text);
    final List<HelpArticle> popular = helpPopularFor(visible, app: widget.app, role: widget.role);
    final Map<String, List<HelpArticle>> byGroup = <String, List<HelpArticle>>{};
    for (final HelpArticle article in found) {
      byGroup.putIfAbsent(article.group, () => <HelpArticle>[]).add(article);
    }

    return N11FormScaffold(
      title: 'Trợ giúp',
      session: null,
      children: <Widget>[
        if (!searching) const HelpRobotBubble(text: 'Chào bạn! Mình là robot 11. Bạn cần mình giúp việc gì nè?'),
        N11Field(
          fieldKey: const Key('help-search'),
          label: 'Tìm trợ giúp',
          placeholder: 'Ví dụ: đặt món, mật khẩu',
          controller: _search,
          onChanged: () => setState(() {}),
        ),
        if (!searching && popular.isNotEmpty) ...<Widget>[
          const Text('Việc hay làm', style: N11Text.bodyStrong),
          HelpPopularGrid(articles: popular, onOpen: _open),
        ],
        if (!searching && GuideScope.maybeOf(context) != null)
          N11List(
            children: <Widget>[
              N11ListItem(
                key: const Key('help-replay-guide'),
                icon: Icons.smart_toy_outlined,
                title: 'Xem lại hướng dẫn',
                sub: 'Robot chỉ bạn từng bước ngay trên màn hình',
                onTap: () => GuideScope.maybeOf(context)?.restart(),
              ),
            ],
          ),
        if (found.isEmpty)
          const N11StateBlock(
            key: Key('help-empty'),
            kind: StateKind.warn,
            icon: Icons.search_off,
            title: 'Không tìm thấy bài phù hợp',
            text: 'Thử từ khóa khác, ví dụ "đặt món" hoặc "mật khẩu".',
          )
        else ...<Widget>[
          if (!searching) const Text('Tất cả bài', style: N11Text.bodyStrong),
          for (final MapEntry<String, List<HelpArticle>> section in byGroup.entries)
            N11List(
              title: section.key,
              children: <Widget>[
                for (final HelpArticle article in section.value)
                  N11ListItem(
                    key: Key('help-article-${article.id}'),
                    icon: Icons.article_outlined,
                    title: article.title,
                    onTap: () => _open(article),
                  ),
              ],
            ),
        ],
        if (!searching || found.isEmpty) HelpContactFooter(launcher: widget.launcher),
      ],
    );
  }
}

class HelpArticleScreen extends StatelessWidget {
  const HelpArticleScreen({super.key, required this.article, this.launcher = const MethodChannelContactLauncher()});

  final HelpArticle article;
  final ContactLauncher launcher;

  @override
  Widget build(BuildContext context) {
    return N11FormScaffold(
      title: article.title,
      session: null,
      children: <Widget>[
        HelpRobotBubble(text: article.intro, robotSize: 48),
        N11Card(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              for (int i = 0; i < article.steps.length; i++)
                Padding(
                  padding: EdgeInsets.only(bottom: i == article.steps.length - 1 ? 0 : N11Space.gap3),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: <Widget>[
                      Container(
                        key: Key('help-step-number-${i + 1}'),
                        width: 24,
                        height: 24,
                        alignment: Alignment.center,
                        decoration: const BoxDecoration(color: N11Colors.yellowSoft, shape: BoxShape.circle),
                        child: Text('${i + 1}', style: N11Text.caption),
                      ),
                      const SizedBox(width: N11Space.gap3),
                      Expanded(
                        child: Text.rich(
                          TextSpan(
                            children: <InlineSpan>[
                              TextSpan(text: article.steps[i].head, style: const TextStyle(fontWeight: FontWeight.w700)),
                              TextSpan(text: article.steps[i].rest),
                            ],
                          ),
                          key: Key('help-step-${i + 1}'),
                          style: N11Text.body,
                        ),
                      ),
                    ],
                  ),
                ),
            ],
          ),
        ),
        if (article.note != null)
          Container(
            key: const Key('help-note'),
            padding: const EdgeInsets.all(N11Space.gap3),
            decoration: BoxDecoration(color: N11Colors.yellowFaint, borderRadius: BorderRadius.circular(kRadiusCard)),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: <Widget>[
                const Icon(Icons.lightbulb_outline, size: 20, color: N11Colors.yellowStrong),
                const SizedBox(width: N11Space.gap2),
                Expanded(
                  child: Text.rich(
                    TextSpan(
                      children: <InlineSpan>[
                        const TextSpan(text: 'Lưu ý: ', style: TextStyle(fontWeight: FontWeight.w700)),
                        TextSpan(text: article.note),
                      ],
                    ),
                    style: N11Text.body,
                  ),
                ),
              ],
            ),
          ),
        HelpContactFooter(launcher: launcher),
      ],
    );
  }
}
