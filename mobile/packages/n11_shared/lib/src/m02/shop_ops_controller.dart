import '../flows/shop_logo_data.dart';
import 'dart:async';
import 'availability_refresh.dart';
import 'dart:convert';

import 'package:flutter/foundation.dart';

import '../account/api_client.dart';
import '../account/models.dart';
import '../account/session_controller.dart';
import '../flows/location.dart';
import '../flows/shop_controller.dart' show ServiceArea;
import 'schedule.dart';

@immutable
class ShopAvailabilityView {
  const ShopAvailabilityView({required this.online, required this.reason, required this.evaluatedAt});

  final bool online;

  final String reason;

  final DateTime? evaluatedAt;
}

@immutable
class ShopOverview {
  const ShopOverview({
    required this.shopId,
    required this.name,
    required this.contactPhone,
    required this.zalo,
    required this.facebook,
    this.logo,
    this.banner,
    required this.addressText,
    required this.pickupLat,
    required this.pickupLng,
    required this.serviceAreaId,
    required this.status,
    required this.version,
    required this.hours,
    required this.availability,
  });

  final String shopId;
  final String name;
  final String contactPhone;
  final String? zalo;
  final String? facebook;
  final ShopLogoData? logo;
  final ShopLogoData? banner;
  final String addressText;
  final double? pickupLat;
  final double? pickupLng;
  final String? serviceAreaId;
  final String status;
  final int version;
  final WeekSchedule hours;
  final ShopAvailabilityView availability;

  bool get isActive => status == 'ACTIVE';
  bool get isDisabled => status == 'DISABLED';
  bool get isIncomplete => status == 'INCOMPLETE';
  bool get hasHours => hours.any((List<HourRange> d) => d.isNotEmpty);

  static ShopOverview? tryParse(Object? data) {
    if (data is! Map<String, Object?>) {
      return null;
    }
    final Object? id = data['shop_id'];
    final Object? name = data['name'];
    final Object? phone = data['contact_phone'];
    final Object? address = data['address_text'];
    final Object? status = data['status'];
    final Object? version = data['version'];
    final Object? lat = data['pickup_lat'];
    final Object? lng = data['pickup_lng'];
    final WeekSchedule? hours = scheduleFromWire(data['hours']);
    final Object? availability = data['availability'];
    if (id is! String || name is! String || phone is! String || address is! String || status is! String || version is! int || hours == null || availability is! Map<String, Object?>) {
      return null;
    }
    final Object? online = availability['online'];
    final Object? reason = availability['reason'];
    final Object? at = availability['evaluated_at'];
    if (online is! bool || reason is! String) {
      return null;
    }
    if (data['logo'] != null && ShopLogoData.tryParse(data['logo']) == null) return null;
    if (data['banner'] != null && ShopLogoData.tryParse(data['banner']) == null) return null;
    return ShopOverview(
      shopId: id,
      logo: ShopLogoData.tryParse(data['logo']),
      banner: ShopLogoData.tryParse(data['banner']),
      name: name,
      contactPhone: phone,
      zalo: data['zalo'] as String?,
      facebook: data['facebook'] as String?,
      addressText: address,
      pickupLat: lat is num ? lat.toDouble() : null,
      pickupLng: lng is num ? lng.toDouble() : null,
      serviceAreaId: data['service_area_id'] as String?,
      status: status,
      version: version,
      hours: hours,
      availability: ShopAvailabilityView(online: online, reason: reason, evaluatedAt: at is String ? DateTime.tryParse(at) : null),
    );
  }
}

enum OpsLoad { idle, loading, ready, failed }

enum OpsWriteKind { profile, hours }

class PendingWrite {
  const PendingWrite({required this.kind, required this.method, required this.path, required this.body, required this.key});

  final OpsWriteKind kind;
  final String method;
  final String path;
  final String body;
  final String key;
}

class ProfileDraft {
  ShopLogoData? logo;
  ShopLogoData? banner;
  String name = '';
  String phone = '';
  String zalo = '';
  String facebook = '';
  String address = '';
  String? areaId;
}

class ShopOpsController extends ChangeNotifier {
  ShopOpsController({required this.session, required this.location, this.pollEvery = const Duration(seconds: 30)}) {
    session.addListener(_onSession);
    _sessionEpoch = session.sessionEpoch;
  }

  final SessionController session;
  final LocationProvider location;
  final Duration pollEvery;

  OpsLoad _load = OpsLoad.idle;
  ShopOverview? _overview;
  AuthFailure? _loadFailure;
  DateTime? _lastUpdated;
  bool _stale = false;
  bool _refreshing = false;

