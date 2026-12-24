import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';

import 'guide_steps.dart';
import 'guide_store.dart';

class GuideTarget {
  const GuideTarget(this.index, this.rect, {this.number, this.total = 0});

  final int index;
  final Rect rect;
  final int? number;
  final int total;
}

enum GuideViewer { guest, member }

class GuideController extends ChangeNotifier {
  GuideController(
      {required this.steps,
      required this.store,
      required this.storageKey,
      this.dynamicNumbering = false,
      this.onRestart})
      : _groups = _splitGroups(steps) {
    _pos = List<int>.filled(_groups.length, 0);
    _seen = List<int>.filled(_groups.length, 0);
    _held = List<bool>.filled(_groups.length, false);
  }

  final List<GuideStep> steps;
  final GuideProgressStore store;
  final String storageKey;
  final bool dynamicNumbering;
  VoidCallback? onRestart;

  final List<List<int>> _groups;
  late final List<int> _pos;
  late final List<int> _seen;
  late final List<bool> _held;
  final List<GuideAnchorState> _anchors = <GuideAnchorState>[];
  final Set<GuideAnchorState> _scrolled = <GuideAnchorState>{};
  final List<GuideAnchorState> _toScroll = <GuideAnchorState>[];
  GuideViewer _viewer = GuideViewer.guest;
  bool _override = false;
  bool _loaded = false;
  bool _pending = false;
  bool _disposed = false;

  static List<List<int>> _splitGroups(List<GuideStep> steps) {
    int count = 1;
    for (final GuideStep step in steps) {
      if (step.group + 1 > count) {
        count = step.group + 1;
      }
    }
    final List<List<int>> groups =
        List<List<int>>.generate(count, (int _) => <int>[]);
    for (int i = 0; i < steps.length; i++) {
      groups[steps[i].group].add(i);
    }
    return groups;
  }

  String _keyOf(int group) => group == 0 ? storageKey : '$storageKey.g$group';

  bool get active =>
      _loaded &&
      List<int>.generate(_groups.length, (int g) => g)
          .any((int g) => _pos[g] < _groups[g].length);

  void setViewer(GuideViewer viewer) {
    if (_viewer == viewer) {
      return;
    }
    _viewer = viewer;
    touch();
  }

  void hold(int group, bool held) {
    if (group >= _held.length || _held[group] == held) {
      return;
    }
    _held[group] = held;
    touch();
  }

  Future<void> load() async {
    final List<int> values = <int>[
      for (final List<int> g in _groups) g.length,
    ];
    for (int g = 0; g < _groups.length; g++) {
      try {
        values[g] = await store.read(_keyOf(g)) ?? 0;
      } on Object {
        values[g] = _groups[g].length;
      }
    }
    if (_disposed) {
      return;
    }
    for (int g = 0; g < _groups.length; g++) {
      _pos[g] = values[g].clamp(0, _groups[g].length);
    }
    _loaded = true;
    notifyListeners();
  }

  void _save(Iterable<int> groups) {
    final Map<String, int> values = <String, int>{
      for (final int g in groups) _keyOf(g): _pos[g],
    };
    Future<void>(() async {
      for (final MapEntry<String, int> entry in values.entries) {
        try {
          await store.write(entry.key, entry.value);
        } on Object {
          continue;
        }
      }
    });
  }

  void complete(int index) {
    if (!active || index < 0 || index >= steps.length) {
      return;
    }
    final int g = steps[index].group;
    final int local = _groups[g].indexOf(index);
    if (local < _pos[g]) {
      return;
    }
    if (steps[index].counted) {
      _seen[g]++;
    }
    _pos[g] = local + 1;
    _save(<int>[g]);
    notifyListeners();
  }

  void skip() {
    if (!active) {
      return;
    }
    for (int g = 0; g < _groups.length; g++) {
      _pos[g] = _groups[g].length;
    }
    _save(List<int>.generate(_groups.length, (int g) => g));
    notifyListeners();
  }

  void restart() {
    for (int g = 0; g < _groups.length; g++) {
      _pos[g] = 0;
      _seen[g] = 0;
    }
    _loaded = true;
    _override = true;
    _scrolled.clear();
    _save(List<int>.generate(_groups.length, (int g) => g));
    notifyListeners();
    onRestart?.call();
  }

  void register(GuideAnchorState anchor) {
    if (!_anchors.contains(anchor)) {
      _anchors.add(anchor);
    }
    touch();
  }

  void unregister(GuideAnchorState anchor) {
    _anchors.remove(anchor);
    _scrolled.remove(anchor);
    touch();
  }

  void touch() {
    if (!active || _pending || _disposed) {
      return;
    }
    _pending = true;
    SchedulerBinding.instance.addPostFrameCallback((_) {
      _pending = false;
      if (!_disposed) {
        notifyListeners();
      }
    });
  }

  bool _applies(GuideStep step) => switch (step.audience) {
        GuideAudience.anyone => true,
        GuideAudience.guest => _viewer == GuideViewer.guest,
        GuideAudience.member => _viewer == GuideViewer.member,
      };

  bool _present(GuideStep step) => _anchors
      .any((GuideAnchorState a) => a.id == step.anchor && a.usable);

  GuideTarget? resolve(Size screen) {
    if (!active) {
      return null;
    }
    final Rect bounds = Offset.zero & screen;
    for (int g = _groups.length - 1; g >= 0; g--) {
      if (_held[g] && !_override) {
        continue;
      }
      final GuideTarget? found = _resolveGroup(g, bounds);
      if (found != null) {
        return found;
      }
    }
    return null;
  }

