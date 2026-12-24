import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'brand.dart';
import 'config.dart';
import 'guide/guide_coach.dart';
import 'guide/guide_controller.dart';
import 'guide/guide_store.dart';
import 'help/help_articles.dart';
import 'health.dart';
import 'account/session_controller.dart';
import 'm08/m08_controller.dart';
import 'm08/m08_models.dart';
import 'm08/m08_push.dart';
import 'm08/m08_views.dart';
import 'm13/m13_update.dart';
import 'm13/m13_views.dart';
import 'tokens.dart';
import 'widgets/components.dart';
import 'widgets/connection_banner.dart';
import 'widgets/diagnostics_view.dart';

class NotificationShell {
  const NotificationShell({
    required this.controller,
    required this.router,
    this.push,
  });

  final NotificationController controller;
  final NotificationRouter router;
  final PushSync? push;
}

class ShellActions {
  const ShellActions({
    required this.goTab,
    required this.openDiagnostics,
    this.push,
    this.popToRoot,
  });

  final void Function(String id) goTab;

  final VoidCallback openDiagnostics;

  final Future<T?> Function<T>(Route<T> route)? push;

  final VoidCallback? popToRoot;
}

typedef TabBody = Widget Function(BuildContext context, ShellActions actions);

class TabSpec {
  const TabSpec({
    required this.id,
    required this.label,
    required this.icon,
    required this.title,
    required this.body,
    this.showLogo = false,
    this.fullBleed = false,
    this.showAppBar = true,
    this.ownsConnectionBanner = false,
    this.onSelectIntercept,
  });

  final String id;
  final String label;
  final IconData icon;
  final String title;

  final bool showLogo;

  final bool fullBleed;
  final bool showAppBar;

  final bool ownsConnectionBanner;

  final bool Function(BuildContext context)? onSelectIntercept;
  final TabBody body;
}

class N11App extends StatefulWidget {
  const N11App({
    super.key,
    required this.brand,
    required this.tabs,
    required this.config,
    this.transport,
    this.navigationIdentity,
    this.pollInterval = const Duration(seconds: 30),
    this.notifications,
    this.updates,
    this.session,
    this.keepBottomNavOnChildRoutes = false,
    this.guideStore = const PreferencesGuideProgressStore(),
  });

  final GuideProgressStore guideStore;
  final String? navigationIdentity;
  final AppBrand brand;
  final List<TabSpec> tabs;
  final AppConfig config;

  final AppUpdateController? updates;

  final NotificationShell? notifications;
  final bool keepBottomNavOnChildRoutes;

  final SessionController? session;

  final HealthTransport? transport;

  final Duration pollInterval;

  @override
  State<N11App> createState() => _N11AppState();
}

class _N11AppState extends State<N11App> {
  final GuidePopupObserver _popups = GuidePopupObserver();

  @override
  void dispose() {
    _popups.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final AppBrand brand = widget.brand;
    final SessionController? session = widget.session;
    final AppUpdateController? updates = widget.updates;
    return MaterialApp(
      title: brand.name,
      debugShowCheckedModeBanner: false,
      theme: buildN11Theme(
        pageGradient: brand.id == AppId.food ? N11V5.homeGradient : null,
      ),
      navigatorObservers: <NavigatorObserver>[_popups],
      builder: (BuildContext context, Widget? child) {
        Widget body = child ?? const SizedBox.shrink();
        if (session != null) {
          body = FirstRunGuideHost(
            session: session,
            app: brand.id == AppId.food ? HelpApp.food : HelpApp.ship,
            store: widget.guideStore,
            popups: _popups,
            child: body,
          );
        }
        return updates == null
            ? body
            : AppUpdateGate(controller: updates, child: body);
      },
      home: N11Shell(
        navigationIdentity: widget.navigationIdentity,
        brand: brand,
        tabs: widget.tabs,
        config: widget.config,
        transport: widget.transport,
        pollInterval: widget.pollInterval,
        notifications: widget.notifications,
        session: session,
        keepBottomNavOnChildRoutes: widget.keepBottomNavOnChildRoutes,
      ),
    );
  }
}

class N11Shell extends StatefulWidget {
  const N11Shell({
    super.key,
    required this.brand,
    required this.tabs,
    required this.config,
    this.navigationIdentity,
    this.transport,
    this.pollInterval = const Duration(seconds: 30),
    this.notifications,
    this.session,
    this.keepBottomNavOnChildRoutes = false,
  });

  final SessionController? session;
  final String? navigationIdentity;
  final AppBrand brand;
  final List<TabSpec> tabs;
  final AppConfig config;
  final HealthTransport? transport;
  final Duration pollInterval;
  final NotificationShell? notifications;
  final bool keepBottomNavOnChildRoutes;

