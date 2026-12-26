import 'dart:async';

import 'package:flutter/foundation.dart';
import '../m02/availability_refresh.dart';

import '../account/session_controller.dart';
import '../flows/location.dart';
import '../addresses/address_controller.dart';
import '../m02/menu_models.dart';
import '../m07/m07_source.dart';
import '../m07/m07_widgets.dart';
import '../m11/m11_source.dart';
import 'm10_models.dart';
import 'm10_source.dart';

String _key(String itemId, String? note) => '$itemId|${(note ?? '').replaceAll(RegExp(r'\s+'), ' ').trim().toLowerCase()}';

class CartController extends ChangeNotifier {
  CartController({required this.source, this.isOwnShop});

  final Future<bool> Function(String shopId)? isOwnShop;

  bool Function()? keepsLinesOverEmpty;

  Future<bool> ownsShop(String shopId) async => await isOwnShop?.call(shopId) ?? false;

  late final AvailabilityRefresh freshness = AvailabilityRefresh(refresh: load, invalidate: () {
    _availabilityStale = true;
    _notify();
  });
  bool _online = false;
  bool _availabilityStale = true;
  bool get online => _online && !_availabilityStale;
  bool get availabilityStale => _availabilityStale;
  bool _reading = false;
  int _mutationEpoch = 0;
  int _replacedEpoch = 0;
  int _generation = 0;
  int get generation => _generation;
  Future<void>? _inFlight;
  final CustomerOrderSource source;

  String? _shopId;
  String _shopName = '';
  int? _feeEstimateVnd;
  String? _note;
  List<DraftLine> _lines = <DraftLine>[];
  bool _loaded = false;
  bool _syncing = false;
  bool _dirty = false;
  M07Failure? _failure;
  bool _disposed = false;

  String? get shopId => _shopId;
  String get shopName => _shopName;
  int? get feeEstimateVnd => _feeEstimateVnd;
  String? get note => _note;
  List<DraftLine> get lines => List<DraftLine>.unmodifiable(_lines);
  bool get loaded => _loaded;
  bool get isEmpty => _lines.isEmpty;
  int get count => _lines.fold(0, (int s, DraftLine l) => s + l.quantity);
  int get itemsVnd => _lines.fold(0, (int s, DraftLine l) => s + l.totalVnd);

  M07Failure? get failure => _failure;
  bool get unsaved => _dirty;

  int quantityOf(String itemId) => _lines.where((DraftLine l) => l.itemId == itemId).fold(0, (int s, DraftLine l) => s + l.quantity);

  bool needsReplace(String shopId) => _shopId != null && _shopId != shopId && _lines.isNotEmpty;

  Future<void> load() async {
    await _loadApplied();
  }

  Future<bool> reloadAfterRefusal() async {
    while (_inFlight != null) {
      await _inFlight;
    }
    return _loadApplied();
  }

  Future<bool> _loadApplied() async {
    if (_reading) return false;
    if (_syncing) {
      freshness.failed();
      return false;
    }
    if (_dirty) {
      await _save();
      if (_dirty || _disposed) return false;
    }
    return _readOnce();
  }

  Future<bool> _readOnce() async {
    final Completer<void> done = Completer<void>();
    _inFlight = done.future;
    _reading = true;
    final int epoch = _mutationEpoch;
    bool applied = false;
    bool restore = false;
    try {
      final CartView? view = await source.cart();
      if (_disposed || epoch != _mutationEpoch) return false;
      restore = view == null && !isEmpty && (keepsLinesOverEmpty?.call() ?? false);
      if (!restore) _apply(view);
      _loaded = true;
      _failure = null;
      _dirty = false;
      applied = true;
    } on M07Failure catch (failure) {
      _failure = failure;
      _availabilityStale = true;
      freshness.failed();
    } finally {
      _reading = false;
      _inFlight = null;
      done.complete();
    }
    if (restore) unawaited(_save());
    _notify();
    return applied;
  }

  void _availability(CartView? view) {
    _online = view?.online ?? false;
    _availabilityStale = false;
    freshness.arm(view?.nextRefreshMs);
  }

  void _apply(CartView? view) {
    _generation++;
    _availability(view);
    if (view == null) {
      _shopId = null;
      _shopName = '';
      _feeEstimateVnd = null;
      _lines = <DraftLine>[];
      _note = null;
      return;
    }
    _shopId = view.shopId;
    _shopName = view.shopName;
    _feeEstimateVnd = view.feeEstimateVnd;
    _note = view.note;
    _lines = <DraftLine>[for (final CartLine l in view.lines) DraftLine(itemId: l.itemId, name: l.name, quantity: l.quantity, priceVnd: l.priceVnd ?? 0, note: l.note)];
    _unavailable
      ..clear()
      ..addAll(<String>{for (final CartLine l in view.lines) if (!l.available) _key(l.itemId, l.note)});
  }

