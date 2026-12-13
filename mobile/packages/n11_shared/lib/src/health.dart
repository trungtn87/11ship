import 'dart:async';
import 'dart:convert';
import 'dart:typed_data' show BytesBuilder;
import 'dart:io';

import 'package:flutter/foundation.dart';

import 'errors.dart';

const Duration kHealthTimeout = Duration(seconds: 15);
const String kLivePath = '/v1/health/live';
const String kReadyPath = '/v1/health/ready';

const int _maxBodyBytes = 4096;

class RawHealthResponse {
  const RawHealthResponse({required this.status, required this.body, this.oversize = false});

  final int status;
  final String body;

  final bool oversize;
}

typedef HealthTransport = Future<RawHealthResponse> Function(Uri uri, Duration timeout);

enum ProbeState { pending, skipped, ok, failed }

@immutable
class ProbeResult {
  const ProbeResult._(this.state, {this.reason, this.httpStatus, this.elapsedMs = 0});

  const ProbeResult.ok({required int httpStatus, required int elapsedMs}) : this._(ProbeState.ok, httpStatus: httpStatus, elapsedMs: elapsedMs);

  const ProbeResult.failed(HealthFailureReason reason, {int? httpStatus, required int elapsedMs})
      : this._(ProbeState.failed, reason: reason, httpStatus: httpStatus, elapsedMs: elapsedMs);

  static const ProbeResult pending = ProbeResult._(ProbeState.pending);
  static const ProbeResult skipped = ProbeResult._(ProbeState.skipped);

  final ProbeState state;
  final HealthFailureReason? reason;
  final int? httpStatus;
  final int elapsedMs;
}

@immutable
class HealthSnapshot {
  const HealthSnapshot({required this.phase, required this.generation, required this.live, required this.ready, this.lastCheckedAt});

  const HealthSnapshot.initial()
      : phase = HealthPhase.checking,
        generation = 0,
        live = ProbeResult.pending,
        ready = ProbeResult.pending,
        lastCheckedAt = null;

  final HealthPhase phase;

  final int generation;
  final ProbeResult live;
  final ProbeResult ready;

  final DateTime? lastCheckedAt;
}

bool isHealthBody(Object? value, String expected) {
  if (value is! Map<String, dynamic>) {
    return false;
  }
  final Object? data = value['data'];
  if (data is! Map<String, dynamic>) {
    return false;
  }
  return data['status'] == expected;
}

HealthPhase derivePhase(ProbeResult live, ProbeResult ready) {
  if (live.state == ProbeState.pending) {
    return HealthPhase.checking;
  }
  if (live.state == ProbeState.failed) {
    return _phaseOfReason(live.reason!, liveWasOk: false);
  }
  if (live.state != ProbeState.ok) {
    return HealthPhase.checking;
  }
  if (ready.state == ProbeState.ok) {
    return HealthPhase.ready;
  }
  if (ready.state == ProbeState.failed) {
    return _phaseOfReason(ready.reason!, liveWasOk: true);
  }
  return HealthPhase.checking;
}

HealthPhase _phaseOfReason(HealthFailureReason reason, {required bool liveWasOk}) {
  switch (reason) {
    case HealthFailureReason.offline:
      return HealthPhase.offline;
    case HealthFailureReason.timeout:
      return HealthPhase.timeout;
    case HealthFailureReason.tls:
      return HealthPhase.tlsFailed;
    case HealthFailureReason.notReady:
      return liveWasOk ? HealthPhase.backendNotReady : HealthPhase.badResponse;
    case HealthFailureReason.badResponse:
    case HealthFailureReason.unexpectedStatus:
      return HealthPhase.badResponse;
  }
}

Future<RawHealthResponse> httpHealthTransport(Uri uri, Duration timeout) async {
  final HttpClient client = HttpClient()
    ..connectionTimeout = timeout
    ..idleTimeout = const Duration(seconds: 1);
  try {
    return await _get(client, uri).timeout(timeout);
  } finally {
    client.close(force: true);
  }
}

Future<RawHealthResponse> _get(HttpClient client, Uri uri) async {
  final HttpClientRequest request = await client.getUrl(uri);
  request.followRedirects = false;
  request.headers.set(HttpHeaders.acceptHeader, 'application/json');
  request.headers.set(HttpHeaders.cacheControlHeader, 'no-cache');
  final HttpClientResponse response = await request.close();
  final BytesBuilder bytes = BytesBuilder(copy: false);
  bool oversize = false;
  await for (final List<int> chunk in response) {
    if (bytes.length + chunk.length > _maxBodyBytes) {
      oversize = true;
      break;
    }
    bytes.add(chunk);
  }
  return RawHealthResponse(status: response.statusCode, body: utf8.decode(bytes.takeBytes(), allowMalformed: true), oversize: oversize);
}

