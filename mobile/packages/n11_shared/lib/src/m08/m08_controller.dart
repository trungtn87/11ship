import 'dart:async';

import 'package:flutter/foundation.dart';

import '../account/session_controller.dart';
import 'm08_models.dart';
import 'm08_source.dart';

enum InboxLoad { idle, loading, ready, failed }

typedef Delay = Future<void> Function(Duration duration);

const Duration kLiveWait = Duration(seconds: 20);

class NotificationController extends ChangeNotifier {
  NotificationController({
    required this.session,
    required this.source,
    Delay? delay,
    this.onLiveItems,
  }) : _delay = delay ?? Future<void>.delayed {
    session.addListener(_onSession);
    _userId = session.identity?.userId;
  }

  final SessionController session;
  final NotificationSource source;
  final Delay _delay;

  void Function(List<NotificationItem> items)? onLiveItems;
  void Function(int unread)? onUnreadChanged;

  List<NotificationItem> _items = const <NotificationItem>[];
  InboxLoad _state = InboxLoad.idle;
  bool _unreadOnly = false;
  bool _loadingMore = false;
  int _unread = 0;
  int _badged = 0;
  int _latestSeq = 0;
  int? _nextBefore;
  bool _offline = false;
  NotificationFailureKind? _failure;
  int _loadSeq = 0;
  bool _live = false;
  bool _loopActive = false;
  Duration _backoff = const Duration(seconds: 2);
  int _epoch = 0;
  String? _userId;
  String? _pendingOpen;
  String? _pendingOpenUser;
  bool _disposed = false;

  List<NotificationItem> get items => _items;
  InboxLoad get state => _state;
  bool get unreadOnly => _unreadOnly;
  bool get loadingMore => _loadingMore;
  int get unreadCount => _unread;
  bool get hasMore => _nextBefore != null;

  bool get offline => _offline;

  NotificationFailureKind? get failure => _failure;

  String? takePendingOpen() {
    final String? id = _pendingOpen;
    _pendingOpen = null;
    return id;
  }

  void requestOpen(String notificationId, {String? expectedUserId}) {
    _pendingOpen = notificationId;
    _pendingOpenUser = expectedUserId ?? session.identity?.userId ?? _userId;
    _tell();
  }

  bool get hasPendingOpen => _pendingOpen != null;

  void _tell() {
    if (!_disposed) {
      if (_unread != _badged) {
        _badged = _unread;
        onUnreadChanged?.call(_unread);
      }
      notifyListeners();
    }
  }

  void _onSession() {
    final String? user = session.status == SessionStatus.signedIn
        ? session.identity?.userId
        : null;
    if (user != _userId) {
      _userId = user;
      final String? pending = _pendingOpen;
      final String? pendingUser = _pendingOpenUser;
      _reset();
      if (pending != null && (user == null || pendingUser == null || pendingUser == user)) {
        _pendingOpen = pending;
        _pendingOpenUser = pendingUser;
        _tell();
      }
    }
  }

  void _reset() {
    _epoch += 1;
    _items = const <NotificationItem>[];
    _state = InboxLoad.idle;
    _unread = 0;
    _latestSeq = 0;
    _nextBefore = null;
    _offline = false;
    _failure = null;
    _loadSeq += 1;
    _pendingOpen = null;
    _pendingOpenUser = null;
    _live = false;
    _tell();
  }

  bool get _signedIn => session.status == SessionStatus.signedIn;

  Future<void> load() async {
    if (!_signedIn) {
      return;
    }
    final int epoch = _epoch;
    final int seq = ++_loadSeq;
    _state = InboxLoad.loading;
    _tell();
    try {
      final NotificationPage page = await source.list(unreadOnly: _unreadOnly);
      if (epoch != _epoch || seq != _loadSeq) {
        return;
      }
      _items = _merge(const <NotificationItem>[], page.items);
      _unread = page.unreadCount;
      _latestSeq = page.latestSeq;
      _nextBefore = page.nextBefore;
      _offline = false;
      _failure = null;
      _state = InboxLoad.ready;
    } on NotificationFailure catch (failure) {
      if (epoch != _epoch || seq != _loadSeq) {
        return;
      }
      _offline = failure.kind == NotificationFailureKind.offline;
      _failure = _offline ? null : failure.kind;
      _state = _items.isEmpty ? InboxLoad.failed : InboxLoad.ready;
    }
    _tell();
  }

  Future<void> loadMore() async {
    final int? before = _nextBefore;
    if (before == null || _loadingMore || !_signedIn) {
      return;
    }
    final int epoch = _epoch;
    _loadingMore = true;
    _tell();
    try {
      final NotificationPage page = await source.list(
        unreadOnly: _unreadOnly,
        before: before,
      );
      if (epoch == _epoch) {
        _items = _merge(_items, page.items);
        _nextBefore = page.nextBefore;
        _offline = false;
      }
    } on NotificationFailure catch (failure) {
      if (epoch == _epoch) {
        _offline = failure.kind == NotificationFailureKind.offline;
      }
    }
    _loadingMore = false;
    _tell();
  }