  final Set<String> _unavailable = <String>{};

  bool isUnavailable(DraftLine line) => _unavailable.contains(_key(line.itemId, line.note));
  bool get hasUnavailable => _lines.any(isUnavailable);

  Future<void> add({required String shopId, required String shopName, required String itemId, required String name, required int priceVnd, String? note, int by = 1, bool replace = false}) async {
    if (needsReplace(shopId) && !replace) {
      throw StateError('Ask before replacing the cart');
    }
    if (_shopId != shopId) {
      _feeEstimateVnd = null;
      _lines = <DraftLine>[];
      _unavailable.clear();
      _note = null;
    }
    _shopId = shopId;
    _shopName = shopName;
    final String key = _key(itemId, note);
    final int at = _lines.indexWhere((DraftLine l) => _key(l.itemId, l.note) == key);
    if (at >= 0) {
      final DraftLine l = _lines[at];
      _lines[at] = DraftLine(itemId: l.itemId, name: l.name, quantity: (l.quantity + by).clamp(1, 99), priceVnd: priceVnd, note: l.note);
    } else {
      _lines.add(DraftLine(itemId: itemId, name: name, quantity: by.clamp(1, 99), priceVnd: priceVnd, note: note == null || note.trim().isEmpty ? null : note.trim()));
    }
    await _save();
  }

  Future<void> setQuantity(DraftLine line, int quantity) async {
    final int at = _lines.indexWhere((DraftLine l) => _key(l.itemId, l.note) == _key(line.itemId, line.note));
    if (at < 0) {
      return;
    }
    if (quantity <= 0) {
      _lines.removeAt(at);
    } else {
      _lines[at] = DraftLine(itemId: line.itemId, name: line.name, quantity: quantity.clamp(1, 99), priceVnd: line.priceVnd, note: line.note);
    }
    await _save();
  }

  Future<void> decrease(String itemId) async {
    final int at = _lines.lastIndexWhere((DraftLine l) => l.itemId == itemId);
    if (at >= 0) {
      await setQuantity(_lines[at], _lines[at].quantity - 1);
    }
  }

  Future<void> setNote(String? note) async {
    _note = note == null || note.trim().isEmpty ? null : note.trim();
    await _save();
  }

  Future<void> clear() async {
    _arrived = null;
    _lines = <DraftLine>[];
    _shopId = null;
    _shopName = '';
    _note = null;
    _unavailable.clear();
    await _save();
  }

  void adopt(CartView? view) {
    _mutationEpoch++;
    _replacedEpoch++;
    _apply(view);
    _loaded = true;
    _dirty = false;
    _failure = null;
    _notify();
  }

  void sent() {
    _mutationEpoch++;
    _replacedEpoch++;
    _apply(null);
    _dirty = false;
    _notify();
  }

  bool holds(CheckoutDraft draft) => _sameOrder(draft, _shopId, _lines);

  bool _sameOrder(CheckoutDraft draft, String? shopId, List<DraftLine> lines) =>
      draft.shopId == shopId &&
      draft.lines.length == lines.length &&
      draft.lines.every((DraftLine sent) => lines.any((DraftLine l) =>
          l.itemId == sent.itemId &&
          l.note == sent.note &&
          l.quantity == sent.quantity));

  CheckoutDraft? _arrived;

  Future<bool> _serverHolds(CheckoutDraft draft) async {
    final CartView? server = await source.cart();
    return server != null && _sameOrder(draft, server.shopId, <DraftLine>[for (final CartLine l in server.lines) DraftLine(itemId: l.itemId, name: l.name, quantity: l.quantity, priceVnd: l.priceVnd ?? 0, note: l.note)]);
  }

  void settleSent(CheckoutDraft draft) {
    if (holds(draft)) {
      sent();
      _arrived = draft;
      unawaited(_save());
    } else if (!isEmpty) {
      unawaited(_save());
    }
  }

