import '../m02/m02_format.dart' show foldVietnamese;
import 'help_articles.dart';

List<HelpArticle> helpArticlesFor({
  required HelpApp app,
  required HelpRole role,
  List<HelpArticle> articles = kHelpArticles,
}) {
  return <HelpArticle>[
    for (final HelpArticle article in articles)
      if (article.apps.contains(app) && article.roles.contains(role)) article,
  ];
}

bool helpArticleMatches(HelpArticle article, String query) {
  final List<String> words = foldVietnamese(query).split(RegExp(r'\s+')).where((String w) => w.isNotEmpty).toList();
  if (words.isEmpty) {
    return true;
  }
  final String haystack = foldVietnamese(<String>[article.title, article.group, ...article.keywords].join(' '));
  return words.every(haystack.contains);
}

List<HelpArticle> searchHelpArticles(List<HelpArticle> articles, String query) {
  return <HelpArticle>[
    for (final HelpArticle article in articles)
      if (helpArticleMatches(article, query)) article,
  ];
}

List<HelpArticle> helpPopularFor(List<HelpArticle> visible, {required HelpApp app, required HelpRole role}) {
  final List<String> ids = kHelpPopular[app]?[role] ?? const <String>[];
  return <HelpArticle>[
    for (final String id in ids)
      for (final HelpArticle article in visible)
        if (article.id == id) article,
  ];
}
