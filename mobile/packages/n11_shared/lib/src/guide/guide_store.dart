import 'package:shared_preferences/shared_preferences.dart';

import '../help/help_articles.dart';

String guideSeenKey(HelpApp app, String userId) =>
    'n11.guide_seen.${app.name}.$userId';

abstract class GuideSeenStore {
  Future<bool> isSeen(String key);

  Future<void> markSeen(String key);
}

class PreferencesGuideSeenStore implements GuideSeenStore {
  const PreferencesGuideSeenStore();

  @override
  Future<bool> isSeen(String key) async =>
      (await SharedPreferences.getInstance()).getBool(key) ?? false;

  @override
  Future<void> markSeen(String key) async {
    await (await SharedPreferences.getInstance()).setBool(key, true);
  }
}

class MemoryGuideSeenStore implements GuideSeenStore {
  MemoryGuideSeenStore({Set<String>? seen, this.failing = false})
      : seen = seen ?? <String>{};

  final Set<String> seen;
  bool failing;

  @override
  Future<bool> isSeen(String key) async =>
      failing ? throw StateError('store') : seen.contains(key);

  @override
  Future<void> markSeen(String key) async {
    if (failing) {
      throw StateError('store');
    }
    seen.add(key);
  }
}
