import 'package:flutter/material.dart';

import '../account/account_views.dart';
import '../account/session_controller.dart';
import '../tokens.dart';
import '../widgets/components.dart';
import '../guide/guide_controller.dart';
import 'help_articles.dart';
import 'help_search.dart';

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
  const HelpCenterScreen({super.key, required this.app, required this.role});

  final HelpApp app;
  final HelpRole role;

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

  @override
  Widget build(BuildContext context) {
    final List<HelpArticle> visible = helpArticlesFor(app: widget.app, role: widget.role);
    final List<HelpArticle> found = searchHelpArticles(visible, _search.text);

    final Map<String, List<HelpArticle>> byGroup = <String, List<HelpArticle>>{};
    for (final HelpArticle article in found) {
      byGroup.putIfAbsent(article.group, () => <HelpArticle>[]).add(article);
    }

    return N11FormScaffold(
      title: 'Trợ giúp',
      session: null,
      children: <Widget>[
        if (((widget.app == HelpApp.food &&
                    (widget.role == HelpRole.customer ||
                        widget.role == HelpRole.shopOwner ||
                        widget.role == HelpRole.guest)) ||
                (widget.app == HelpApp.ship &&
                    (widget.role == HelpRole.shipper ||
                        widget.role == HelpRole.guest))) &&
            GuideScope.maybeOf(context) != null) ...<Widget>[
          N11List(
            children: <Widget>[
              N11ListItem(
                key: const Key('help-replay-guide'),
                icon: Icons.smart_toy_outlined,
                title: 'Xem lại hướng dẫn',
                sub: widget.app == HelpApp.ship
                    ? 'Robot chỉ cách nhận đơn và giao đơn'
                    : widget.role == HelpRole.shopOwner
                        ? 'Robot chỉ cách lên thực đơn và xử lý đơn'
                        : 'Robot dẫn các bước cơ bản',
                onTap: () => GuideScope.maybeOf(context)?.restart(),
              ),
            ],
          ),
          const SizedBox(height: N11Space.gap3),
        ],
        N11Field(
          fieldKey: const Key('help-search'),
          label: 'Tìm trợ giúp',
          placeholder: 'Ví dụ: đặt món, mật khẩu',
          controller: _search,
          onChanged: () => setState(() {}),
        ),
        const SizedBox(height: N11Space.gap3),
        if (found.isEmpty)
          const N11StateBlock(
            key: Key('help-empty'),
            kind: StateKind.warn,
            icon: Icons.search_off,
            title: 'Không tìm thấy bài phù hợp',
            text: 'Thử từ khóa khác, ví dụ "đặt món" hoặc "mật khẩu".',
          )
        else
          for (final MapEntry<String, List<HelpArticle>> section in byGroup.entries)
            N11List(
              title: section.key,
              children: <Widget>[
                for (final HelpArticle article in section.value)
                  N11ListItem(
                    key: Key('help-article-${article.id}'),
                    icon: Icons.article_outlined,
                    title: article.title,
                    onTap: () => Navigator.of(context).push(n11Route(HelpArticleScreen(article: article))),
                  ),
              ],
            ),
      ],
    );
  }
}

class HelpArticleScreen extends StatelessWidget {
  const HelpArticleScreen({super.key, required this.article});

  final HelpArticle article;

  @override
  Widget build(BuildContext context) {
    return N11FormScaffold(
      title: article.title,
      session: null,
      children: <Widget>[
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
                      Expanded(child: Text(article.steps[i], key: Key('help-step-${i + 1}'), style: N11Text.body)),
                    ],
                  ),
                ),
            ],
          ),
        ),
        if (article.note != null)
          N11Banner(key: const Key('help-note'), kind: BannerKind.info, title: 'Lưu ý', text: article.note!),
      ],
    );
  }
}
