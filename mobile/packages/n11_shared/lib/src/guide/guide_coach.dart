import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../account/session_controller.dart';
import '../help/help_articles.dart';
import '../m13/m13_views.dart';
import '../tokens.dart';
import 'guide_controller.dart';
import 'guide_robot.dart';
import 'guide_steps.dart';
import 'guide_store.dart';

bool guideEligible(SessionController session, HelpApp app) {
  return switch (session.status) {
    SessionStatus.guest => true,
    SessionStatus.signedIn => app == HelpApp.food
        ? session.identity?.activeRole == 'CUSTOMER' ||
            session.identity?.activeRole == 'SHOP_OWNER'
        : _isShipperIdentity(session),
    _ => false,
  };
}

bool _isShipperIdentity(SessionController session) {
  final String onboarding = session.identity?.driverOnboarding ?? 'NOT_STARTED';
  return onboarding == 'ACTIVE' || onboarding == 'CLOSING';
}

class GuidePopupObserver extends NavigatorObserver with ChangeNotifier {
  final List<Route<dynamic>> _stack = <Route<dynamic>>[];

  bool get open => _stack.isNotEmpty && _stack.last is PopupRoute;

  bool _disposed = false;

  void _changed() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!_disposed) {
        notifyListeners();
      }
    });
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }

  @override
  void didPush(Route<dynamic> route, Route<dynamic>? previousRoute) {
    _stack.add(route);
    _changed();
  }

  @override
  void didPop(Route<dynamic> route, Route<dynamic>? previousRoute) {
    _stack.remove(route);
    _changed();
  }

  @override
  void didRemove(Route<dynamic> route, Route<dynamic>? previousRoute) {
    _stack.remove(route);
    _changed();
  }

  @override
  void didReplace({Route<dynamic>? newRoute, Route<dynamic>? oldRoute}) {
    final int at = oldRoute == null ? -1 : _stack.indexOf(oldRoute);
    if (at >= 0 && newRoute != null) {
      _stack[at] = newRoute;
    } else if (newRoute != null) {
      _stack.add(newRoute);
    }
    _changed();
  }
}

class FirstRunGuideHost extends StatefulWidget {
  const FirstRunGuideHost(
      {super.key,
      required this.session,
      required this.app,
      required this.child,
      this.store = const PreferencesGuideProgressStore(),
      this.popups});

  final SessionController session;
  final HelpApp app;
  final GuideProgressStore store;
  final GuidePopupObserver? popups;
  final Widget child;

  @override
  State<FirstRunGuideHost> createState() => _FirstRunGuideHostState();
}

class _FirstRunGuideHostState extends State<FirstRunGuideHost> {
  GuideController? _controller;
  GuideController? _owner;

  @override
  void initState() {
    super.initState();
    widget.session.addListener(_onSession);
    widget.popups?.addListener(_onSession);
    _controller = GuideController(
        steps:
            widget.app == HelpApp.food ? customerGuideSteps : shipperGuideSteps,
        store: widget.store,
        storageKey: guideProgressKey(widget.app),
        dynamicNumbering: widget.app != HelpApp.food)
      ..load();
    if (widget.app == HelpApp.food) {
      _owner = GuideController(
          steps: ownerGuideSteps,
          store: widget.store,
          storageKey: '${guideProgressKey(widget.app)}.owner',
          homeTab: 'account')
        ..load();
    }
  }

  @override
  void didUpdateWidget(FirstRunGuideHost oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.session != widget.session) {
      oldWidget.session.removeListener(_onSession);
      widget.session.addListener(_onSession);
    }
    if (oldWidget.popups != widget.popups) {
      oldWidget.popups?.removeListener(_onSession);
      widget.popups?.addListener(_onSession);
    }
  }

  @override
  void dispose() {
    widget.session.removeListener(_onSession);
    widget.popups?.removeListener(_onSession);
    _controller?.dispose();
    _owner?.dispose();
    super.dispose();
  }

  void _onSession() {
    if (mounted) {
      setState(() {});
    }
  }

  @override
  Widget build(BuildContext context) {
    final GuideController? base = _controller;
    if (base == null) {
      return widget.child;
    }
    final GuideViewer viewer = widget.session.status == SessionStatus.signedIn
        ? GuideViewer.member
        : GuideViewer.guest;
    base.setViewer(viewer);
    _owner?.setViewer(viewer);
    final GuideController controller = _owner != null &&
            viewer == GuideViewer.member &&
            widget.session.identity?.activeRole == 'SHOP_OWNER'
        ? _owner!
        : base;
    final bool shown = guideEligible(widget.session, widget.app) &&
        !(AppUpdateScope.maybeOf(context)?.showNotice ?? false) &&
        !(widget.popups?.open ?? false) &&
        MediaQuery.viewInsetsOf(context).bottom == 0;
    return GuideScope(
      controller: controller,
      child: NotificationListener<ScrollNotification>(
        onNotification: (ScrollNotification _) {
          controller.touch();
          return false;
        },
        child: Stack(
          fit: StackFit.expand,
          children: <Widget>[
            widget.child,
            if (shown)
              Positioned.fill(
                  child: GuideCoachLayer(
                      key: ValueKey<GuideController>(controller),
                      controller: controller)),
          ],
        ),
      ),
    );
  }
}

