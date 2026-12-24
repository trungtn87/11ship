import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';

import 'guide_steps.dart';
import 'guide_store.dart';

class GuideTarget {
  const GuideTarget(this.index, this.rect);

  final int index;
  final Rect rect;
}

class GuideController extends ChangeNotifier {
  GuideController(
      {required this.steps,
      required this.store,
      required this.storageKey,
      this.onRestart});

  final List<GuideStep> steps;
  final GuideProgressStore store;
  final String storageKey;
  VoidCallback? onRestart;

  final List<GuideAnchorState> _anchors = <GuideAnchorState>[];
  final Set<GuideAnchorState> _scrolled = <GuideAnchorState>{};
  final List<GuideAnchorState> _toScroll = <GuideAnchorState>[];
  int _progress = 0;
  bool _loaded = false;
  bool _pending = false;
  bool _disposed = false;

  int get progress => _progress;

  bool get active => _loaded && _progress < steps.length;

  Future<void> load() async {
    int value = steps.length;
    try {
      value = await store.read(storageKey) ?? 0;
    } on Object {
      value = steps.length;
    }
    if (_disposed) {
      return;
    }
    _progress = value.clamp(0, steps.length);
    _loaded = true;
    notifyListeners();
  }

  void _save() {
    final int value = _progress;
    Future<void>(() async {
      try {
        await store.write(storageKey, value);
      } on Object {
        return;
      }
    });
  }

  void complete(int index) {
    if (!active || index < _progress) {
      return;
    }
    _progress = index + 1;
    _save();
    notifyListeners();
  }

  void skip() {
    if (!active) {
      return;
    }
    _progress = steps.length;
    _save();
    notifyListeners();
  }

  void restart() {
    _progress = 0;
    _loaded = true;
    _scrolled.clear();
    _save();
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

  GuideTarget? resolve(Size screen) {
    if (!active) {
      return null;
    }
    final Rect bounds = Offset.zero & screen;
    for (int i = _progress; i < steps.length; i++) {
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
          return GuideTarget(i, item.$2);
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