  final ProfileDraft profile = ProfileDraft();
  LocationFix? _fix;
  LocationFailure? _locationFailure;
  bool _locating = false;
  List<ServiceArea> _areas = const <ServiceArea>[];
  bool _areasFailed = false;
  Map<String, String> _profileErrors = <String, String>{};
  WeekSchedule _hours = emptyWeek();

  bool _busy = false;
  PendingWrite? _pending;
  AuthFailure? _writeFailure;
  int _failureView = 0;
  bool _conflict = false;
  int? _baseVersion;
  bool _savedNotReloaded = false;
  String? _notice;
  int _noticeSeq = 0;

  late final AvailabilityRefresh _freshness = AvailabilityRefresh(refresh: refresh, invalidate: () {
    _stale = true;
    _notify();
  });
  bool _polling = false;
  int? _nextRefreshMs;
  int _epoch = 0;
  int _sessionEpoch = 0;
  bool _disposed = false;
  int _formRevision = 0;

  OpsLoad get loadState => _load;
  ShopOverview? get overview => _overview;
  AuthFailure? get loadFailure => _loadFailure;
  DateTime? get lastUpdated => _lastUpdated;

  bool get stale => _stale;
  LocationFix? get fix => _fix;
  LocationFailure? get locationFailure => _locationFailure;
  bool get locating => _locating;
  List<ServiceArea> get areas => _areas;
  bool get areasFailed => _areasFailed;
  Map<String, String> get profileErrors => _profileErrors;
  WeekSchedule get hoursDraft => _hours;
  bool get busy => _busy;
  PendingWrite? get pending => _pending;
  AuthFailure? get writeFailure => _writeFailure;

  bool get conflict => _conflict;

  bool get savedNotReloaded => _savedNotReloaded;

  String? get notice => _notice;
  int get noticeSeq => _noticeSeq;

  bool get locked => _busy || _pending != null;

  bool get readOnly => _overview == null || !_overview!.isActive;

  int get formRevision => _formRevision;

  bool get profileDirty {
    final ShopOverview? o = _overview;
    if (o == null) {
      return false;
    }
    return profile.logo != o.logo || profile.banner != o.banner || _fix != null ||
        profile.name.trim() != o.name ||
        profile.phone.trim() != o.contactPhone ||
        profile.address.trim() != o.addressText ||
        profile.zalo.trim() != (o.zalo ?? '') ||
        profile.facebook.trim() != (o.facebook ?? '') ||
        profile.areaId != o.serviceAreaId;
  }

  bool get hoursDirty => _overview != null && !sameWeek(_hours, _overview!.hours);

  void _onSession() {
    if (session.sessionEpoch != _sessionEpoch || session.status != SessionStatus.signedIn) {
      _sessionEpoch = session.sessionEpoch;
      clear();
    }
  }

  void clear() {
    _epoch++;
    stopPolling();
    _load = OpsLoad.idle;
    _overview = null;
    _loadFailure = null;
    _lastUpdated = null;
    _stale = false;
    _refreshing = false;
    _fix = null;
    _locationFailure = null;
    _locating = false;
    _areas = const <ServiceArea>[];
    _areasFailed = false;
    _profileErrors = <String, String>{};
    _hours = emptyWeek();
    _busy = false;
    _pending = null;
    _writeFailure = null;
    _conflict = false;
    _baseVersion = null;
    _savedNotReloaded = false;
    _notice = null;
    _fillProfile(null);
    _formRevision++;
    _notify();
  }

  @override
  void dispose() {
    _disposed = true;
    _freshness.dispose();
    session.removeListener(_onSession);
    super.dispose();
  }

  void _notify() {
    if (!_disposed) {
      notifyListeners();
    }
  }

  void _say(String text) {
    _notice = text;
    _noticeSeq++;
  }

  void _fillProfile(ShopOverview? o) {
    profile.name = o?.name ?? '';
    profile.phone = o?.contactPhone ?? '';
    profile.zalo = o?.zalo ?? '';
    profile.facebook = o?.facebook ?? '';
    profile.logo = o?.logo;
    profile.banner = o?.banner;
    profile.address = o?.addressText ?? '';
    profile.areaId = o?.serviceAreaId;
  }

  Future<void> load() async {
    if (_load == OpsLoad.loading || _refreshing) {
      return;
    }
    _load = OpsLoad.loading;
    _loadFailure = null;
    _notify();
    await _read(initial: true);
  }

