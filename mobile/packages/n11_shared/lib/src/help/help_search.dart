import '../m02/m02_format.dart' show foldVietnamese;
import 'help_articles.dart';

/// The articles that one reader of one app may see, in catalogue order.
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

/// True when every word of [query] appears in the article's title, section or keywords (accents ignored).
/// An empty query matches everything.
bool helpArticleMatches(HelpArticle article, String query) {
  final List<String> words = foldVietnamese(query).split(RegExp(r'\s+')).where((String w) => w.isNotEmpty).toList();
  if (words.isEmpty) {
    return true;
  }
  final String haystack = foldVietnamese(<String>[article.title, article.group, ...article.keywords].join(' '));
  return words.every(haystack.contains);
}

/// Filters [articles] by [query]; the order of [articles] is kept.
List<HelpArticle> searchHelpArticles(List<HelpArticle> articles, String query) {
  return <HelpArticle>[
    for (final HelpArticle article in articles)
      if (helpArticleMatches(article, query)) article,
  ];
}