  Future<void> setUnreadOnly(bool value) async {
    if (_unreadOnly == value) {
      return;
    }
    _unreadOnly = value;
    await load();
  }

  Future<void> refreshCount() async {
    if (!_signedIn) {
      return;
    }
    final int epoch = _epoch;
    try {
      final int count = await source.unreadCount();
      if (epoch == _epoch) {
        _unread = count;
        _offline = false;
        _tell();
      }
    } on NotificationFailure catch (failure) {
      if (epoch == _epoch && failure.kind == NotificationFailureKind.offline) {
        _offline = true;
        _tell();
      }
    }
  }

  List<NotificationItem> _merge(
    List<NotificationItem> current,
    List<NotificationItem> incoming,
  ) {
    final Map<String, NotificationItem> byId = <String, NotificationItem>{
      for (final NotificationItem item in current) item.id: item,
    };
    for (final NotificationItem item in incoming) {
      final NotificationItem? old = byId[item.id];
      if (old == null || item.seq >= old.seq) {
        byId[item.id] = item;
      }
    }
    final List<NotificationItem> merged =
        byId.values
            .where((NotificationItem item) => !_unreadOnly || !item.read)
            .toList()
          ..sort(
            (NotificationItem a, NotificationItem b) => b.seq.compareTo(a.seq),
          );
    return List<NotificationItem>.unmodifiable(merged);
  }

  Future<OpenOutcome> open(NotificationItem item) async {
    final OpenOutcome outcome = await source.open(item.id);
    _markLocally(<String>{item.id});
    return outcome;
  }

  Future<OpenOutcome> openById(String id) async {
    final OpenOutcome outcome = await source.open(id);
    _markLocally(<String>{id});
    unawaited(refreshCount());
    return outcome;
  }

  void _markLocally(Set<String> ids) {
    var changed = 0;
    _items = List<NotificationItem>.unmodifiable(<NotificationItem>[
      for (final NotificationItem item in _items)
        if (ids.contains(item.id) && !item.read)
          () {
            changed += 1;
            return item.copyWith(read: true);
          }()
        else
          item,
    ]);
    if (changed > 0) {
      _unread = (_unread - changed).clamp(0, 1 << 30);
    }
    _tell();
  }

  Future<void> markAllRead() async {
    final int count = await source.markAllRead();
    _items = List<NotificationItem>.unmodifiable(<NotificationItem>[
      for (final NotificationItem item in _items) item.copyWith(read: true),
    ]);
    _unread = count;
    if (_unreadOnly) {
      _items = const <NotificationItem>[];
    }
    _tell();
  }

  void startLive() {
    if (_live || !_signedIn) {
      return;
    }
    _live = true;
    if (!_loopActive) {
      _loopActive = true;
      unawaited(_liveLoop());
    }
  }

  void stopLive() {
    _live = false;
  }

  Future<void> _liveLoop() async {
    try {
      while (_live && !_disposed && _signedIn) {
        await _liveRound();
      }
    } finally {
      _loopActive = false;
    }
  }

  Future<void> _liveRound() async {
    final int epoch = _epoch;
    try {
      final NotificationPage page = await source.changes(
        after: _latestSeq,
        wait: kLiveWait,
      );
      if (!_live || epoch != _epoch) {
        return;
      }
      final bool wasOffline = _offline;
      _offline = false;
      _failure = null;
      _backoff = const Duration(seconds: 2);
      if (page.items.isNotEmpty) {
        final Set<String> known = <String>{
          for (final NotificationItem item in _items)
            if (!item.read) item.id,
        };
        _items = _merge(_items, page.items);
        _latestSeq = page.latestSeq;
        onLiveItems?.call(<NotificationItem>[
          for (final NotificationItem item in page.items)
            if (!item.read && !known.contains(item.id)) item,
        ]);
      }
      _unread = page.unreadCount;
      if (wasOffline || page.items.isNotEmpty) {
        _tell();
      }
    } on NotificationFailure catch (failure) {
      if (failure.kind == NotificationFailureKind.sessionEnded) {
        _live = false;
        return;
      }
      if (epoch != _epoch) {
        return;
      }
      final bool lost = failure.kind == NotificationFailureKind.offline;
      if (lost != _offline || (!lost && _failure != failure.kind)) {
        _offline = lost;
        _failure = lost ? null : failure.kind;
        _tell();
      }
      await _delay(_backoff);
      _backoff = _backoff * 2 > const Duration(seconds: 30)
          ? const Duration(seconds: 30)
          : _backoff * 2;
    }
  }

  Future<void> resync() async {
    if (!_signedIn) {
      return;
    }
    await load();
    startLive();
  }

  @override
  void dispose() {
    _disposed = true;
    _live = false;
    session.removeListener(_onSession);
    super.dispose();
  }
}
