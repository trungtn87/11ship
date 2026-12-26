import 'dart:async';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_shared/testing.dart';

const AppConfig config = AppConfig(apiBaseUrl: 'https://api.example.test', deviceEnvironment: 'fixture-env');

class _FailingSave extends SampleCustomerOrders {
  _FailingSave() : super(SampleOrderStore());

  final Completer<void> gate = Completer<void>();
  int saves = 0;
  int clears = 0;

  @override
  Future<CartView?> saveCart({required String shopId, required List<DraftLine> lines, String? note}) async {
    saves++;
    await gate.future;
    throw const M07Failure(M07FailureKind.offline);
  }

  @override
  Future<void> clearCart() async {
    clears++;
  }
}

void main() {
  test('a session that ends while the cart is being saved does not leave the empty cart marked as unsaved, so signing in again never wipes the server cart', () async {
    final _FailingSave source = _FailingSave();
    final CartController cart = CartController(source: source);
    final Future<void> adding = cart.add(shopId: 's1', shopName: 'Quán', itemId: 'i1', name: 'Món', priceVnd: 30000);
    await Future<void>.delayed(Duration.zero);
    cart.adopt(null);
    source.gate.complete();
    await adding;
    expect(cart.unsaved, isFalse);
    expect(cart.isEmpty, isTrue);
    expect(await cart.reloadAfterRefusal(), isTrue);
    expect(source.clears, 0, reason: 'nothing may delete the server cart after the session ended');
  });

  test('a save that fails with no session change still stays unsaved for a retry', () async {
    final _FailingSave source = _FailingSave();
    final CartController cart = CartController(source: source);
    source.gate.complete();
    await cart.add(shopId: 's1', shopName: 'Quán', itemId: 'i1', name: 'Món', priceVnd: 30000);
    expect(cart.unsaved, isTrue);
    expect(cart.failure, isNotNull);
  });
  test('a token that vanished while signed in ends the session instead of leaving a half signed-in app', () async {
    final FakeApiTransport api = FakeApiTransport();
    installAccountRoutes(api);
    final FakeDeviceBridge bridge = FakeDeviceBridge();
    final SessionController session = createSessionController(ClientApp.food, config, transport: api, bridge: bridge);
    await session.start();
    expect(await session.login(phone: '0901234567', password: 'Correct-Horse-9'), isTrue);
    expect(session.status, SessionStatus.signedIn);
    bridge.token = null;
    await expectLater(session.protectedCall('GET', '/v1/client-auth/me'), throwsA(isA<AuthFailure>().having((AuthFailure f) => f.kind, 'kind', AuthFailureKind.sessionEnded)));
    expect(session.status, SessionStatus.guest);
    expect(session.sessionEndedNotice, isTrue);
  });

  test('a reload after an action is not dropped while a quiet poll is in flight: it runs right after, and a second quiet poll never piles up', () async {
    final List<Completer<int>> calls = <Completer<int>>[];
    final M07Fetcher<int> fetcher = M07Fetcher<int>(() {
      final Completer<int> next = Completer<int>();
      calls.add(next);
      return next.future;
    });
    expect(calls, hasLength(1));
    calls[0].complete(1);
    await pumpEventQueue();
    expect(fetcher.value, 1);
    unawaited(fetcher.reload(quiet: true));
    expect(calls, hasLength(2));
    final Future<void> afterAction = fetcher.reload();
    bool afterActionDone = false;
    unawaited(afterAction.then((_) => afterActionDone = true));
    unawaited(fetcher.reload(quiet: true));
    expect(calls, hasLength(2));
    calls[1].complete(2);
    await pumpEventQueue();
    expect(calls, hasLength(3), reason: 'the reload asked for while one was running runs once after it');
    expect(afterActionDone, isFalse, reason: 'the caller waits for the fresh answer, not the old one');
    calls[2].complete(3);
    await pumpEventQueue();
    expect(afterActionDone, isTrue);
    expect(fetcher.value, 3);
    expect(calls, hasLength(3));
    fetcher.dispose();
  });

  test('a reload asked for after dispose, while a poll is still running, returns at once', () async {
    final List<Completer<int>> calls = <Completer<int>>[];
    final M07Fetcher<int> fetcher = M07Fetcher<int>(() {
      final Completer<int> next = Completer<int>();
      calls.add(next);
      return next.future;
    });
    fetcher.dispose();
    await fetcher.reload().timeout(const Duration(seconds: 1));
    calls[0].complete(1);
    await pumpEventQueue();
  });
}
