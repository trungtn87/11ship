library;

import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

export 'src/polyline6.dart';

const bool kM14MapEnabled = bool.fromEnvironment('M14_OFFLINE_MAP');

class M14OfflineMap extends StatelessWidget {
  const M14OfflineMap({super.key, this.pins = const <Map<String, dynamic>>[],
    this.route = const <List<double>>[], this.onPoint, this.onReady, this.onError, this.focusPin = false, this.centerRequest = 0, this.radiusCircle});
  final List<Map<String, dynamic>> pins;
  final List<List<double>> route;
  final bool focusPin;
  final int centerRequest;
  final Map<String, dynamic>? radiusCircle;
  final VoidCallback? onReady;
  final ValueChanged<String>? onError;
  final void Function(double latitude, double longitude, bool insideCoverage)? onPoint;

  @override
  Widget build(BuildContext context) {
    if (kIsWeb || (defaultTargetPlatform != TargetPlatform.android && defaultTargetPlatform != TargetPlatform.iOS)) {
      return const Center(child: Text('Bản đồ offline Cao Bằng chỉ có trên điện thoại'));
    }
    return _NativeMap(pins: pins, route: route, onPoint: onPoint, onReady: onReady, onError: onError, focusPin: focusPin, centerRequest: centerRequest, radiusCircle: radiusCircle);
  }
}

class _NativeMap extends StatefulWidget {
  const _NativeMap({required this.pins, required this.route, this.onPoint, this.onReady, this.onError, this.focusPin = false, this.centerRequest = 0, this.radiusCircle});
  final List<Map<String, dynamic>> pins;
  final List<List<double>> route;
  final bool focusPin;
  final int centerRequest;
  final Map<String, dynamic>? radiusCircle;
  final VoidCallback? onReady;
  final ValueChanged<String>? onError;
  final void Function(double, double, bool)? onPoint;
  @override
  State<_NativeMap> createState() => _NativeMapState();
}
class _NativeMapState extends State<_NativeMap> {
  MethodChannel? _channel;
  String? _sent;
  Map<String, dynamic> get _data => <String, dynamic>{'pins': widget.pins, 'route': widget.route, 'focus_pin': widget.focusPin,
    'select_points': widget.onPoint != null, 'center_request': widget.centerRequest, if (widget.radiusCircle != null) 'radius_circle': widget.radiusCircle};
  @override
  void didUpdateWidget(covariant _NativeMap oldWidget) {
    super.didUpdateWidget(oldWidget);
    _pushChanged();
  }
  void _pushChanged() {
    final MethodChannel? channel = _channel;
    if (channel == null) return;
    final String signature = jsonEncode(_data);
    if (signature == _sent) return;
    _sent = signature;
    channel.invokeMethod<void>('update', _data).catchError((Object _) {
      if (mounted) widget.onError?.call('Không cập nhật được ghim trên bản đồ. Hãy thử chạm lại.');
    });
  }
  @override
  void dispose() {
    _channel?.setMethodCallHandler(null);
    super.dispose();
  }
  @override
  Widget build(BuildContext context) {
    final Set<Factory<OneSequenceGestureRecognizer>> gestures = <Factory<OneSequenceGestureRecognizer>>{Factory<EagerGestureRecognizer>(EagerGestureRecognizer.new)};
    return defaultTargetPlatform == TargetPlatform.iOS
        ? UiKitView(viewType: 'vn.eleven/m14/map', gestureRecognizers: gestures, creationParams: _data, creationParamsCodec: const StandardMessageCodec(), onPlatformViewCreated: _created)
        : AndroidView(viewType: 'vn.eleven/m14/map', gestureRecognizers: gestures, creationParams: _data, creationParamsCodec: const StandardMessageCodec(), onPlatformViewCreated: _created);
  }

  void _created(int id) {
      if (!mounted) return;
      final MethodChannel channel = MethodChannel('vn.eleven/m14/map/$id');
      _channel = channel;
      channel.setMethodCallHandler((MethodCall call) async {
        if (!mounted) return;
        if (call.method == 'ready') widget.onReady?.call();
        if (call.method == 'error') widget.onError?.call(call.arguments as String);
        if (call.method == 'point') {
          final Map<dynamic, dynamic> p = call.arguments as Map;
          widget.onPoint?.call((p['lat'] as num).toDouble(), (p['lon'] as num).toDouble(), p['inside'] as bool);
        }
      });
      _sent = null;
      _pushChanged();
      channel.invokeMapMethod<String, dynamic>('state').then((Map<String, dynamic>? state) {
        if (!mounted) return;
        if (state?['error'] is String) { widget.onError?.call(state!['error'] as String); }
        else if (state?['ready'] == true) { widget.onReady?.call(); }
      }).catchError((Object error) { if (mounted) widget.onError?.call('Không mở được bản đồ Cao Bằng'); });
  }
}
