import 'package:flutter/material.dart';

import '../account/account_views.dart';
import '../account/session_controller.dart';
import '../help/help_articles.dart';
import '../help/help_center_screen.dart';
import '../m13/m13_views.dart';
import '../tokens.dart';
import '../widgets/components.dart';
import 'guide_robot.dart';
import 'guide_steps.dart';
import 'guide_store.dart';

HelpRole? guideRoleFor(SessionController session, HelpApp app) {
  final identity = session.identity;
  if (session.status != SessionStatus.signedIn ||
      identity == null ||
      identity.userId.isEmpty) {
    return null;
  }
  if (app == HelpApp.ship) {
    final String onboarding = identity.driverOnboarding;
    return onboarding == 'ACTIVE' || onboarding == 'CLOSING'
        ? HelpRole.shipper
        : null;
  }
  return switch (identity.activeRole) {
    'SHOP_OWNER' => HelpRole.shopOwner,
    'CUSTOMER' => HelpRole.customer,
    _ => null,
  };
}

class GuideTourRunner extends StatefulWidget {
  const GuideTourRunner(
      {super.key,
      required this.steps,
      required this.onClose,
      required this.onOpenHelp});

  final List<GuideStep> steps;
  final VoidCallback onClose;
  final VoidCallback onOpenHelp;

  @override
  State<GuideTourRunner> createState() => _GuideTourRunnerState();
}

class _GuideTourRunnerState extends State<GuideTourRunner> {
  int _index = 0;