class GuideCoachLayer extends StatefulWidget {
  const GuideCoachLayer({super.key, required this.controller});

  final GuideController controller;

  @override
  State<GuideCoachLayer> createState() => _GuideCoachLayerState();
}

class _GuideCoachLayerState extends State<GuideCoachLayer> {
  static const Duration _tick = Duration(milliseconds: 200);
  static const int _maxTicks = 10;

  Timer? _poll;
  int _left = 0;
  int _seen = -1;

  void _settle(bool waiting) {
    final GuideController controller = widget.controller;
    if (!waiting || !controller.active) {
      _poll?.cancel();
      _poll = null;
      _left = 0;
      _seen = controller.events;
      return;
    }
    if (controller.events != _seen) {
      _seen = controller.events;
      _left = _maxTicks;
    }
    if (_poll == null && _left > 0) {
      _poll = Timer.periodic(_tick, (Timer timer) {
        if (!mounted || _left <= 0) {
          timer.cancel();
          if (identical(_poll, timer)) {
            _poll = null;
          }
          return;
        }
        _left--;
        if (_left == 0) {
          timer.cancel();
          _poll = null;
        }
        widget.controller.recheck();
      });
    }
  }

  @override
  void dispose() {
    _poll?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final GuideController controller = widget.controller;
    return ListenableBuilder(
      listenable: controller,
      builder: (BuildContext context, Widget? _) {
        final Size screen = MediaQuery.sizeOf(context);
        final GuideTarget? target = controller.resolve(screen);
        _settle(target == null);
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (!mounted) {
            return;
          }
          controller.flushScroll();
          final GuideTarget? again = controller.resolve(screen);
          if (again?.rect != target?.rect || again?.index != target?.index) {
            setState(() {});
          }
        });
        if (target == null) {
          return const SizedBox.shrink();
        }
        return _Coach(
            key: const Key('guide-coach'),
            target: target,
            step: controller.steps[target.index],
            number: target.number,
            total: target.total,
            onSkip: controller.skip,
            onNext: () => controller.complete(target.index),
            onTapThrough: () => controller.complete(target.index));
      },
    );
  }
}

class _Coach extends StatefulWidget {
  const _Coach(
      {super.key,
      required this.target,
      required this.step,
      required this.number,
      required this.total,
      required this.onSkip,
      required this.onNext,
      required this.onTapThrough});

  final GuideTarget target;
  final GuideStep step;
  final int? number;
  final int total;
  final VoidCallback onSkip;
  final VoidCallback onNext;
  final VoidCallback onTapThrough;

  @override
  State<_Coach> createState() => _CoachState();
}

