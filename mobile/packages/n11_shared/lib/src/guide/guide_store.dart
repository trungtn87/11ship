import 'package:shared_preferences/shared_preferences.dart';

import '../help/help_articles.dart';

String guideProgressKey(HelpApp app) => 'n11.guide.v2.${app.name}';

abstract class GuideProgressStore {
  Future<int?> read(String key);

  Future<void> write(String key, int value);
}

class PreferencesGuideProgressStore implements GuideProgressStore {
  const PreferencesGuideProgressStore();

  @override
  Future<int?> read(String key) async =>
      (await SharedPreferences.getInstance()).getInt(key);

  @override
  Future<void> write(String key, int value) async {
    await (await SharedPreferences.getInstance()).setInt(key, value);
  }
}

class MemoryGuideProgressStore implements GuideProgressStore {
  MemoryGuideProgressStore({Map<String, int>? values, this.failing = false})
      : values = values ?? <String, int>{};

  final Map<String, int> values;
  bool failing;

  @override
  Future<int?> read(String key) async =>
      failing ? throw StateError('store') : values[key];

  @override
  Future<void> write(String key, int value) async {
    if (failing) {
      throw StateError('store');
    }
    values[key] = value;
  }
}