  @override
  Widget build(BuildContext context) {
    if (widget.steps.isEmpty) {
      return const SizedBox.shrink();
    }
    final int last = widget.steps.length - 1;
    final int at = _index > last ? last : _index;
    final GuideStep step = widget.steps[at];
    final bool isLast = at == last;
    return Material(
      key: const Key('guide-tour'),
      type: MaterialType.transparency,
      child: Stack(
        children: <Widget>[
          const Positioned.fill(
              child:
                  AbsorbPointer(child: ColoredBox(color: Color(0xB3000000)))),
          SafeArea(
            child: LayoutBuilder(
              builder: (BuildContext context, BoxConstraints constraints) =>
                  Align(
                alignment: Alignment.bottomCenter,
                child: ConstrainedBox(
                  constraints: BoxConstraints(
                      maxWidth: 480, maxHeight: constraints.maxHeight),
                  child: Padding(
                    padding: const EdgeInsets.all(N11Space.pad),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: <Widget>[
                        const Padding(
                            padding: EdgeInsets.only(left: N11Space.gap2),
                            child: GuideRobot(size: 64)),
                        Flexible(
                          child: DecoratedBox(
                            decoration: BoxDecoration(
                                color: N11Colors.white,
                                borderRadius: BorderRadius.circular(16)),
                            child: Padding(
                              padding: const EdgeInsets.all(N11Space.gap4),
                              child: SingleChildScrollView(
                                child: Column(
                                  mainAxisSize: MainAxisSize.min,
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: <Widget>[
                                    Row(
                                      children: <Widget>[
                                        Expanded(
                                            child: Text(
                                                'Bước ${at + 1}/${widget.steps.length}',
                                                key: const Key(
                                                    'guide-step-count'),
                                                style: N11Text.caption)),
                                        TextButton(
                                            key: const Key('guide-skip'),
                                            onPressed: widget.onClose,
                                            child: const Text('Để sau')),
                                      ],
                                    ),
                                    Text(step.title,
                                        key: const Key('guide-title'),
                                        style: N11Text.title),
                                    const SizedBox(height: N11Space.gap2),
                                    Text(step.text,
                                        key: const Key('guide-text'),
                                        style: N11Text.body),
                                    const SizedBox(height: N11Space.gap3),
                                    if (isLast) ...<Widget>[
                                      N11Button(
                                          key: const Key('guide-open-help'),
                                          label: 'Xem thêm trợ giúp',
                                          kind: ButtonKind.outline,
                                          onPressed: widget.onOpenHelp),
                                      const SizedBox(height: N11Space.gap2),
                                      N11Button(
                                          key: const Key('guide-done'),
                                          label: 'Bắt đầu thôi',
                                          onPressed: widget.onClose),
                                    ] else
                                      N11Button(
                                          key: const Key('guide-next'),
                                          label: 'Tiếp nhé',
                                          onPressed: () =>
                                              setState(() => _index = at + 1)),
                                  ],
                                ),
                              ),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

Future<void> replayGuideTour(BuildContext context, HelpRole role) {
  final List<GuideStep> steps = guideStepsFor(role);
  if (steps.isEmpty) {
    return Future<void>.value();
  }
  return Navigator.of(context).push<void>(
    PageRouteBuilder<void>(
      opaque: false,
      pageBuilder: (BuildContext routeContext, Animation<double> _,
              Animation<double> __) =>
          GuideTourRunner(
        steps: steps,
        onClose: () => Navigator.of(routeContext).pop(),
        onOpenHelp: () => Navigator.of(routeContext).pop(),
      ),
    ),
  );
}

class FirstRunGuideHost extends StatefulWidget {
  const FirstRunGuideHost(
      {super.key,
      required this.session,
      required this.app,
      required this.child,
      this.store = const PreferencesGuideSeenStore()});

  final SessionController session;
  final HelpApp app;
  final GuideSeenStore store;
  final Widget child;

  @override
  State<FirstRunGuideHost> createState() => _FirstRunGuideHostState();
}

class _FirstRunGuideHostState extends State<FirstRunGuideHost> {
  String? _resolvedUser;
  bool _visible = false;
  HelpRole? _role;

  @override
  void initState() {
    super.initState();
    widget.session.addListener(_sync);
    _sync();
  }

  @override
  void didUpdateWidget(FirstRunGuideHost oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.session != widget.session) {
      oldWidget.session.removeListener(_sync);
      widget.session.addListener(_sync);
      _resolvedUser = null;
      _visible = false;
    }
    _sync();
  }

  @override
  void dispose() {
    widget.session.removeListener(_sync);
    super.dispose();
  }

  void _sync() {
    final SessionController session = widget.session;
    if (session.status == SessionStatus.guest) {
      if (_visible || _resolvedUser != null) {
        setState(() {
          _visible = false;
          _resolvedUser = null;
          _role = null;
        });
      }
      return;
    }
    final HelpRole? role = guideRoleFor(session, widget.app);
    final String? userId = session.identity?.userId;
    if (role == null || userId == null) {
      return;
    }
    if (_resolvedUser == userId) {
      return;
    }
    setState(() {
      _visible = false;
      _resolvedUser = userId;
    });
    _resolve(userId, role);
  }

  Future<void> _resolve(String userId, HelpRole role) async {
    final String key = guideSeenKey(widget.app, userId);
    bool seen = true;
    try {
      seen = await widget.store.isSeen(key);
    } on Object {
      seen = true;
    }
    if (seen || !mounted || _resolvedUser != userId) {
      return;
    }
    try {
      await widget.store.markSeen(key);
    } on Object {
      return;
    }
    if (!mounted || _resolvedUser != userId) {
      return;
    }
    setState(() {
      _role = role;
      _visible = true;
    });
  }

  void _close() => setState(() => _visible = false);

  void _openHelp() {
    final HelpRole? role = _role;
    setState(() => _visible = false);
    if (role != null) {
      Navigator.of(context)
          .push<void>(n11Route(HelpCenterScreen(app: widget.app, role: role)));
    }
  }

  @override
  Widget build(BuildContext context) {
    final bool blocked = AppUpdateScope.maybeOf(context)?.showNotice ?? false;
    final HelpRole? role = _role;
    return Stack(
      fit: StackFit.expand,
      children: <Widget>[
        widget.child,
        if (_visible &&
            !blocked &&
            role != null &&
            widget.session.status == SessionStatus.signedIn)
          Positioned.fill(
              child: GuideTourRunner(
                  key: ValueKey<String?>(_resolvedUser),
                  steps: guideStepsFor(role),
                  onClose: _close,
                  onOpenHelp: _openHelp)),
      ],
    );
  }
}