class _CoachState extends State<_Coach> with SingleTickerProviderStateMixin {
  late final AnimationController _loop = AnimationController(
      vsync: this, duration: const Duration(milliseconds: 1600));

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final bool still = MediaQuery.disableAnimationsOf(context);
    if (still) {
      _loop.stop();
    } else if (!_loop.isAnimating) {
      _loop.repeat();
    }
  }

  @override
  void dispose() {
    _loop.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final Size size = MediaQuery.sizeOf(context);
    final EdgeInsets pad = MediaQuery.paddingOf(context);
    final bool still = MediaQuery.disableAnimationsOf(context);
    final Rect hole =
        widget.target.rect.inflate(6).intersect(Offset.zero & size);
    final double roomAbove = hole.top - pad.top - 16;
    final double roomBelow = size.height - hole.bottom - pad.bottom - 50;
    final bool tapThrough = widget.step.kind == GuideStepKind.tap;
    final double availBelow =
        size.height - pad.bottom - (hole.bottom + (tapThrough ? 42 : 8)) - 8;
    final bool below = widget.step.roomBelow > 0 && availBelow >= 124;
    final bool above = !below && roomAbove >= roomBelow;
    final double room = (below
            ? availBelow
            : above
                ? roomAbove
                : roomBelow)
        .clamp(130.0, 600.0);
    final bool showNext = !tapThrough || widget.step.canAdvance;
    final double rowWidth = size.width < 372 ? size.width - 24 : 348;
    final double left = ((size.width - rowWidth) / 2).clamp(8.0, 400.0);
    final Widget card = ConstrainedBox(
      constraints: BoxConstraints(maxWidth: rowWidth, maxHeight: room),
      child: _CoachCard(
          robot: AnimatedBuilder(
              animation: _loop,
              builder: (BuildContext context, Widget? child) =>
                  Transform.translate(
                      offset: Offset(0,
                          still ? 0 : math.sin(_loop.value * 2 * math.pi) * 4),
                      child: child),
              child: const GuideRobot(size: 92)),
          text: widget.step.text,
          number: widget.number,
          total: widget.total,
          closing: widget.step.closing,
          onSkip: widget.onSkip,
          onNext: showNext ? widget.onNext : null),
    );
    final Offset tip = above
        ? Offset((hole.right - 24).clamp(hole.left + 8, hole.right - 8),
            hole.center.dy - 6)
        : Offset(
            (hole.left + hole.width * 0.7).clamp(hole.left + 8, hole.right - 8),
            hole.bottom + 6);
    return Material(
      key: const Key('guide-overlay'),
      type: MaterialType.transparency,
      child: Stack(
        children: <Widget>[
          Positioned.fill(
              child: IgnorePointer(
                  child: CustomPaint(painter: _DimPainter(hole)))),
          _block(Rect.fromLTRB(0, 0, size.width, hole.top)),
          _block(Rect.fromLTRB(0, hole.bottom, size.width, size.height)),
          _block(Rect.fromLTRB(0, hole.top, hole.left, hole.bottom)),
          _block(Rect.fromLTRB(hole.right, hole.top, size.width, hole.bottom)),
          Positioned.fromRect(
            rect: hole,
            child: tapThrough
                ? _TapThrough(
                    key: const Key('guide-hole'), onTap: widget.onTapThrough)
                : Listener(
                    behavior: HitTestBehavior.opaque,
                    child: const SizedBox.expand()),
          ),
          if (tapThrough)
            Positioned(
              left: tip.dx - 30,
              top: tip.dy - 30,
              child: IgnorePointer(
                child: AnimatedBuilder(
                  animation: _loop,
                  builder: (BuildContext context, Widget? _) {
                    final double t = still ? 0.5 : _loop.value;
                    return SizedBox(
                      width: 60,
                      height: 60,
                      child: Stack(
                        alignment: Alignment.center,
                        children: <Widget>[
                          Container(
                            width: 20 + 40 * t,
                            height: 20 + 40 * t,
                            decoration: BoxDecoration(
                                shape: BoxShape.circle,
                                border: Border.all(
                                    color: Colors.white
                                        .withValues(alpha: 0.9 * (1 - t)),
                                    width: 2.5)),
                          ),
                          const Positioned(
                              left: 14,
                              top: 14,
                              child: _Hand(key: Key('guide-hand'))),
                        ],
                      ),
                    );
                  },
                ),
              ),
            ),
          Positioned(
            left: left,
            top: above ? null : hole.bottom + (tapThrough ? 42 : 8),
            bottom: above ? size.height - hole.top + 8 : null,
            child: card,
          ),
        ],
      ),
    );
  }

  Widget _block(Rect rect) => Positioned.fromRect(
      rect: rect,
      child: Listener(
          behavior: HitTestBehavior.opaque, child: const SizedBox.expand()));
}

class _Hand extends StatelessWidget {
  const _Hand({super.key});

  @override
  Widget build(BuildContext context) {
    const double size = 38;
    const double w = 2.2;
    const List<Offset> around = <Offset>[
      Offset(-w, 0),
      Offset(w, 0),
      Offset(0, -w),
      Offset(0, w),
      Offset(-w, -w),
      Offset(w, -w),
      Offset(-w, w),
      Offset(w, w),
    ];
    return SizedBox(
      width: size,
      height: size,
      child: Stack(
        clipBehavior: Clip.none,
        children: <Widget>[
          for (final Offset o in around)
            Positioned(
                left: o.dx,
                top: o.dy,
                child: const Icon(Icons.touch_app_rounded,
                    size: size, color: Color(0xFF191919))),
          const Icon(Icons.touch_app_rounded, size: size, color: Colors.white),
        ],
      ),
    );
  }
}

class _TapThrough extends StatefulWidget {
  const _TapThrough({super.key, required this.onTap});

  final VoidCallback onTap;

  @override
  State<_TapThrough> createState() => _TapThroughState();
}

class _TapThroughState extends State<_TapThrough> {
  Offset? _down;
  int? _pointer;

