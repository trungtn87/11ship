import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:n11_shared/n11_shared.dart';

class RankingGate extends ChangeNotifier with WidgetsBindingObserver {
  RankingGate(this.discovery);

  final DiscoveryController discovery;

  bool _enabled = false;
  bool _disposed = false;
  int? _offRound;

  bool get enabled => _enabled;

  void start() {
    WidgetsBinding.instance.addObserver(this);
    unawaited(refresh());
  }

  Future<void> refresh() async {
    final int round = discovery.rankingRounds.open();
    bool next = false;
    try {
      final String? area = discovery.areaId ??
          (await discovery.api.areas()).firstOrNull?.id;
      if (area != null) {
        next = (await discovery.api.rankings(areaId: area, limit: 1)).enabled;
      }
    } on Object {
      next = false;
    }
    report(round, next);
  }

  void report(int round, bool enabled) {
    if (round != discovery.rankingRounds.current) return;
    if (!enabled) {
      _offRound = round;
    } else if (_offRound == round) {
      return;
    }
    _apply(enabled);
  }

  void _apply(bool next) {
    if (_disposed || next == _enabled) return;
    _enabled = next;
    notifyListeners();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) unawaited(refresh());
  }

  @override
  void dispose() {
    _disposed = true;
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }
}
