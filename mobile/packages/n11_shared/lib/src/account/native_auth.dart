import 'dart:convert';
import 'dart:io' show Platform;

import 'api_client.dart';
import 'device_bridge.dart';

enum ClientApp {
  food('FOOD', 'SHIP'),
  ship('SHIP', 'FOOD');
  const ClientApp(this.label, this.peerLabel);
  final String label;
  final String peerLabel;
}

String clientPlatformLabel() => Platform.isIOS ? 'IOS' : 'ANDROID';

class NativeAuthApi {
  NativeAuthApi({required this.app, required this.transport, required this.bridge, required this.environment});
  final ClientApp app;
  final ApiTransport transport;
  final DeviceBridge bridge;
  final String environment;

  Future<Map<String, Object?>> deviceBlock() async => <String, Object?>{
    'device_id': await bridge.deviceId(), 'platform': clientPlatformLabel(), 'app': app.label,
  };

  Future<ApiResponse> authCall(String path, String body, String idempotencyKey) =>
      transport.send('POST', path, body: utf8.encode(body), headers: <String, String>{'idempotency-key': idempotencyKey});

  Future<ApiResponse> signedCall(String method, String path, {required String token, String? body, String? idempotencyKey, Duration? timeout}) =>
      transport.send(method, path, timeout: timeout, body: body == null ? null : utf8.encode(body), headers: <String, String>{
        'authorization': 'Bearer $token',
        if (idempotencyKey != null) 'idempotency-key': idempotencyKey,
      });
}