  @override
  Widget build(BuildContext context) {
    return Listener(
      behavior: HitTestBehavior.translucent,
      onPointerDown: (PointerDownEvent e) {
        _pointer = e.pointer;
        _down = e.position;
      },
      onPointerUp: (PointerUpEvent e) {
        final Offset? start = _down;
        final bool same = _pointer == e.pointer;
        _down = null;
        _pointer = null;
        if (same && start != null && (e.position - start).distance < 18) {
          widget.onTap();
        }
      },
      onPointerCancel: (_) {
        _down = null;
        _pointer = null;
      },
      child: const SizedBox.expand(),
    );
  }
}

class _DimPainter extends CustomPainter {
  const _DimPainter(this.hole);

  final Rect hole;

  @override
  void paint(Canvas canvas, Size size) {
    final RRect cut = RRect.fromRectAndRadius(hole, const Radius.circular(14));
    final Path dim = Path.combine(PathOperation.difference,
        Path()..addRect(Offset.zero & size), Path()..addRRect(cut));
    canvas.drawPath(dim, Paint()..color = const Color(0xB3000000));
    canvas.drawRRect(
        cut,
        Paint()
          ..color = const Color(0xB3FFC400)
          ..style = PaintingStyle.stroke
          ..strokeWidth = 7
          ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 7));
    canvas.drawRRect(
        cut,
        Paint()
          ..color = _guideGold
          ..style = PaintingStyle.stroke
          ..strokeWidth = 3);
  }

  @override
  bool shouldRepaint(_DimPainter oldDelegate) => oldDelegate.hole != hole;
}

const Color _guideGold = Color(0xFFFFC400);

class _CoachCard extends StatelessWidget {
  const _CoachCard(
      {required this.robot,
      required this.text,
      required this.number,
      required this.total,
      required this.closing,
      required this.onSkip,
      required this.onNext});

  final bool closing;
  final Widget robot;
  final String text;
  final int? number;
  final int total;
  final VoidCallback onSkip;
  final VoidCallback? onNext;

  @override
  Widget build(BuildContext context) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.center,
      children: <Widget>[
        SizedBox(width: 92, child: robot),
        const SizedBox(width: 10),
        Expanded(
          child: Stack(
            clipBehavior: Clip.none,
            children: <Widget>[
              DecoratedBox(
                decoration: BoxDecoration(
                    color: N11Colors.white,
                    border: Border.all(color: _guideGold, width: 2),
                    borderRadius: BorderRadius.circular(18)),
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(14, 12, 12, 10),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: <Widget>[
                      Flexible(
                        child: SingleChildScrollView(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: <Widget>[
                              Text(text,
                                  key: const Key('guide-text'),
                                  style: N11Text.body
                                      .copyWith(fontWeight: FontWeight.w700)),
                              const SizedBox(height: 6),
                              if (number != null)
                                Text('Bước $number trên $total',
                                    key: const Key('guide-step-count'),
                                    style: N11Text.caption),
                            ],
                          ),
                        ),
                      ),
                      const SizedBox(height: 8),
                      Align(
                        alignment: Alignment.centerRight,
                        child: Wrap(
                          spacing: 8,
                          runSpacing: 6,
                          alignment: WrapAlignment.end,
                          children: <Widget>[
                            if (onNext != null)
                              _Pill(
                                  key: const Key('guide-next'),
                                  label: closing ? 'Xong' : 'Tiếp nhé',
                                  background: _guideGold,
                                  foreground: const Color(0xFF191919),
                                  onTap: onNext!),
                            if (!closing)
                              _Pill(
                                  key: const Key('guide-skip'),
                                  label: 'Bỏ qua',
                                  background: const Color(0xFF191919),
                                  foreground: Colors.white,
                                  onTap: onSkip),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              Positioned(
                left: -7,
                top: 26,
                child: Transform.rotate(
                  angle: math.pi / 4,
                  child: Container(
                    width: 12,
                    height: 12,
                    decoration: const BoxDecoration(
                        color: N11Colors.white,
                        border: Border(
                            left: BorderSide(color: _guideGold, width: 2),
                            bottom: BorderSide(color: _guideGold, width: 2))),
                  ),
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }
}

class _Pill extends StatelessWidget {
  const _Pill(
      {super.key,
      required this.label,
      required this.background,
      required this.foreground,
      required this.onTap});

  final String label;
  final Color background;
  final Color foreground;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      container: true,
      button: true,
      child: Material(
        color: background,
        shape: const StadiumBorder(),
        child: InkWell(
          customBorder: const StadiumBorder(),
          onTap: onTap,
          child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: 40, minWidth: 64),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: Center(
                  widthFactor: 1,
                  child: Text(label,
                      style: TextStyle(
                          color: foreground,
                          fontSize: 13,
                          fontWeight: FontWeight.w700))),
            ),
          ),
        ),
      ),
    );
  }
}
