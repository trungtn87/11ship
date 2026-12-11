import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:n11_m14/n11_m14.dart';
import 'package:n11_shared/n11_shared.dart';

const bool kM14Map = bool.fromEnvironment('M14_OFFLINE_MAP');

Map<String, dynamic> _pin(double lat, double lng, String label, int color) => <String, dynamic>{'lat': lat, 'lon': lng, 'label': label, 'color': color};

M07MapBuilder? shipMapBuilder() => kM14Map ? shipM14MapBuilder : null;

Widget shipM14MapBuilder(BuildContext context, List<M07MapPin> pins, [List<List<double>> route = const <List<double>>[]]) =>
    M14OfflineMap(pins: <Map<String, dynamic>>[for (final M07MapPin p in pins) _pin(p.lat, p.lng, p.label, p.color)], route: route);

M07PinPickerBuilder? shipPinPicker() => kM14Map
    ? (BuildContext context, {required void Function(double lat, double lng) onPick, double? lat, double? lng, String? label}) => M14OfflineMap(
          pins: <Map<String, dynamic>>[if (lat != null && lng != null) _pin(lat, lng, 'Điểm giao', 0xFFC0392B)],
          onPoint: (double la, double lo, bool inside) {
            if (inside) {
              onPick(la, lo);
            }
          },
        )
    : null;

abstract class LocationFeed {
  const LocationFeed();
  Stream<Map<String, dynamic>> get positions;
  Future<void> start({String? apiBaseUrl, bool requestPermissions = true});
  Future<Map<String, dynamic>?> status() async => null;
  Future<void> stop();

  Future<void> openSettings(String kind) async {}
}

class M14LocationFeed extends LocationFeed {
  const M14LocationFeed();

  static const M14Client _client = M14Client();

  @override
  Stream<Map<String, dynamic>> get positions => _client.positions;

  @override
  Future<void> start({String? apiBaseUrl, bool requestPermissions = true}) =>
      _client.start(consent: true, apiBaseUrl: apiBaseUrl, requestPermissions: requestPermissions);

  @override
  Future<Map<String, dynamic>?> status() => _client.status();

  @override
  Future<void> stop() => _client.stop();

  @override
  Future<void> openSettings(String kind) => _client.openSettings(kind);
}

enum LocationProblem { none, permission, gpsOff, notification, noFix, upload }

class LocationAck {
  const LocationAck({required this.shouldShare, required this.intentOnline});

  final bool? shouldShare;
  final bool? intentOnline;
}

class ShipLocationReporter extends ChangeNotifier with WidgetsBindingObserver {
  ShipLocationReporter({
    required this.session,
    LocationFeed feed = const M14LocationFeed(),
    this.firstFixTimeout = const Duration(seconds: 45),
    DateTime Function()? clock,
  })  : _feed = feed, _clock = clock ?? DateTime.now {
    session.addListener(_sessionChanged);
  }

  static const Duration freshAck = Duration(seconds: 100);
  static const Duration startGrace = Duration(seconds: 3);

  final SessionController session;
  final LocationFeed _feed;
  final Duration firstFixTimeout;
  final DateTime Function() _clock;
  StreamSubscription<Map<String, dynamic>>? _sub;
  Timer? _expiry;
  Timer? _ackTimer;
  bool _sharing = false;
  bool _observeRecording = true;
  bool _observing = false;
  bool _starting = false;
  Future<void>? _startFuture;
  Future<bool>? _acquiring;
  Completer<bool>? _ackWaiter;
  int? _latestTime;
  int _epoch = 0;
  int? _ackWallMs;
  bool _endedFired = false;
  bool _refusedSeen = false;
  DateTime? _lastUpload;
  DateTime? _startedAt;
  Map<String, dynamic>? _position;
  String? _error;
  String _gpsStatus = 'Chưa bật chia sẻ vị trí';
  LocationProblem _problem = LocationProblem.none;
  bool _permissionDenied = false;
  bool _gpsOff = false;
  bool _uploadFailed = false;
  bool? _internet;