  Future<void> refresh() async {
    if (_refreshing || _busy || _load == OpsLoad.loading) {
      return;
    }
    await _read(initial: false);
  }

  Future<bool> _read({required bool initial, bool replaceDrafts = false}) async {
    if (_refreshing) {
      return false;
    }
    final int epoch = _epoch;
    _refreshing = true;
    try {
      final ApiResponse response = await session.protectedCall('GET', '/v1/shop/me');
      if (epoch != _epoch) {
        return false;
      }
      if (response.status != 200) {
        throw failureOf(response);
      }
      final ShopOverview? parsed = ShopOverview.tryParse(response.data);
      if (parsed == null) {
        throw const AuthFailure(AuthFailureKind.badResponse);
      }
      final bool keepDrafts = !replaceDrafts && (profileDirty || hoursDirty || _pending != null || _conflict);
      _overview = parsed;
      _nextRefreshMs = (response.data as Map<String, Object?>)['next_refresh_ms'] as int?;
      if (_polling) _freshness.arm(_nextRefreshMs);
      _lastUpdated = DateTime.now();
      _stale = false;
      _load = OpsLoad.ready;
      _loadFailure = null;
      _baseVersion ??= parsed.version;
      if (!keepDrafts) {
        _baseVersion = parsed.version;
        _fillProfile(parsed);
        _fix = null;
        _hours = copyWeek(parsed.hours);
        _formRevision++;
      }
      if (parsed.isActive && _areas.isEmpty && !_areasFailed) {
        await loadAreas();
        if (epoch != _epoch) {
          return false;
        }
      }
      return true;
    } on AuthFailure catch (failure) {
      if (epoch != _epoch) {
        return false;
      }
      if (_overview != null && !initial && _load != OpsLoad.loading) {
        _stale = true;
      } else {
        _loadFailure = failure;
        _load = OpsLoad.failed;
      }
      return false;
    } finally {
      if (epoch == _epoch) {
        _refreshing = false;
        _notify();
      }
    }
  }

  void startPolling() {
    _polling = true;
    if (pollEvery != Duration.zero) {
      _freshness.observe();
      _freshness.arm(_nextRefreshMs);
    }
  }

  void stopPolling() {
    _polling = false;
    _freshness.arm(null);
  }

  Future<void> loadAreas() async {
    final int epoch = _epoch;
    try {
      final ApiResponse response = await session.protectedCall('GET', '/v1/onboarding/shop/service-areas');
      if (epoch != _epoch) {
        return;
      }
      final Object? data = response.status == 200 ? response.data : null;
      if (data is! List<Object?>) {
        _areasFailed = true;
      } else {
        _areas = <ServiceArea>[
          for (final Object? item in data)
            if (item is Map<String, Object?> && item['service_area_id'] is String && item['name'] is String) ServiceArea(id: item['service_area_id']! as String, name: item['name']! as String),
        ];
        _areasFailed = false;
        if (!_areas.any((ServiceArea a) => a.id == profile.areaId) && _areas.length == 1) profile.areaId = _areas.single.id;
      }
    } on AuthFailure {
      if (epoch == _epoch) {
        _areasFailed = true;
      }
    }
    if (epoch == _epoch) {
      _notify();
    }
  }

  void setLogo(ShopLogoData? value) {
    if (locked || readOnly) return;
    profile.logo = value;
    profileEdited();
  }

  void setBanner(ShopLogoData? value) {
    if (locked || readOnly) return;
    profile.banner = value;
    profileEdited();
  }

  void profileEdited() {
    _profileErrors = <String, String>{};
    dismissWriteFailure(notify: false);
    _notify();
  }

  void chooseArea(String id) {
    if (locked) {
      return;
    }
    profile.areaId = id;
    _profileErrors = Map<String, String>.of(_profileErrors)..remove('area');
    _notify();
  }

  void revertProfile() {
    if (locked) {
      return;
    }
    _fillProfile(_overview);
    _fix = null;
    _profileErrors = <String, String>{};
    _locationFailure = null;
    _formRevision++;
    _notify();
  }

  void selectAddress(String text, {double? latitude, double? longitude}) {
    if (locked || readOnly || session.status != SessionStatus.signedIn) return;
    profile.address = text;
    if (latitude != null && longitude != null) {
      _fix = LocationFix(latitude: latitude, longitude: longitude, accuracyMeters: null, takenAt: DateTime.now());
    }
    profileEdited();
  }