  Future<void> _save() async {
    _mutationEpoch++;
    _generation++;
    _dirty = true;
    _notify();
    if (_syncing) {
      return;
    }
    _syncing = true;
    try {
      while (_dirty && !_disposed) {
        _dirty = false;
        final int epoch = _mutationEpoch;
        final int replaced = _replacedEpoch;
        final String? shop = _shopId;
        try {
          if (_lines.isEmpty || shop == null) {
            final CheckoutDraft? arrived = _arrived;
            if (arrived == null || await _serverHolds(arrived)) await source.clearCart();
            _arrived = null;
          } else {
            _arrived = null;
            final CartView? saved = await source.saveCart(shopId: shop, lines: _lines, note: _note);
            if (_shopId == shop) {
              _feeEstimateVnd = saved?.feeEstimateVnd;
              _availability(saved);
            }
          }
          _failure = null;
        } on M07Failure catch (failure) {
          M07Failure shown = failure;
          if (failure.code == 'ORDER_CART_CHANGED' || failure.code == 'ORDER_SHOP_NOT_OPEN') {
            try {
              final CartView? server = await source.cart();
              if (_disposed || epoch != _mutationEpoch) continue;
              _reconcileRefusal(server, failure);
              break;
            } on M07Failure catch (unread) {
              shown = unread;
            }
          }
          if (_disposed || replaced != _replacedEpoch) continue;
          _failure = shown;
          _availabilityStale = true;
          freshness.failed();
          _dirty = true;
          break;
        }
      }
    } finally {
      _syncing = false;
      _notify();
    }
  }

  void _reconcileRefusal(CartView? server, M07Failure refusal) {
    final Set<String> gone = <String>{
      for (final CartLine l in server?.lines ?? const <CartLine>[])
        if (!l.available) l.itemId,
    };
    final Set<String> flagged = <String>{
      for (final DraftLine l in _lines)
        if (gone.contains(l.itemId)) _key(l.itemId, l.note),
    };
    if (flagged.isNotEmpty) {
      _unavailable.addAll(flagged);
      _availability(server);
      _failure = null;
      _dirty = true;
    } else {
      _apply(server);
      _failure = refusal;
      _dirty = false;
    }
  }

  void _notify() {
    if (!_disposed) {
      notifyListeners();
    }
  }

  @override
  void dispose() {
    _disposed = true;
    freshness.dispose();
    super.dispose();
  }
}

class PendingCheckout {
  const PendingCheckout({required this.draft, required this.preview, required this.clientRef, required this.key, required this.sessionEpoch});

  final CheckoutDraft draft;
  final CheckoutPreview preview;
  final String clientRef;
  final String key;
  final int? sessionEpoch;
}

class OrderRuntime {
  OrderRuntime({required this.customer, required this.shop, required this.cart, this.mapBuilder, this.pinPicker, this.canOrder = _always, this.addresses, this.session, this.location, this.feedback, this.picker}) {
    cart.keepsLinesOverEmpty = () => pendingOf(session?.sessionEpoch).any((PendingCheckout p) => p.draft.shopId == cart.shopId && !cart.holds(p.draft));
  }

  final AddressBookController? addresses;
  final SessionController? session;

  final LocationProvider? location;

  final M11Source? feedback;
  final ImagePickerPort? picker;

  static bool _always() => true;

  final bool Function() canOrder;

  final CustomerOrderSource customer;
  final ShopOrderSource shop;
  final CartController cart;

  final M07MapBuilder? mapBuilder;
  final M07PinPickerBuilder? pinPicker;

  static OrderRuntime? current;

  final List<PendingCheckout> pendingCheckouts = <PendingCheckout>[];

  final Set<int?> unseenArrivals = <int?>{};

  List<PendingCheckout> pendingOf(int? sessionEpoch) => pendingCheckouts
      .where((PendingCheckout p) => p.sessionEpoch == sessionEpoch)
      .toList();

  bool isPending(String clientRef) =>
      pendingCheckouts.any((PendingCheckout p) => p.clientRef == clientRef);

  void keepPending(PendingCheckout pending) {
    forgetPending(pending.clientRef);
    pendingCheckouts.add(pending);
  }

  void forgetPending(String clientRef) => pendingCheckouts
      .removeWhere((PendingCheckout p) => p.clientRef == clientRef);

  Future<bool> settleArrived(int? sessionEpoch) async {
    for (final PendingCheckout pending in pendingOf(sessionEpoch)) {
      try {
        if (await customer.lookup(pending.clientRef) == null) continue;
      } on M07Failure catch (_) {
        continue;
      }
      if (!isPending(pending.clientRef)) continue;
      forgetPending(pending.clientRef);
      cart.settleSent(pending.draft);
      unseenArrivals.add(sessionEpoch);
    }
    return unseenArrivals.contains(sessionEpoch);
  }
}