  void Function(LocationAck ack)? onAck;

  VoidCallback? onRefused;

  bool get sharing => _sharing;
  bool get starting => _starting;
  DateTime? get lastUpload => _lastUpload;
  String? get error => _error;
  String get gpsStatus => _gpsStatus;
  Map<String, dynamic>? get position => _position;
  LocationProblem get problem => _problem;

  bool? get internetAvailable => _internet;

  bool get uploadFailed => _uploadFailed;

  DateTime get now => _clock();

  DateTime? get serverAckAt => _lastUpload;

  DateTime? get fixMeasuredAt {
    final Object? t = _position?['time'];
    return t is int ? DateTime.fromMillisecondsSinceEpoch(t, isUtc: true) : null;
  }

  double? get fixAccuracyMetres {
    final Object? a = _position?['accuracy'];
    return a is num && a.isFinite && a > 0 ? a.toDouble() : null;
  }

  bool get serverHasPosition => _sharing && _lastUpload != null && _clock().difference(_lastUpload!) < freshAck;

  Future<void> openSettings(String kind) async {
    // ignore: empty_catches
    try { await _feed.openSettings(kind); } on Object {  }
  }

  void observe() {
    if (_observing) return;
    _observing = true;
    WidgetsBinding.instance.addObserver(this);
    _listen();
    unawaited(refresh());
  }

  void _listen() {
    _sub ??= _feed.positions.listen((Map<String, dynamic> value) => unawaited(onSnapshot(value)),
      onError: (Object _) { _clearPosition(); _gpsStatus = 'Không lấy được vị trí'; notifyListeners(); });
  }

  Future<void> refresh() async {
    final int epoch = _epoch;
    try {
      final Map<String, dynamic>? value = await _feed.status();
      if (epoch == _epoch && value != null) await onSnapshot(value);
    } on Object {
      if (epoch != _epoch) return;
      _clearPosition();
      _gpsStatus = 'Không lấy được vị trí';
      notifyListeners();
    }
  }