  Future<void> capturePosition() async {
    if (_locating || locked) {
      return;
    }
    final int epoch = _epoch;
    _locating = true;
    _locationFailure = null;
    _notify();
    try {
      final LocationFix fix = await location.currentFix();
      if (fix.approximate) throw const LocationException(LocationFailure.unavailable);
      if (epoch != _epoch) {
        return;
      }
      _fix = fix;
    } on LocationException catch (error) {
      if (epoch != _epoch) {
        return;
      }
      _locationFailure = error.failure;
    }
    _locating = false;
    _notify();
  }

  Map<String, String> validateProfile() {
    final Map<String, String> errors = <String, String>{};
    if (profile.name.trim().isEmpty) {
      errors['name'] = 'Nhập tên quán.';
    } else if (profile.name.trim().runes.length > 120) {
      errors['name'] = 'Tên quán tối đa 120 ký tự.';
    }
    if (profile.phone.replaceAll(RegExp(r'\D'), '').length < 9) {
      errors['phone'] = 'Số điện thoại chưa hợp lệ.';
    }
    if (profile.address.trim().isEmpty) {
      errors['address'] = 'Nhập địa chỉ quán.';
    }
    final String? area = profile.areaId;
    if (area == null || !_areas.any((ServiceArea a) => a.id == area)) {
      errors['area'] = 'Hệ thống chưa xác định được khu vực phục vụ. Vui lòng thử lại sau.';
    }
    final ShopOverview? o = _overview;
    if (_fix == null && (o?.pickupLat == null || o?.pickupLng == null)) {
      errors['position'] = 'Mở địa chỉ và chọn ghim vị trí lấy hàng trên bản đồ.';
    }
    return errors;
  }

  Future<bool> saveProfile() async {
    final ShopOverview? o = _overview;
    if (o == null || locked || readOnly) {
      return false;
    }
    if (profile.logo != null && ShopLogoData.tryParse(<String, Object?>{'content_type': profile.logo!.contentType, 'data_base64': profile.logo!.encoded}) == null) {
      _writeFailure = const AuthFailure(AuthFailureKind.badRequest, code: 'INVALID_SHOP_LOGO');
      _notify();
      return false;
    }
    if (profile.banner != null && ShopLogoData.tryParse(<String, Object?>{'content_type': profile.banner!.contentType, 'data_base64': profile.banner!.encoded}) == null) {
      _writeFailure = const AuthFailure(AuthFailureKind.badRequest, code: 'INVALID_SHOP_BANNER');
      _notify();
      return false;
    }
    final Map<String, String> errors = validateProfile();
    _profileErrors = errors;
    if (errors.isNotEmpty) {
      _notify();
      return false;
    }
    final double lat = _fix?.latitude ?? o.pickupLat!;
    final double lng = _fix?.longitude ?? o.pickupLng!;
    final String body = jsonEncode(<String, Object?>{
      'expected_version': _baseVersion ?? o.version,
      if (profile.logo != o.logo) 'logo': profile.logo?.toWire(),
      if (profile.banner != o.banner) 'banner': profile.banner?.toWire(),
      'name': profile.name.trim(),
      'contact_phone': profile.phone.trim(),
      'zalo': profile.zalo.trim().isEmpty ? null : profile.zalo.trim(),
      'facebook': profile.facebook.trim().isEmpty ? null : profile.facebook.trim(),
      'address_text': profile.address.trim(),
      'pickup_lat': lat,
      'pickup_lng': lng,
      'service_area_id': profile.areaId,
    });
    return _begin(PendingWrite(kind: OpsWriteKind.profile, method: 'PUT', path: '/v1/shop/me/profile', body: body, key: newIdempotencyKey()));
  }

  void setDay(int day, List<HourRange> ranges) {
    if (locked) {
      return;
    }
    dismissWriteFailure(notify: false);
    _hours = copyWeek(_hours)..[day] = <HourRange>[for (final HourRange r in ranges) r.copy()];
    _notify();
  }

  void applyAllWeek(List<HourRange> ranges) {
    if (locked) {
      return;
    }
    dismissWriteFailure(notify: false);
    _hours = <List<HourRange>>[for (int i = 0; i < 7; i++) <HourRange>[for (final HourRange r in ranges) r.copy()]];
    _notify();
  }

  void revertHours() {
    if (locked) {
      return;
    }
    dismissWriteFailure(notify: false);
    _hours = copyWeek(_overview?.hours ?? emptyWeek());
    _formRevision++;
    _notify();
  }

  bool get hoursAllClosed => _hours.every((List<HourRange> d) => d.isEmpty);

