import 'package:flutter/material.dart';
import 'package:n11_m14_map/n11_m14_map.dart';
import 'package:n11_shared/n11_shared.dart';

Map<String, dynamic> _pin(double lat, double lng, String label, int color) => <String, dynamic>{'lat': lat, 'lon': lng, 'label': label, 'color': color};

M07MapBuilder? foodMapBuilder() => kM14MapEnabled
    ? (BuildContext context, List<M07MapPin> pins, [List<List<double>> route = const <List<double>>[]]) => M14OfflineMap(pins: <Map<String, dynamic>>[for (final M07MapPin p in pins) _pin(p.lat, p.lng, p.label, p.color)], route: route)
    : null;

M07PinPickerBuilder? foodPinPicker() => kM14MapEnabled
    ? (BuildContext context, {required void Function(double lat, double lng) onPick, double? lat, double? lng, String? label}) => M14OfflineMap(
          focusPin: true,
          pins: <Map<String, dynamic>>[if (lat != null && lng != null) _pin(lat, lng, 'Điểm giao', 0xFFC0392B)],
          onPoint: (double la, double lo, bool inside) {
            if (inside) {
              onPick(la, lo);
            }
          },
        )
    : null;

M07PinPickerBuilder? foodPinPickScreen() => kM14MapEnabled
    ? (BuildContext context, {required void Function(double lat, double lng) onPick, double? lat, double? lng, String? label}) =>
          FoodPinPickScreen(title: label ?? 'Ghim vị trí', initialLat: lat, initialLng: lng, onPick: onPick)
    : null;

typedef FoodPinMapBuilder = Widget Function(
  BuildContext context,
  List<Map<String, dynamic>> pins,
  void Function(double lat, double lng, bool inside) onPoint,
  void Function(String error) onError,
);

const List<double> _caoBangBounds = <double>[106.0, 22.43, 106.52, 22.91];

bool _validPoint(double? lat, double? lng) =>
    lat != null && lng != null && lat.isFinite && lng.isFinite && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;

bool _insideCaoBang(double lat, double lng) =>
    _validPoint(lat, lng) && lng >= _caoBangBounds[0] && lat >= _caoBangBounds[1] && lng <= _caoBangBounds[2] && lat <= _caoBangBounds[3];

String _locationMessage(LocationFailure failure) => switch (failure) {
      LocationFailure.denied => 'Chưa được cấp quyền vị trí. Hãy cho phép trong cài đặt ứng dụng, hoặc chạm bản đồ để chọn.',
      LocationFailure.disabled => 'Hãy bật định vị trên điện thoại rồi thử lại, hoặc chạm bản đồ để chọn.',
      LocationFailure.timeout => 'Chưa lấy được vị trí. Hãy thử lại ở nơi thoáng hơn, hoặc chạm bản đồ để chọn.',
      LocationFailure.unavailable => 'Điện thoại chưa cung cấp vị trí hợp lệ. Hãy thử lại, hoặc chạm bản đồ để chọn.',
    };

class FoodPinPickScreen extends StatefulWidget {
  const FoodPinPickScreen({super.key, required this.title, required this.onPick, this.initialLat, this.initialLng, this.mapBuilder, this.location});
  final String title;
  final double? initialLat;
  final double? initialLng;
  final void Function(double lat, double lng) onPick;
  final FoodPinMapBuilder? mapBuilder;
  final LocationProvider? location;
  @override
  State<FoodPinPickScreen> createState() => _FoodPinPickScreenState();
}

class _FoodPinPickScreenState extends State<FoodPinPickScreen> {
  double? _lat;
  double? _lng;
  String? _error;
  String? _locateError;
  LocationFix? _approximatePosition;
  bool _locating = false;
  bool _done = false;
  int _pointRevision = 0;
  Widget? _map;
  Object? _mapKey;

  @override
  void initState() {
    super.initState();
    if (_validPoint(widget.initialLat, widget.initialLng)) {
      _lat = widget.initialLat;
      _lng = widget.initialLng;
    }
  }

  bool get _hasPoint => _validPoint(_lat, _lng);

  void _onPoint(double lat, double lng, bool inside) {
    if (!mounted || _done) return;
    if (!inside || !_validPoint(lat, lng)) {
      ScaffoldMessenger.of(context)
        ..hideCurrentSnackBar()
        ..showSnackBar(const SnackBar(content: Text('Vị trí nằm ngoài vùng bản đồ hỗ trợ. Vui lòng chọn điểm khác.')));
      return;
    }
    _pointRevision++;
    setState(() {
      _lat = lat;
      _lng = lng;
      _locateError = null;
      _approximatePosition = null;
    });
  }