  VoidCallback? onResumed;

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) { unawaited(refresh()); onResumed?.call(); }
    else { _clearPosition(); notifyListeners(); }
  }

  void _sessionChanged() {
    if (session.status != SessionStatus.signedIn && (_sharing || _starting)) unawaited(stop());
  }

  void _clearPosition() { _expiry?.cancel(); _expiry = null; _position = null; }

  Future<void> start({bool requestPermissions = true}) {
    if (_sharing) return Future<void>.value();
    return _startFuture ??= _start(requestPermissions).whenComplete(() => _startFuture = null);
  }

  Future<void> _start(bool requestPermissions) async {
    _starting = true;
    final int epoch = ++_epoch;
    _observeRecording = false;
    _clearPosition();
    _gpsStatus = 'Đang lấy vị trí';
    _problem = LocationProblem.none;
    _permissionDenied = false;
    _gpsOff = false;
    _uploadFailed = false;
    _ackWallMs = null;
    _endedFired = false;
    _refusedSeen = false;
    notifyListeners();
    try {
      await _feed.start(apiBaseUrl: session.apiBaseUrl, requestPermissions: requestPermissions);
      if (epoch != _epoch) {
        // ignore: empty_catches
        try { await _feed.stop(); } on Object {  }
        _starting = false;
        return;
      }
      _error = null;
      _sharing = true;
      _startedAt = _clock();
      _observeRecording = true;
      _listen();
      unawaited(refresh());
    } on Object catch (error) {
      if (epoch != _epoch) { _starting = false; return; }
      _error = error.toString();
      final String? code = error is PlatformException ? error.code : null;
      _problem = switch (code) {
        'PERMISSION' => LocationProblem.permission,
        'NOTIFICATION' => LocationProblem.notification,
        'GPS_DISABLED' => LocationProblem.gpsOff,
        _ => LocationProblem.noFix,
      };
      _gpsStatus = code == 'PERMISSION' ? 'Chưa cấp quyền vị trí' : 'Không lấy được vị trí';
    }
    _starting = false;
    notifyListeners();
  }

  Future<bool> acquire() => _acquiring ??= _acquire().whenComplete(() => _acquiring = null);

  Future<bool> _acquire() async {
    await start();
    if (!_sharing) return false;
    if (serverHasPosition) return true;
    final int epoch = _epoch;
    final Completer<bool> waiter = Completer<bool>();
    _ackWaiter = waiter;
    final Timer timer = Timer(firstFixTimeout, () { if (!waiter.isCompleted) waiter.complete(false); });
    unawaited(refresh());
    final bool ok = await waiter.future;
    timer.cancel();
    if (identical(_ackWaiter, waiter)) _ackWaiter = null;
    if (epoch != _epoch) return false;
    if (!ok && _problem == LocationProblem.none) {
      _problem = _permissionDenied ? LocationProblem.permission : _gpsOff ? LocationProblem.gpsOff : _uploadFailed ? LocationProblem.upload : LocationProblem.noFix;
    }
    notifyListeners();
    return ok;
  }

  void _settle(bool ok) {
    final Completer<bool>? waiter = _ackWaiter;
    if (waiter != null && !waiter.isCompleted) waiter.complete(ok);
  }

  Future<void> stop() async {
    ++_epoch;
    _observeRecording = false;
    _sharing = false;
    _starting = false;
    _lastUpload = null;
    _ackWallMs = null;
    _ackTimer?.cancel();
    _ackTimer = null;
    _clearPosition();
    _settle(false);
    _gpsStatus = 'Chưa bật chia sẻ vị trí';
    _error = null;
    _problem = LocationProblem.none;
    notifyListeners();
    // ignore: empty_catches
    try { await _feed.stop(); } on Object {  }
  }

  Future<void> onSnapshot(Map<String, dynamic> snapshot) async {
    final Object? net = snapshot['networkAvailable'];
    final bool? internet = net is bool ? net : null;
    if (internet != _internet) {
      _internet = internet;
      notifyListeners();
    }
    if (_observeRecording && snapshot['recording'] == true) _sharing = true;
    _applyReport(snapshot);
    if (snapshot['recording'] == false) {
      if (_sharing && _startedAt != null && _clock().difference(_startedAt!) < startGrace && snapshot['permissionGranted'] != false && snapshot['uploadState'] != 'SESSION_ENDED') return;
      final bool wasSharing = _sharing;
      _sharing = false;
      _lastUpload = null;
      _clearPosition();
      _error = snapshot['status'] as String?;
      _permissionDenied = snapshot['permissionGranted'] == false;
      _gpsStatus = _permissionDenied ? 'Chưa cấp quyền vị trí' : 'Chưa bật chia sẻ vị trí';
      if (wasSharing && _permissionDenied) _problem = LocationProblem.permission;
      _settle(false);
      notifyListeners();
      return;
    }
    if (!_sharing) return;
    final Object? lat = snapshot['lat'];
    final Object? lon = snapshot['lon'];
    final Object? accuracy = snapshot['accuracy'];
    final Object? measured = snapshot['time'];
    final DateTime now = _clock();
    final int age = measured is int ? now.millisecondsSinceEpoch - measured : -1;
    final bool valid = snapshot['fresh'] == true && snapshot['mock'] != true &&
        snapshot['permissionGranted'] != false && snapshot['gpsEnabled'] != false &&
        lat is num && lat.isFinite && lat >= -90 && lat <= 90 &&
        lon is num && lon.isFinite && lon >= -180 && lon <= 180 &&
        accuracy is num && accuracy.isFinite && accuracy > 0 && accuracy <= 1000 &&
        measured is int && age >= 0 && age < 120000;
    if (valid && _latestTime != null && measured < _latestTime!) return;
    _clearPosition();
    if (!valid) {
      _error = snapshot['status'] as String? ?? 'Không lấy được vị trí';
      _permissionDenied = snapshot['permissionGranted'] == false;
      _gpsOff = snapshot['gpsEnabled'] == false || (snapshot['gpsEnabled'] != true && snapshot['fixState'] == 'DISABLED');
      if (_gpsOff || _permissionDenied) _settle(false);
      if (_permissionDenied) {
        _problem = LocationProblem.permission;
      } else if (_gpsOff) {
        _problem = LocationProblem.gpsOff;
      } else if (_problem == LocationProblem.permission || _problem == LocationProblem.gpsOff) {
        _problem = LocationProblem.none;
      }
      _gpsStatus = _permissionDenied ? 'Chưa cấp quyền vị trí'
          : _gpsOff ? 'GPS đang tắt'
          : snapshot['fixState'] == 'ACQUIRING' || (snapshot['gpsEnabled'] == true && snapshot['fixState'] == 'DISABLED') ? 'Đang lấy vị trí'
          : snapshot['fixState'] == 'TIMEOUT' || _error!.contains('Hết thời gian chờ') ? 'Hết thời gian chờ định vị'
          : 'Không lấy được vị trí';
      notifyListeners();
      return;
    }
    _permissionDenied = false;
    _gpsOff = false;
    if (_problem == LocationProblem.permission || _problem == LocationProblem.gpsOff) _problem = LocationProblem.none;
    _latestTime = measured;
    _position = Map<String, dynamic>.from(snapshot);
    _gpsStatus = 'Đã có vị trí mới';
    _expiry = Timer(Duration(milliseconds: 120000 - age), () {
      _position = null;
      _gpsStatus = _sharing ? 'Đang lấy vị trí' : 'Chưa bật chia sẻ vị trí';
      notifyListeners();
    });
    notifyListeners();
  }

  void _applyReport(Map<String, dynamic> snapshot) {
    final Object? state = snapshot['uploadState'];
    if (state == 'SESSION_ENDED') {
      if (!_endedFired) { _endedFired = true; _settle(false); onRefused?.call(); }
      return;
    }
    if (snapshot['recording'] != true || !_sharing) return;
    final Object? at = snapshot['uploadedAt'];
    final Duration age = at is int ? _clock().difference(DateTime.fromMillisecondsSinceEpoch(at, isUtc: true)) : Duration.zero;
    if (at is int && at != _ackWallMs && age < freshAck) {
      _ackWallMs = at;
      _lastUpload = DateTime.fromMillisecondsSinceEpoch(at, isUtc: true);
      _error = null;
      _uploadFailed = false;
      _ackTimer?.cancel();
      _ackTimer = Timer(age.isNegative ? freshAck : freshAck - age, notifyListeners);
      _settle(true);
      final Object? share = snapshot['shouldShare'];
      final Object? intent = snapshot['intentOnline'];
      onAck?.call(LocationAck(shouldShare: share is bool ? share : null, intentOnline: intent is bool ? intent : null));
    }
    if (state == 'FAILED') {
      _error = 'Chưa gửi được vị trí. Kiểm tra kết nối.';
      _uploadFailed = true;
    } else if (state == 'REFUSED') {
      if (!_refusedSeen) { _refusedSeen = true; onRefused?.call(); }
    } else if (state == 'OK') {
      _refusedSeen = false;
    }
    notifyListeners();
  }

  @override
  void dispose() {
    ++_epoch;
    _sharing = false;
    _observeRecording = false;
    _clearPosition();
    _ackTimer?.cancel();
    _settle(false);
    unawaited(_sub?.cancel());
    if (_observing) WidgetsBinding.instance.removeObserver(this);
    session.removeListener(_sessionChanged);
    super.dispose();
  }
}

final Expando<ShipLocationReporter> _reporters = Expando<ShipLocationReporter>('ship-location-reporter');

ShipLocationReporter reporterFor(SessionController session) => _reporters[session] ??= ShipLocationReporter(session: session);