  Future<bool> saveHours() async {
    final ShopOverview? o = _overview;
    if (o == null || locked || readOnly || !checkSchedule(_hours).ok) {
      return false;
    }
    final String body = jsonEncode(<String, Object?>{'expected_version': _baseVersion ?? o.version, 'intervals': scheduleToWire(_hours)});
    return _begin(PendingWrite(kind: OpsWriteKind.hours, method: 'PUT', path: '/v1/shop/me/business-hours', body: body, key: newIdempotencyKey()));
  }

  Future<bool> _begin(PendingWrite write) {
    _writeFailure = null;
    _conflict = false;
    _savedNotReloaded = false;
    return _send(write);
  }

  Future<bool> retryPending() async {
    final PendingWrite? write = _pending;
    if (write == null || _busy) {
      return false;
    }
    _writeFailure = null;
    return _send(write);
  }

  Future<bool> _send(PendingWrite write) async {
    final int epoch = _epoch;
    final int failureView = _failureView;
    _busy = true;
    _pending = write;
    _notify();
    try {
      final ApiResponse response = await session.protectedCall(write.method, write.path, body: write.body, idempotencyKey: write.key);
      if (epoch != _epoch) {
        return false;
      }
      if (response.status != 200 && response.status != 201) {
        final AuthFailure failure = failureOf(response);
        if (write.kind == OpsWriteKind.profile && response.status >= 500) {
          throw AuthFailure(AuthFailureKind.unknownOutcome, status: response.status, code: failure.code, requestId: failure.requestId);
        }
        throw failure;
      }
      _pending = null;
      _writeFailure = null;
      _fix = null;
      _say(write.kind == OpsWriteKind.profile ? 'Đã lưu hồ sơ quán.' : 'Đã lưu lịch hoạt động.');
      _notify();
      bool reloaded = false;
      try {
        reloaded = await _read(initial: false, replaceDrafts: true);
      } catch (_) {
        reloaded = false;
      } finally {
        if (epoch == _epoch) {
          _busy = false;
        }
      }
      if (epoch == _epoch) {
        if (!reloaded) {
          _savedNotReloaded = true;
        }
        _notify();
      }
      return epoch == _epoch;
    } on AuthFailure catch (failure) {
      if (epoch != _epoch) {
        return false;
      }
      _busy = false;
      if (failureView == _failureView) _writeFailure = failure;
      final bool unknown = write.kind == OpsWriteKind.profile
          ? shopWriteOutcomeUnknown(failure)
          : failure.outcomeUnknown;
      if (!unknown) {
        _pending = null;
        if (failure.kind == AuthFailureKind.versionConflict) {
          _conflict = failureView == _failureView;
        } else if (failure.kind == AuthFailureKind.pickupOutsideArea) {
          _profileErrors = <String, String>{'position': 'Ghim vị trí lấy hàng nằm ngoài khu vực phục vụ đã chọn. Hãy chọn lại ghim trên bản đồ; thông tin bạn đã nhập được giữ nguyên.'};
        } else if (failure.kind == AuthFailureKind.invalidServiceArea) {
          _profileErrors = <String, String>{'area': 'Khu vực phục vụ chưa hợp lệ. Vui lòng tải lại hồ sơ.'};
          unawaited(loadAreas());
        } else if (failure.kind == AuthFailureKind.stateConflict) {
          unawaited(_read(initial: false));
        }
      }
      _notify();
      return false;
    }
  }

  Future<void> reloadAfterSave() async {
    if (_busy) {
      return;
    }
    final int epoch = _epoch;
    _busy = true;
    _notify();
    bool ok = false;
    try {
      ok = await _read(initial: false, replaceDrafts: true);
    } catch (_) {
      ok = false;
    } finally {
      if (epoch == _epoch) {
        _busy = false;
      }
    }
    if (epoch == _epoch) {
      if (ok) {
        _savedNotReloaded = false;
      }
      _notify();
    }
  }

  Future<bool> loadNewReplacingDrafts() async {
    if (_busy) {
      return false;
    }
    final bool ok = await _read(initial: false, replaceDrafts: true);
    if (ok) {
      _conflict = false;
      _writeFailure = null;
      _notify();
    }
    return ok;
  }

  Future<void> keepDraftAfterConflict() async {
    _writeFailure = null;
    final int epoch = _epoch;
    final bool ok = await _read(initial: false);
    if (epoch != _epoch) {
      return;
    }
    if (ok) {
      _baseVersion = _overview?.version;
    }
    _conflict = false;
    _notify();
  }

  void dismissWriteFailure({bool notify = true}) {
    _failureView++;
    _writeFailure = null;
    if (notify) _notify();
  }
}