  GuideTarget? _resolveGroup(int g, Rect bounds) {
    final List<int> order = _groups[g];
    for (int local = _pos[g]; local < order.length; local++) {
      final int i = order[local];
      if (!_applies(steps[i])) {
        continue;
      }
      final List<GuideAnchorState> found = _anchors
          .where((GuideAnchorState a) => a.id == steps[i].anchor && a.usable)
          .toList();
      final List<(GuideAnchorState, Rect)> placed = <(GuideAnchorState, Rect)>[
        for (final GuideAnchorState a in found)
          if (a.globalRect() case final Rect r) (a, r),
      ]..sort(((GuideAnchorState, Rect) x, (GuideAnchorState, Rect) y) {
          final int byTop = x.$2.top.compareTo(y.$2.top);
          return byTop != 0 ? byTop : x.$2.left.compareTo(y.$2.left);
        });
      for (final (GuideAnchorState, Rect) item in placed) {
        if (item.$1.fullyVisible(item.$2, bounds)) {
          return _target(g, local, item.$2);
        }
      }
      for (final (GuideAnchorState, Rect) item in placed) {
        if (_scrolled.add(item.$1)) {
          _toScroll.add(item.$1);
          break;
        }
      }
    }
    return null;
  }

  GuideTarget _target(int g, int local, Rect rect) {
    final List<int> order = _groups[g];
    final int i = order[local];
    if (!steps[i].counted) {
      return GuideTarget(i, rect);
    }
    if (dynamicNumbering) {
      int ahead = 0;
      for (int k = local; k < order.length; k++) {
        final GuideStep step = steps[order[k]];
        if (step.counted && _applies(step) && (k == local || _present(step))) {
          ahead++;
        }
      }
      return GuideTarget(i, rect,
          number: _seen[g] + 1, total: _seen[g] + ahead);
    }
    int before = 0;
    int total = 0;
    for (int k = 0; k < order.length; k++) {
      if (steps[order[k]].counted) {
        total++;
        if (k < local) {
          before++;
        }
      }
    }
    return GuideTarget(i, rect, number: before + 1, total: total);
  }

  void flushScroll() {
    final List<GuideAnchorState> queued = List<GuideAnchorState>.of(_toScroll);
    _toScroll.clear();
    for (final GuideAnchorState anchor in queued) {
      if (anchor.mounted) {
        anchor.bringIntoView();
      }
    }
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}

class GuideScope extends InheritedWidget {
  const GuideScope({super.key, required this.controller, required super.child});

  final GuideController controller;

  static GuideController? maybeOf(BuildContext context) =>
      context.getInheritedWidgetOfExactType<GuideScope>()?.controller;

  @override
  bool updateShouldNotify(GuideScope oldWidget) =>
      controller != oldWidget.controller;
}

class GuideAnchor extends StatefulWidget {
  const GuideAnchor(
      {super.key, required this.id, required this.child, this.enabled = true});

  final String id;
  final bool enabled;
  final Widget child;

  @override
  State<GuideAnchor> createState() => GuideAnchorState();
}

class GuideAnchorState extends State<GuideAnchor> {
  GuideController? _controller;
  bool _routeCurrent = true;
  bool _ticking = true;

  String get id => widget.id;

  bool get usable =>
      mounted &&
      widget.enabled &&
      _routeCurrent &&
      _ticking &&
      (context.findRenderObject()?.attached ?? false);

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final GuideController? next = GuideScope.maybeOf(context);
    if (next != _controller) {
      _controller?.unregister(this);
      _controller = next;
      next?.register(this);
    }
    _routeCurrent = ModalRoute.of(context)?.isCurrent ?? true;
    _ticking = TickerMode.valuesOf(context).enabled;
    _controller?.touch();
  }

  @override
  void didUpdateWidget(GuideAnchor oldWidget) {
    super.didUpdateWidget(oldWidget);
    _controller?.touch();
  }

  @override
  void dispose() {
    _controller?.unregister(this);
    super.dispose();
  }

  Rect? globalRect() {
    final RenderObject? object = context.findRenderObject();
    if (object is! RenderBox || !object.attached || !object.hasSize) {
      return null;
    }
    if (object.size.isEmpty) {
      return null;
    }
    return object.localToGlobal(Offset.zero) & object.size;
  }

  bool fullyVisible(Rect rect, Rect screen) {
    if (rect.left < screen.left - 0.5 ||
        rect.right > screen.right + 0.5 ||
        rect.top < screen.top - 0.5 ||
        rect.bottom > screen.bottom + 0.5) {
      return false;
    }
    final ScrollableState? scrollable = Scrollable.maybeOf(context);
    final RenderObject? view = scrollable?.context.findRenderObject();
    if (view is RenderBox && view.attached && view.hasSize) {
      final Rect clip = view.localToGlobal(Offset.zero) & view.size;
      return rect.top >= clip.top - 0.5 && rect.bottom <= clip.bottom + 0.5;
    }
    return true;
  }

  bool bringIntoView() {
    if (Scrollable.maybeOf(context) == null) {
      return false;
    }
    Scrollable.ensureVisible(context,
        alignment: 0.3, duration: const Duration(milliseconds: 250));
    return true;
  }

  @override
  Widget build(BuildContext context) {
    _controller?.touch();
    return widget.child;
  }
}