  @override
  State<N11Shell> createState() => _N11ShellState();
}

class _N11ShellState extends State<N11Shell> with WidgetsBindingObserver {
  late final HealthMonitor _monitor;
  int _index = 0;
  bool _diagnostics = false;
  bool _foreground = true;
  late List<GlobalKey<NavigatorState>> _navigatorKeys;
  late List<bool> _tabAtRoot;
  final Map<String, GlobalKey> _areaKeys = <String, GlobalKey>{};

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _monitor = HealthMonitor(
      baseUrl: widget.config.apiUri,
      transport: widget.transport ?? httpHealthTransport,
      pollInterval: widget.pollInterval,
      shouldPoll: () => _foreground,
    );
    _monitor.start();
    _resetTabNavigators();
    _attachNotifications();
  }

  void _resetTabNavigators() {
    _navigatorKeys = <GlobalKey<NavigatorState>>[
      for (final TabSpec _ in widget.tabs) GlobalKey<NavigatorState>(),
    ];
    _tabAtRoot = <bool>[for (final TabSpec _ in widget.tabs) true];
  }

  void _keepTabNavigators(List<TabSpec> previous) {
    final Map<String, int> at = <String, int>{
      for (int i = 0; i < previous.length; i++) previous[i].id: i,
    };
    final List<GlobalKey<NavigatorState>> keys = _navigatorKeys;
    final List<bool> atRoot = _tabAtRoot;
    _navigatorKeys = <GlobalKey<NavigatorState>>[
      for (final TabSpec tab in widget.tabs)
        at.containsKey(tab.id) ? keys[at[tab.id]!] : GlobalKey<NavigatorState>(),
    ];
    _tabAtRoot = <bool>[
      for (final TabSpec tab in widget.tabs)
        !at.containsKey(tab.id) || atRoot[at[tab.id]!],
    ];
  }

  void _attachNotifications() {
    final NotificationShell? shell = widget.notifications;
    if (shell == null) {
      return;
    }
    shell.controller.addListener(_routePendingOpen);
    shell.controller.onLiveItems = _announce;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) {
        return;
      }
      _routePendingOpen();
      unawaited(shell.controller.resync());
    });
  }

  void _announce(List<NotificationItem> items) {
    if (!mounted || items.isEmpty) {
      return;
    }
    final String text = items.length == 1
        ? items.first.title
        : '${items.length} thông báo mới';
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        key: const Key('live-notice'),
        content: Text(text),
        duration: const Duration(seconds: 3),
      ),
    );
  }

  void _routePendingOpen() {
    final NotificationShell? shell = widget.notifications;
    if (shell == null ||
        !mounted ||
        !shell.controller.hasPendingOpen ||
        shell.controller.session.status != SessionStatus.signedIn) {
      return;
    }
    final String? id = shell.controller.takePendingOpen();
    if (id == null) {
      return;
    }
    unawaited(
      openNotification(
        context,
        shell.controller,
        shell.router,
        ShellActions(
          goTab: _goTab,
          openDiagnostics: _openDiagnostics,
          push: widget.keepBottomNavOnChildRoutes ? _push : null,
          popToRoot: widget.keepBottomNavOnChildRoutes
              ? () => _popTabToRoot(_index)
              : null,
        ),
        id: id,
      ),
    );
  }

  @override
  void didUpdateWidget(N11Shell oldWidget) {
    super.didUpdateWidget(oldWidget);
    final String selected = oldWidget.tabs[_index].id;
    final int next = widget.tabs.indexWhere(
      (TabSpec tab) => tab.id == selected,
    );
    _index =
        next < 0 ||
            (widget.navigationIdentity != null &&
                oldWidget.navigationIdentity != widget.navigationIdentity)
        ? 0
        : next;
    final bool tabsChanged =
        oldWidget.tabs.length != widget.tabs.length ||
        List<bool>.generate(
          widget.tabs.length,
          (int i) =>
              i >= oldWidget.tabs.length ||
              widget.tabs[i].id != oldWidget.tabs[i].id,
        ).any((bool changed) => changed);
    if (widget.navigationIdentity != oldWidget.navigationIdentity) {
      _resetTabNavigators();
    } else if (tabsChanged) {
      _keepTabNavigators(oldWidget.tabs);
    }
    if (widget.navigationIdentity != oldWidget.navigationIdentity) {
      unawaited(widget.notifications?.controller.resync());
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    final NotificationShell? shell = widget.notifications;
    if (shell != null) {
      shell.controller.removeListener(_routePendingOpen);
      shell.controller.onLiveItems = null;
      shell.controller.stopLive();
    }
    _monitor.stop();
    _monitor.dispose();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final bool visible = state == AppLifecycleState.resumed;
    final bool returned = visible && !_foreground;
    _foreground = visible;
    if (returned) {
      unawaited(_monitor.check());
      unawaited(widget.notifications?.controller.resync());
      unawaited(widget.notifications?.push?.resync());
      unawaited(widget.session?.refreshIdentityIfStale());
    } else if (!visible) {
      widget.notifications?.controller.stopLive();
    }
  }

  void _refreshIdentityForTab(int index) {
    if (index >= 0 && index < widget.tabs.length && widget.tabs[index].id == 'account') {
      unawaited(widget.session?.refreshIdentityIfStale());
    }
  }

  void _select(int index) {
    if (index >= 0 && index < widget.tabs.length && (widget.tabs[index].onSelectIntercept?.call(context) ?? false)) {
      return;
    }
    _refreshIdentityForTab(index);
    if (index == _index && !_diagnostics) {
      if (widget.keepBottomNavOnChildRoutes) {
        _popTabToRoot(index);
      }
      return;
    }
    if (widget.keepBottomNavOnChildRoutes) {
      _popTabToRoot(index);
    }
    setState(() {
      _index = index;
      _diagnostics = false;
    });
  }

  void _goTab(String id) {
    final int index = widget.tabs.indexWhere((TabSpec tab) => tab.id == id);
    if (index >= 0) {
      _select(index);
    }
  }

  void _popTabToRoot(int index) {
    _navigatorKeys[index].currentState?.popUntil(
      (Route<dynamic> route) => route.isFirst,
    );
  }

  Future<T?> _push<T>(Route<T> route) async =>
      _navigatorKeys[_index].currentState?.push<T>(route);

  void _onTabRouteChanged(int index, Route<dynamic>? route) {
    final bool atRoot = route?.isFirst ?? true;
    if (_tabAtRoot[index] != atRoot && mounted) {
      setState(() => _tabAtRoot[index] = atRoot);
    }
  }

  void _guideGoHome() {
    Navigator.of(context, rootNavigator: true)
        .popUntil((Route<dynamic> route) => route.isFirst);
    for (int i = 0; i < _navigatorKeys.length; i++) {
      _popTabToRoot(i);
    }
    if (_diagnostics) {
      _closeDiagnostics();
    }
    final GuideController? guide = GuideScope.maybeOf(context);
    final int home = guide?.homeTab == null
        ? 0
        : widget.tabs.indexWhere((TabSpec t) => t.id == guide!.homeTab);
    _select(home < 0 ? 0 : home);
    if (guide?.homeTab != null) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) {
          guide?.landing?.call();
        }
      });
    }
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    GuideScope.maybeOf(context)?.onRestart = _guideGoHome;
  }

  void _openDiagnostics() => setState(() => _diagnostics = true);

  void _closeDiagnostics() => setState(() => _diagnostics = false);

  bool get _canLeave =>
      _index == 0 &&
      !_diagnostics &&
      (!widget.keepBottomNavOnChildRoutes || _tabAtRoot[_index]);

  @override
  Widget build(BuildContext context) {
    final ShellActions actions = ShellActions(
      goTab: _goTab,
      openDiagnostics: _openDiagnostics,
      push: widget.keepBottomNavOnChildRoutes ? _push : null,
      popToRoot: widget.keepBottomNavOnChildRoutes
          ? () => _popTabToRoot(_index)
          : null,
    );
    final bool diagnostics = _diagnostics;
    final bool childRoute =
        widget.keepBottomNavOnChildRoutes && !_tabAtRoot[_index];
    final Widget scaffold = Scaffold(
      backgroundColor: N11Colors.bg,
      body: N11PageBackdrop(
        child: SafeArea(
          bottom: false,
          child: Stack(
            fit: StackFit.expand,
            children: <Widget>[
              Offstage(
                offstage: diagnostics,
                child: IndexedStack(
                  index: _index,
                  children: <Widget>[
                    for (int i = 0; i < widget.tabs.length; i++)
                      _tabArea(
                        i,
                        diagnostics,
                        widget.keepBottomNavOnChildRoutes
                            ? Navigator(
                                key: _navigatorKeys[i],
                                observers: <NavigatorObserver>[
                                  _TabRouteObserver(
                                    (Route<dynamic>? route) =>
                                        _onTabRouteChanged(i, route),
                                  ),
                                ],
                                onGenerateInitialRoutes: (NavigatorState navigator, String initialRoute) {
                                  final String id = widget.tabs[i].id;
                                  return <Route<void>>[
                                    MaterialPageRoute<void>(
                                      settings: const RouteSettings(name: '/'),
                                      builder: (BuildContext context) {
                                        final TabSpec spec = widget.tabs.firstWhere((TabSpec tab) => tab.id == id);
                                        return spec.fullBleed
                                            ? Builder(
                                                key: Key('page-${spec.id}'),
                                                builder: (BuildContext context) =>
                                                    spec.body(context, actions),
                                              )
                                            : SingleChildScrollView(
                                                key: Key('page-${spec.id}'),
                                                padding: const EdgeInsets.fromLTRB(
                                                  N11Space.pad,
                                                  N11Space.gap4,
                                                  N11Space.pad,
                                                  N11Space.gap8,
                                                ),
                                                child: Builder(
                                                  builder: (BuildContext context) =>
                                                      spec.body(context, actions),
                                                ),
                                              );
                                      },
                                    ),
                                  ];
                                },
                              )
                            : widget.tabs[i].fullBleed
                                ? Builder(
                                    key: Key('page-${widget.tabs[i].id}'),
                                    builder: (BuildContext context) =>
                                        widget.tabs[i].body(context, actions),
                                  )
                                : SingleChildScrollView(
                                    key: Key('page-${widget.tabs[i].id}'),
                                    padding: const EdgeInsets.fromLTRB(
                                      N11Space.pad,
                                      N11Space.gap4,
                                      N11Space.pad,
                                      N11Space.gap8,
                                    ),
                                    child: Builder(
                                      builder: (BuildContext context) =>
                                          widget.tabs[i].body(context, actions),
                                    ),
                                  ),
                      ),
                  ],
                ),
              ),
              if (diagnostics)
                Positioned.fill(
                  child: Column(
                    children: <Widget>[
                      N11AppBar(
                        title: 'Chẩn đoán kết nối',
                        onBack: _closeDiagnostics,
                      ),
                      Expanded(
                        child: DiagnosticsView(
                          monitor: _monitor,
                          brand: widget.brand,
                          config: widget.config,
                        ),
                      ),
                    ],
                  ),
                ),
            ],
          ),
        ),
      ),
      bottomNavigationBar: N11BottomNav(
        items: <NavItem>[
          for (final TabSpec spec in widget.tabs)
            NavItem(id: spec.id, label: spec.label, icon: spec.icon),
        ],
        activeIndex: _index,
        onSelect: _select,
      ),
    );
    return HealthScope(
      monitor: _monitor,
      child: PopScope(
        canPop: _canLeave,
        onPopInvokedWithResult: (bool didPop, Object? result) {
          if (didPop) {
            return;
          }
          if (_diagnostics) {
            _closeDiagnostics();
          } else if (childRoute) {
            _navigatorKeys[_index].currentState?.maybePop();
          } else {
            _select(0);
          }
        },
        child: widget.brand.id == AppId.food
            ? AnnotatedRegion<SystemUiOverlayStyle>(
                value: const SystemUiOverlayStyle(
                  statusBarColor: Colors.transparent,
                  statusBarIconBrightness: Brightness.dark,
                  statusBarBrightness: Brightness.light,
                  systemStatusBarContrastEnforced: false,
                ),
                child: scaffold,
              )
            : scaffold,
      ),
    );
  }

  Widget _tabArea(int i, bool diagnostics, Widget body) {
    final TabSpec tab = widget.tabs[i];
    final bool childRoute =
        widget.keepBottomNavOnChildRoutes && !_tabAtRoot[i];
    final bool bars = i == _index && !diagnostics && !childRoute;
    return Column(
      key: _areaKeys.putIfAbsent(tab.id, GlobalKey.new),
      children: <Widget>[
        if (bars && tab.showAppBar && tab.showLogo)
          N11AppBar(logo: BrandLogo(brand: widget.brand), title: tab.title)
        else if (bars && tab.showAppBar)
          N11AppBar(title: tab.title),
        if (bars && !tab.ownsConnectionBanner)
          ConnectionBanner(monitor: _monitor),
        Expanded(child: body),
      ],
    );
  }
}

class _TabRouteObserver extends NavigatorObserver {
  _TabRouteObserver(this.changed);
  final void Function(Route<dynamic>? route) changed;

  @override
  void didPush(Route<dynamic> route, Route<dynamic>? previousRoute) =>
      changed(route);
  @override
  void didPop(Route<dynamic> route, Route<dynamic>? previousRoute) =>
      changed(previousRoute);
  @override
  void didRemove(Route<dynamic> route, Route<dynamic>? previousRoute) =>
      changed(previousRoute);
  @override
  void didReplace({Route<dynamic>? newRoute, Route<dynamic>? oldRoute}) =>
      changed(newRoute);
}
