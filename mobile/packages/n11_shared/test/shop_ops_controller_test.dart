import 'dart:async';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_shared/testing.dart';

const AppConfig config = AppConfig(apiBaseUrl: 'https://api.example.test', deviceEnvironment: 'fixture-env');

HourRange day(String o, String c) => HourRange(open: o, close: c, kind: RangeKind.day);

Future<({SessionController session, FakeApiTransport api, FakeShopOpsServer server, ShopOpsController ops, FakeLocationProvider gps})> setup() async {
  final FakeApiTransport api = FakeApiTransport();
  installAccountRoutes(api);
  final FakeShopOpsServer server = FakeShopOpsServer(api);
  final SessionController session = createSessionController(ClientApp.food, config, transport: api, bridge: FakeDeviceBridge());
  await session.start();
  expect(await session.login(phone: '0901234567', password: 'Correct-Horse-9'), isTrue);
  final FakeLocationProvider gps = FakeLocationProvider();
  final ShopOpsController ops = ShopOpsController(session: session, location: gps, pollEvery: Duration.zero);
  await ops.load();
  return (session: session, api: api, server: server, ops: ops, gps: gps);
}

void main() {
  test('dismissed write failures stay dismissed when an older request completes; unknown intent survives', () async {
    final t = await setup();
    t.ops.applyAllWeek(<HourRange>[day('17:00', '23:00')]);
    final Completer<ApiResponse> late = Completer<ApiResponse>();
    t.api.routes['PUT /v1/shop/me/business-hours'] = (String m, String p, Map<String, String> h, String b) => late.future;
    final Future<bool> saving = t.ops.saveHours();
    await Future<void>.delayed(Duration.zero);
    final PendingWrite sent = t.ops.pending!;
    t.ops.dismissWriteFailure(notify: false);
    late.complete(apiError(400, 'BAD_REQUEST'));
    expect(await saving, isFalse);
    expect(t.ops.pending, isNull);
    expect(t.ops.writeFailure, isNull);
    t.api.failNext = const AuthFailure(AuthFailureKind.unknownOutcome);
    expect(await t.ops.saveHours(), isFalse);
    final PendingWrite unknown = t.ops.pending!;
    t.ops.dismissWriteFailure();
    expect(t.ops.pending!.body, unknown.body);
    expect(t.ops.pending!.key, unknown.key);
    expect(t.ops.locked, isTrue);
    expect(sent.body, unknown.body);
    t.ops.dispose();
  });

  test('loads the shop, schedule and the SERVER availability; a failed refresh keeps the data and says it is out of date', () async {
    final t = await setup();
    expect(t.ops.loadState, OpsLoad.ready);
    expect(t.ops.overview!.name, 'Ốc 11');
    expect(t.ops.overview!.availability.reason, 'NO_BUSINESS_HOURS');
    expect(t.ops.overview!.availability.evaluatedAt, DateTime.utc(2026, 10, 14, 11, 30));
    t.server.readFailure = 503;
    await t.ops.refresh();
    expect(t.ops.stale, isTrue);
    expect(t.ops.overview!.name, 'Ốc 11');
    expect(t.ops.loadState, OpsLoad.ready);
    t.server.readFailure = null;
    await t.ops.refresh();
    expect(t.ops.stale, isFalse);
  });

  test('a first load that fails is a load failure (not an empty form), and Thử lại works', () async {
    final FakeApiTransport api = FakeApiTransport();
    installAccountRoutes(api);
    final FakeShopOpsServer server = FakeShopOpsServer(api)..readFailure = 503;
    final SessionController session = createSessionController(ClientApp.food, config, transport: api, bridge: FakeDeviceBridge());
    await session.start();
    await session.login(phone: '0901234567', password: 'Correct-Horse-9');
    final ShopOpsController ops = ShopOpsController(session: session, location: FakeLocationProvider(), pollEvery: Duration.zero);
    await ops.load();
    expect(ops.loadState, OpsLoad.failed);
    expect(ops.overview, isNull);
    server.readFailure = null;
    await ops.load();
    expect(ops.loadState, OpsLoad.ready);
  });

  test('saving hours writes the whole week once, reads it back, and the draft becomes what the server holds', () async {
    final t = await setup();
    t.ops.applyAllWeek(<HourRange>[day('17:00', '23:00')]);
    t.ops.setDay(6, <HourRange>[day('17:00', '22:00')]);
    expect(t.ops.hoursDirty, isTrue);
    expect(await t.ops.saveHours(), isTrue);
    expect(t.server.effects, hasLength(1));
    expect((t.server.effects.single['intervals']! as List<Object?>), hasLength(7));
    expect(t.server.effects.single['expected_version'], 2);
    expect(t.ops.overview!.version, 3);
    expect(t.ops.hoursDirty, isFalse);
    expect(t.ops.pending, isNull);
    expect(t.ops.notice, 'Đã lưu lịch hoạt động.');
  });

  test('the form stays locked until the read-back after a save has landed, so a slow read cannot overwrite what is typed meanwhile', () async {
    final t = await setup();
    t.ops.applyAllWeek(<HourRange>[day('17:00', '23:00')]);
    final Completer<ApiResponse> slowRead = Completer<ApiResponse>();
    t.api.routes['GET /v1/shop/me'] = (String m, String p, Map<String, String> h, String b) => slowRead.future;
    final Future<bool> saving = t.ops.saveHours();
    await pumpEventQueue();
    expect(t.server.effects, hasLength(1));
    expect(t.ops.locked, isTrue);
    slowRead.complete(json(200, <String, Object?>{'data': t.server.view()}));
    expect(await saving, isTrue);
    expect(t.ops.locked, isFalse);
    expect(t.ops.hoursDirty, isFalse);
  });

  test('UNKNOWN outcome keeps the key and body; edits and other writes are locked; a retry that is still offline keeps them; the retry that lands writes ONCE', () async {
    final t = await setup();
    t.ops.applyAllWeek(<HourRange>[day('17:00', '23:00')]);
    t.server.loseAnswerOnce = true;
    expect(await t.ops.saveHours(), isFalse);
    final PendingWrite first = t.ops.pending!;
    expect(t.ops.locked, isTrue);
    expect(t.ops.writeFailure!.outcomeUnknown, isTrue);
    expect(t.server.effects, hasLength(1), reason: 'the server did commit; the app does not know');

    t.ops.setDay(2, <HourRange>[day('08:00', '09:00')]);
    expect(t.ops.hoursDraft[2].single, day('17:00', '23:00'));
    t.ops.profile.name = 'Tên khác';
    expect(await t.ops.saveProfile(), isFalse);
    expect(await t.ops.saveHours(), isFalse);
    expect(t.server.arrived, hasLength(1));

    t.api.failNext = const AuthFailure(AuthFailureKind.unknownOutcome);
    expect(await t.ops.retryPending(), isFalse);
    expect(t.ops.pending!.key, first.key);
    expect(t.ops.pending!.body, first.body);
    expect(t.ops.locked, isTrue);

    expect(await t.ops.retryPending(), isTrue);
    expect(t.server.effects, hasLength(1));
    expect(t.server.version, 3);
    expect(t.server.arrived.toSet(), <String>{'hours:${first.key}'});
    expect(t.ops.pending, isNull);
    expect(t.ops.locked, isFalse);
    expect(t.ops.overview!.version, 3);
  });

  test('a definite refusal releases the pending write (it is not an unknown outcome)', () async {
    final t = await setup();
    t.server.status = 'DISABLED';
    await t.ops.refresh();
    expect(t.ops.readOnly, isTrue);
    t.ops.applyAllWeek(<HourRange>[day('17:00', '23:00')]);
    expect(await t.ops.saveHours(), isFalse);
    expect(t.server.arrived, isEmpty, reason: 'a DISABLED shop sends no write');
  });

  test('a conflict keeps the draft; loading the new data replaces it only when the person asks', () async {
    final t = await setup();
    t.ops.profile.name = 'Ốc 11 Mới';
    t.server.changeElsewhere(newName: 'Ốc 11 Nơi Khác');
    expect(await t.ops.saveProfile(), isFalse);
    expect(t.ops.conflict, isTrue);
    expect(t.ops.pending, isNull);
    expect(t.ops.profile.name, 'Ốc 11 Mới');
    expect(t.server.effects, isEmpty);
    await t.ops.refresh();
    expect(t.ops.profile.name, 'Ốc 11 Mới', reason: 'a refresh never overwrites a draft that holds edits or a conflict');
    expect(await t.ops.loadNewReplacingDrafts(), isTrue);
    expect(t.ops.profile.name, 'Ốc 11 Nơi Khác');
    expect(t.ops.conflict, isFalse);
  });

  test('a draft kept across a refresh still carries the version it was based on, so a change made elsewhere is not overwritten silently', () async {
    final t = await setup();
    t.ops.profile.name = 'Ốc 11 Mới';
    t.server.changeElsewhere(newName: 'Ốc 11 Nơi Khác');
    await t.ops.refresh();
    expect(t.ops.profile.name, 'Ốc 11 Mới');
    expect(await t.ops.saveProfile(), isFalse);
    expect(t.ops.conflict, isTrue);
    expect(t.server.effects, isEmpty, reason: 'the server refused the stale write');
  });

  test('keeping the draft after a conflict takes the new version as the base and closes the conflict, so the next save goes through', () async {
    final t = await setup();
    t.ops.profile.name = 'Ốc 11 Mới';
    t.server.changeElsewhere(newName: 'Ốc 11 Nơi Khác');
    expect(await t.ops.saveProfile(), isFalse);
    expect(t.ops.conflict, isTrue);
    await t.ops.keepDraftAfterConflict();
    expect(t.ops.conflict, isFalse);
    expect(t.ops.profile.name, 'Ốc 11 Mới');
    expect(await t.ops.saveProfile(), isTrue);
    expect(t.server.effects, hasLength(1));
  });

  test('load() while a refresh is running and then fails does not leave the screen loading forever', () async {
    final t = await setup();
    final Completer<ApiResponse> slow = Completer<ApiResponse>();
    t.api.routes['GET /v1/shop/me'] = (String m, String p, Map<String, String> h, String b) => slow.future;
    final Future<void> refreshing = t.ops.refresh();
    await Future<void>.delayed(Duration.zero);
    await t.ops.load();
    expect(t.ops.loadState, isNot(OpsLoad.loading));
    slow.complete(apiError(503, 'SERVICE_UNAVAILABLE'));
    await refreshing;
    expect(t.ops.loadState, isNot(OpsLoad.loading));
    expect(t.ops.stale, isTrue);
  });

  test('profile: invalid input sends nothing; GPS denial keeps the stored position; a fresh fix is sent; empty optional fields are null', () async {
    final t = await setup();
    t.ops.profile.phone = '12';
    t.ops.profile.address = '  ';
    expect(await t.ops.saveProfile(), isFalse);
    expect(t.ops.profileErrors.keys, containsAll(<String>['phone', 'address']));
    expect(t.server.arrived, isEmpty);

    t.ops.revertProfile();
    t.gps.failure = LocationFailure.denied;
    await t.ops.capturePosition();
    expect(t.ops.locationFailure, LocationFailure.denied);
    expect(t.ops.fix, isNull);
    expect(t.ops.overview!.pickupLat, 22.6657);

    t.gps.failure = null;
    await t.ops.capturePosition();
    expect(t.ops.profileDirty, isTrue);
    t.ops.profile.name = '  Ốc 11 Mới ';
    t.ops.profile.zalo = '';
    expect(await t.ops.saveProfile(), isTrue);
    final Map<String, Object?> effect = t.server.effects.single;
    expect(effect['name'], 'Ốc 11 Mới');
    expect(effect['zalo'], isNull);
    expect(effect['pickup_lat'], 10.0123);
    expect(t.ops.fix, isNull);
  });

  test('saved but the read-back failed: the data is stored, the screen says so, and Tải lại finishes it', () async {
    final t = await setup();
    t.ops.applyAllWeek(<HourRange>[day('17:00', '23:00')]);
    t.api.routes['GET /v1/shop/me'] = (String m, String p, Map<String, String> h, String b) async => apiError(503, 'SERVICE_UNAVAILABLE');
    expect(await t.ops.saveHours(), isTrue);
    expect(t.ops.savedNotReloaded, isTrue);
    expect(t.ops.pending, isNull);
    t.api.routes['GET /v1/shop/me'] = (String m, String p, Map<String, String> h, String b) async => json(200, <String, Object?>{'data': t.server.view()});
    await t.ops.reloadAfterSave();
    expect(t.ops.savedNotReloaded, isFalse);
    expect(t.ops.overview!.version, 3);
  });

  test('a session that ends drops the drafts and the pending write: nothing is replayed under another account', () async {
    final t = await setup();
    t.ops.applyAllWeek(<HourRange>[day('17:00', '23:00')]);
    t.server.loseAnswerOnce = true;
    await t.ops.saveHours();
    expect(t.ops.pending, isNotNull);
    await t.session.logout();
    expect(t.ops.pending, isNull);
    expect(t.ops.overview, isNull);
    expect(t.ops.hoursDraft.every((List<HourRange> d) => d.isEmpty), isTrue);
    expect(await t.ops.retryPending(), isFalse);
    expect(t.server.arrived, hasLength(1));
  });
}