  Future<void> _locateCurrent() async {
    if (_locating || _done) return;
    setState(() {
      _locating = true;
      _locateError = null;
    });
    final int revision = _pointRevision;
    try {
      final LocationFix fix = await (widget.location ?? MethodChannelLocationProvider()).currentFix();
      if (!mounted || _done || revision != _pointRevision) return;
      if (!_insideCaoBang(fix.latitude, fix.longitude)) {
        setState(() {
          _approximatePosition = null;
          _locateError = 'Điểm định vị nằm ngoài vùng bản đồ Cao Bằng. Hãy chạm bản đồ để chọn.';
        });
        return;
      }
      if (fix.approximate) {
        setState(() => _approximatePosition = _hasPoint ? null : fix);
        return;
      }
      _pointRevision++;
      setState(() {
        _lat = fix.latitude;
        _lng = fix.longitude;
      });
    } on LocationException catch (error) {
      if (!mounted || _done || revision != _pointRevision) return;
      setState(() => _locateError = _locationMessage(error.failure));
    } finally {
      if (mounted) setState(() => _locating = false);
    }
  }

  void _confirm() {
    if (_done || !_hasPoint) return;
    _done = true;
    widget.onPick(_lat!, _lng!);
  }

  Widget _buildMap(BuildContext context) {
    final LocationFix? hint = _approximatePosition;
    final Object key = (_lat, _lng, hint);
    if (_map != null && _mapKey == key) return _map!;
    _mapKey = key;
    final List<Map<String, dynamic>> pins = <Map<String, dynamic>>[
      if (_hasPoint) _pin(_lat!, _lng!, widget.title, 0xFFC0392B),
      if (hint != null) _pin(hint.latitude, hint.longitude, 'Vị trí tương đối', 0xFF2467A5),
    ];
    void onError(String e) {
      if (mounted) setState(() => _error = e);
    }

    return _map = widget.mapBuilder != null
        ? widget.mapBuilder!(context, pins, _onPoint, onError)
        : M14OfflineMap(focusPin: true, pins: pins, onPoint: _onPoint, onError: onError);
  }

  @override
  Widget build(BuildContext context) {
    final ThemeData theme = Theme.of(context);
    return Scaffold(
      resizeToAvoidBottomInset: false,
      appBar: AppBar(title: Text(widget.title)),
      body: Column(
        children: <Widget>[
          Container(
            width: double.infinity,
            color: theme.colorScheme.surfaceContainerHighest,
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
            child: Text(
              _approximatePosition != null
                  ? 'Ghim xanh là vị trí tương đối. Chạm bản đồ để chọn đúng điểm.'
                  : _hasPoint
                      ? 'Chạm bản đồ để đặt ghim · chạm lần nữa để dời ghim'
                      : 'Chạm bản đồ để đặt ghim',
              key: const Key('pin-instruction'),
            ),
          ),
          Expanded(
            child: Stack(
              children: <Widget>[
                Positioned.fill(child: _buildMap(context)),
                if (!_hasPoint && _approximatePosition == null)
                  IgnorePointer(
                    child: Center(child: Icon(Icons.place, key: const Key('pin-hint'), size: 48, color: theme.colorScheme.error.withValues(alpha: 0.7))),
                  ),
              ],
            ),
          ),
          SafeArea(
            top: false,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(16, 10, 16, 12),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: <Widget>[
                  if (_error != null)
                    Padding(padding: const EdgeInsets.only(bottom: 6), child: Text(_error!, key: const Key('pin-error'), style: TextStyle(color: theme.colorScheme.error))),
                  if (_locateError != null)
                    Padding(padding: const EdgeInsets.only(bottom: 6), child: Text(_locateError!, key: const Key('locate-error'), style: TextStyle(color: theme.colorScheme.error))),
                  OutlinedButton.icon(
                    key: const Key('pin-current-location'),
                    onPressed: _locating || _done ? null : _locateCurrent,
                    icon: const Icon(Icons.my_location),
                    label: Text(_locating ? 'Đang lấy vị trí…' : 'Vị trí hiện tại'),
                  ),
                  const SizedBox(height: 8),
                  Text(_hasPoint ? 'Đã chọn: ${_lat!.toStringAsFixed(5)}, ${_lng!.toStringAsFixed(5)}' : 'Chưa chọn vị trí', key: const Key('pin-preview')),
                  const SizedBox(height: 8),
                  FilledButton(key: const Key('pin-confirm'), onPressed: _hasPoint ? _confirm : null, child: const Text('Xác nhận vị trí')),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}
