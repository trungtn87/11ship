import 'package:shared_preferences/shared_preferences.dart';

import 'vn_mobile.dart';

const String kSavedPhoneKey = 'n11.saved_phone';

abstract class SavedPhoneStore {
  Future<String?> read();

  Future<void> write(String phone);

  Future<void> clear();
}

class PreferencesSavedPhoneStore implements SavedPhoneStore {
  const PreferencesSavedPhoneStore();

  @override
  Future<String?> read() async => (await SharedPreferences.getInstance()).getString(kSavedPhoneKey);

  @override
  Future<void> write(String phone) async {
    await (await SharedPreferences.getInstance()).setString(kSavedPhoneKey, phone);
  }

  @override
  Future<void> clear() async {
    await (await SharedPreferences.getInstance()).remove(kSavedPhoneKey);
  }
}

class MemorySavedPhoneStore implements SavedPhoneStore {
  MemorySavedPhoneStore({this.value, this.failing = false});

  String? value;
  bool failing;
  int writes = 0;

  @override
  Future<String?> read() async => failing ? throw StateError('store') : value;

  @override
  Future<void> write(String phone) async {
    if (failing) {
      throw StateError('store');
    }
    writes++;
    value = phone;
  }

  @override
  Future<void> clear() async {
    if (failing) {
      throw StateError('store');
    }
    value = null;
  }
}

Future<String?> readSavedPhone(SavedPhoneStore store) async {
  try {
    final String? raw = await store.read();
    if (raw == null || raw.length > 20) {
      return null;
    }
    return normalizeVnMobile(raw);
  } on Object {
    return null;
  }
}

Future<void> rememberSavedPhone(SavedPhoneStore store, String phone) async {
  try {
    if (await store.read() != phone) {
      await store.write(phone);
    }
  } on Object {
    return;
  }
}

Future<void> forgetSavedPhone(SavedPhoneStore store) async {
  try {
    await store.clear();
  } on Object {
    return;
  }
}