class HealthMonitor extends ChangeNotifier {
  HealthMonitor({
    required this.baseUrl,
    required this.transport,
    this.timeout = kHealthTimeout,
    this.pollInterval,
    this.shouldPoll,
    DateTime Function()? clock,
  }) : _clock = clock ?? DateTime.now;

  final Uri? baseUrl;
  final HealthTransport transport;
  final Duration timeout;

  final Duration? pollInterval;

  final bool Function()? shouldPoll;
  final DateTime Function() _clock;

  static const Duration _grace = Duration(milliseconds: 250);

  HealthSnapshot _snapshot = const HealthSnapshot.initial();
  int _generation = 0;
  bool _running = false;
  bool _disposed = false;
  Timer? _pollTimer;

  HealthSnapshot get snapshot => _snapshot;

  void start() {
    _running = true;
    unawaited(check());
  }

  void stop() {
    _running = false;
    _clearPoll();
    _generation += 1;
  }

  Future<HealthSnapshot> check() async {
    _clearPoll();
    _generation += 1;
    final int generation = _generation;
    final Uri? base = baseUrl;
    if (base == null) {
      _set(HealthSnapshot(phase: HealthPhase.notConfigured, generation: generation, live: ProbeResult.skipped, ready: ProbeResult.skipped));
      return _snapshot;
    }
    _set(HealthSnapshot(phase: HealthPhase.checking, generation: generation, live: ProbeResult.pending, ready: ProbeResult.pending, lastCheckedAt: _snapshot.lastCheckedAt));

    final ProbeResult live = await _probe(base.replace(path: kLivePath), 'ok');
    if (generation != _generation) {
      return _snapshot;
    }
    _set(HealthSnapshot(phase: HealthPhase.checking, generation: generation, live: live, ready: ProbeResult.pending, lastCheckedAt: _snapshot.lastCheckedAt));

    ProbeResult ready;
    if (live.state == ProbeState.ok) {
      ready = await _probe(base.replace(path: kReadyPath), 'ready');
      if (generation != _generation) {
        return _snapshot;
      }
    } else {
      ready = ProbeResult.skipped;
    }
    _set(HealthSnapshot(phase: derivePhase(live, ready), generation: generation, live: live, ready: ready, lastCheckedAt: _clock()));
    _schedulePoll(generation);
    return _snapshot;
  }

  void markOffline() {
    _generation += 1;
    _set(HealthSnapshot(
      phase: HealthPhase.offline,
      generation: _generation,
      live: const ProbeResult.failed(HealthFailureReason.offline, elapsedMs: 0),
      ready: ProbeResult.skipped,
      lastCheckedAt: _snapshot.lastCheckedAt,
    ));
  }

  Future<ProbeResult> _probe(Uri uri, String expected) async {
    final Stopwatch stopwatch = Stopwatch()..start();
    ProbeResult failed(HealthFailureReason reason, [int? status]) =>
        ProbeResult.failed(reason, httpStatus: status, elapsedMs: stopwatch.elapsedMilliseconds);

    final RawHealthResponse response;
    try {
      response = await transport(uri, timeout).timeout(timeout + _grace);
    } on TimeoutException {
      return failed(HealthFailureReason.timeout);
    } on TlsException {
      return failed(HealthFailureReason.tls);
    } catch (_) {
      return failed(HealthFailureReason.offline);
    }
    final int status = response.status;
    if (expected == 'ready' && status == 503) {
      return failed(HealthFailureReason.notReady, 503);
    }
    if (status != 200) {
      return failed(HealthFailureReason.unexpectedStatus, status);
    }
    if (response.oversize || response.body.length > _maxBodyBytes) {
      return failed(HealthFailureReason.badResponse, status);
    }
    final Object? decoded;
    try {
      decoded = jsonDecode(response.body);
    } catch (_) {
      return failed(HealthFailureReason.badResponse, status);
    }
    if (isHealthBody(decoded, expected)) {
      return ProbeResult.ok(httpStatus: status, elapsedMs: stopwatch.elapsedMilliseconds);
    }
    return failed(HealthFailureReason.badResponse, status);
  }

  void _set(HealthSnapshot snapshot) {
    if (_disposed) {
      return;
    }
    _snapshot = snapshot;
    notifyListeners();
  }

  void _clearPoll() {
    _pollTimer?.cancel();
    _pollTimer = null;
  }

  void _schedulePoll(int generation) {
    final Duration? interval = pollInterval;
    if (!_running || interval == null || interval <= Duration.zero || generation != _generation || _disposed) {
      return;
    }
    _pollTimer = Timer(interval, () {
      _pollTimer = null;
      if (!_running || _disposed) {
        return;
      }
      final bool Function()? gate = shouldPoll;
      if (gate == null || gate()) {
        unawaited(check());
      } else {
        _schedulePoll(_generation);
      }
    });
  }

  @override
  void dispose() {
    _disposed = true;
    _running = false;
    _clearPoll();
    super.dispose();
  }
}
