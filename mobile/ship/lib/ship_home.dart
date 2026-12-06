import 'dart:async';

import 'package:flutter/material.dart';
import 'package:n11_shared/n11_shared.dart';
import 'package:n11_m14/n11_m14.dart';

import 'ship_alerts.dart';
import 'ship_home_offers.dart';
import 'ship_m07.dart';
import 'ship_online.dart';

const String kOnlineReason =
    'Chưa có dữ liệu trạng thái hoạt động. Chưa thể bật online.';

/// The receiving radius: straight line (Haversine) from the shop to the shipper's GPS. Mirrors SHIPPER_SEARCH_RADIUS_M in
/// apps/backend/src/orders-delivery/shipping-policy/shipping-eligibility.ts; a display value only, the server decides.
const double kShipSearchRadiusM = 3000.0;

/// The short chip on the map (#392). The full meaning is behind its (i), so the first screen stays uncluttered.
const String kShipRadiusLabel = 'Bán kính 3 km';

/// What the (i) says about the chip: a straight line, not the road distance that fees are computed from.
const String kShipRadiusHelp =
    'Vòng 3 km quanh vị trí của bạn, tính theo đường thẳng. Quãng đường đi thực tế có thể dài hơn.';

/// Short chip when the server says the account is not limited by the radius (PLATFORM); the ring is only a reference.
const String kShipRadiusExemptLabel = 'Bán kính 3 km · tham khảo';

/// What the (i) says for an exempt account.
const String kShipRadiusExemptHelp =
    'Tài khoản của bạn không bị giới hạn bán kính nhận đơn; vòng 3 km chỉ để tham khảo (đường thẳng).';

/// Outside the radius: a neutral grey with a medium alpha, so names and roads stay readable. Inside keeps the map's own colours.
const int kShipRadiusOutsideColor = 0x66757575;
const int kShipRadiusBorderColor = 0xFF1565C0;

/// Height the Home keeps for everything that is NOT the map (header, status card, map title, the offers block). The map gets the rest of the
/// visible area, clamped to the V5 min/max, so on a 390x844 phone the map is large and the offers start near the bottom of the first screen.
const double kShipHomeReservedHeight = 464;

/// Diameter of the one round Online/Offline button (20/11 Owner update: about 56 dp, allowed 52-64). The tap area stays >= 48 dp.
const double kShipOnlineButtonSize = 56;

/// A GPS position the ring may be drawn around: numbers, finite, in range and not the (0, 0) "no fix" placeholder.
bool shipRadiusCentreUsable(Map<String, dynamic>? position) {
  final Object? lat = position?['lat'];
  final Object? lon = position?['lon'];
  if (lat is! num || lon is! num) return false;
  final double la = lat.toDouble();
  final double lo = lon.toDouble();
  if (!la.isFinite ||
      !lo.isFinite ||
      la < -90 ||
      la > 90 ||
      lo < -180 ||
      lo > 180) {
    return false;
  }
  return !(la == 0 && lo == 0);
}

class ShipHome extends StatefulWidget {
  const ShipHome({
    super.key,
    required this.session,
    required this.onNotifications,
    this.reset,
    this.notifications,
    this.driver,
    this.walletSource,
    this.deliverySource,
    this.onOpenOrders,
    this.onlineOverride,
    this.locationProvider,
    this.liveTick = const Duration(seconds: 15),
  });
  final SessionController session;
  final DriverController? driver;

  /// Kept for the wallet tests and the account routes; the Home no longer shows a wallet button (#392).
  final WalletSource? walletSource;

  /// The same offer source as the Orders tab (#392 "Đơn có thể nhận"). Null = no offers block.
  final ShipperDeliverySource? deliverySource;

  /// Opens the Orders tab ("Xem tất cả" and a tap on an offer).
  final VoidCallback? onOpenOrders;
  final ResetController? reset;
  final VoidCallback onNotifications;
  final NotificationController? notifications;

  /// For tests: the online controller to use instead of the session's own.
  final ShipOnline? onlineOverride;

  /// For tests: the phone's one-shot position source behind "Bật định vị ngay" (default: the shared channel, without an ops report).
  final LocationProvider? locationProvider;

  /// How often the home re-reads the phone's own GPS/network state and re-evaluates what is live while the shipper wants to share (a local read, no request).
  final Duration liveTick;

  @override
  State<ShipHome> createState() => _ShipHomeState();
}

/// The state of the S01 "Bật định vị ngay" button. It is local only: it never starts sharing, never reaches the server and never changes the online switch.
enum ShipLocateState { idle, busy, denied, disabled, failed }

class _ShipHomeState extends State<ShipHome> {
  late ShipLocationReporter reporter;
  late ShipOnline online;
  int _epoch = -1;
  Timer? _tick;

  late final LocationProvider _locator = widget.locationProvider ??
      MethodChannelLocationProvider(reportFaults: false);

  /// One fix taken by "Bật định vị ngay" on this phone, used to draw the receiving area while the shared position cannot be drawn.
  Map<String, dynamic>? _localFix;
  ShipLocateState _locate = ShipLocateState.idle;

  /// Asks the phone for the location permission only when it is missing, then takes ONE fix. That is the whole flow: no sharing, no upload, no online
  /// change, for a guest and for a signed-in shipper alike.
  Future<void> _locateOnce() async {
    if (_locate == ShipLocateState.busy) return;
    setState(() => _locate = ShipLocateState.busy);
    ShipLocateState next = ShipLocateState.failed;
    Map<String, dynamic>? fix;
    try {
      final LocationFix found = await _locator.currentFix();
      fix = <String, dynamic>{'lat': found.latitude, 'lon': found.longitude};
      next = ShipLocateState.idle;
    } on LocationException catch (error) {
      if (error.failure == LocationFailure.denied) {
        next = ShipLocateState.denied;
      }
      if (error.failure == LocationFailure.disabled) {
        next = ShipLocateState.disabled;
      }
    }
    if (!mounted) return;
    setState(() {
      if (fix != null) _localFix = fix;
      _locate = next;
    });
  }

  @override
  void initState() {
    super.initState();
    _tick = Timer.periodic(widget.liveTick, (Timer _) {
      if (!mounted) return;
      // Only while the shipper wants to share: re-read the phone (a local call) so a GPS/network change shows without a tap, and let "live" age out.
      if (online.intent || online.hasActiveWork) unawaited(reporter.refresh());
      setState(() {});
    });
    // The online state lives with the session, not with this screen: this only makes sure it is watching.
    online = (widget.onlineOverride ??
        shipOnlineFor(widget.session, driver: widget.driver))
      ..attach();
    // The one reporter online already uses: the same GPS source feeds the button, the alert, the label and the map.
    reporter = online.reporter;
    widget.session.addListener(_readDriver);
    _readDriver();
  }

  void _readDriver() {
    if (widget.session.status == SessionStatus.signedIn &&
        _epoch != widget.session.sessionEpoch) {
      _epoch = widget.session.sessionEpoch;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) widget.driver?.load();
      });
    }
  }

  @override
  void dispose() {
    _tick?.cancel();
    widget.session.removeListener(_readDriver);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final HealthMonitor? monitor = HealthScope.maybeOf(context);
    return ListenableBuilder(
      listenable: Listenable.merge(<Listenable>[
        widget.session,
        reporter,
        online,
        if (widget.driver != null) widget.driver!,
      ]),
      builder: (BuildContext context, Widget? child) =>
          _layout(context, monitor),
    );
  }

  /// The position the map draws: the shared one as before, unless it cannot draw the area and this phone has its own fix from "Bật định vị ngay".
  Map<String, dynamic>? _mapPosition(ShipLocationView? view) {
    final Map<String, dynamic>? shared =
        view != null && !view.showPin ? null : reporter.position;
    if (_localFix == null || shipRadiusCentreUsable(shared)) return shared;
    return _localFix;
  }

  /// Why the offers block shows no offers (plain Vietnamese, never a promise that an order exists).
  static String _notReceivingText(
      bool? onlineNow, bool paused, LocationProblem problem) {
    if (onlineNow == null) return 'Chưa xác định trạng thái nên chưa hiện đơn.';
    if (!onlineNow) {
      return 'Bạn đang offline. Bật online để xem đơn có thể nhận gần bạn.';
    }
    if (paused) return 'Đang tạm dừng nhận đơn nên chưa có đơn mới.';
    if (problem != LocationProblem.none) {
      return 'Chưa lấy được vị trí của bạn nên chưa hiện đơn. Xem cảnh báo phía trên.';
    }
    return 'Đang chờ điều kiện nhận đơn.';
  }

  Widget _layout(BuildContext context, HealthMonitor? monitor) {
    final bool signedIn = widget.session.status == SessionStatus.signedIn;
    final bool acquiring = reporter.starting ||
        online.busy ||
        (reporter.sharing && reporter.lastUpload == null) ||
        (!reporter.sharing &&
            reporter.lastUpload == null &&
            online.problem == LocationProblem.none);
    final ShipAlert? alert = !signedIn
        ? null
        : computeShipAlert(
            intent: online.intent,
            hasWork: online.hasActiveWork,
            problem: online.problem,
            internetAvailable: reporter.internetAvailable,
            health: monitor?.snapshot.phase ?? HealthPhase.ready,
            paused: online.paused,
            acquiring: acquiring,
          );
    final ShipLocationView? view = !signedIn || widget.driver?.profile == null
        ? null
        : buildLocationView(
            intent: online.intent,
            hasWork: online.hasActiveWork,
            starting: reporter.starting,
            sharing: reporter.sharing,
            problem: online.problem,
            uploadFailed: reporter.uploadFailed,
            now: reporter.now,
            ackAt: reporter.serverAckAt,
            fixAt: reporter.fixMeasuredAt,
            accuracyMetres: reporter.fixAccuracyMetres,
            hasFix: reporter.position != null,
          );
    final bool? onlineNow = widget.driver?.profile?.acceptingDeliveries;
    final VoidCallback? toggle = widget.driver?.profile == null ||
            widget.driver!.busy ||
            online.busy ||
            !(widget.driver!.profile!.acceptingDeliveries ||
                widget.driver!.profile!.readiness.canAccept)
        ? null
        : () => widget.driver!.setAccepting(
              !widget.driver!.profile!.acceptingDeliveries,
            );
    final ShipperDeliverySource? deliveries = widget.deliverySource;
    final Widget? offers = !signedIn || deliveries == null
        ? null
        : HomeOffers(
            source: deliveries,
            receiving: onlineNow == true &&
                !online.paused &&
                online.problem == LocationProblem.none,
            notReceivingText:
                _notReceivingText(onlineNow, online.paused, online.problem),
            onGoOnline: onlineNow == false ? toggle : null,
            onOpenOrders: widget.onOpenOrders,
          );
    return ShipHomeLayout(
      online: onlineNow,
      reason: widget.driver?.profile == null
          ? kOnlineReason
          : (widget.driver!.profile!.readiness.canAccept
              ? 'Ví đủ điều kiện. Bạn có thể bật hoạt động.'
              : widget.driver!.profile!.readiness.blocks
                  .map(driverBlockLabel)
                  .join('\n')),
      onToggle: toggle,
      paused: online.paused,
      busy: online.busy,
      message: online.message,
      // One alert replaces the three separate notices (connection banner, GPS line, problem note): the alert when there is a cause, else the normal
      // connection banner, else nothing.
      alert: alert == null
          ? null
          : ShipAlertBanner(
              alert: alert,
              onAction: (ShipAlertAction a) => unawaited(
                runShipAlertAction(
                  a,
                  online: online,
                  reporter: reporter,
                  monitor: monitor,
                ),
              ),
            ),
      connection: alert == null && monitor != null
          ? ConnectionBanner(monitor: monitor)
          : null,
      locationView: view,
      position: _mapPosition(view),
      onLocate: _locate == ShipLocateState.busy ? null : _locateOnce,
      locateState: _locate,
      onOpenSettings: (String kind) => unawaited(reporter.openSettings(kind)),
      onNotifications: widget.onNotifications,
      bell: widget.notifications == null
          ? null
          : NotificationBell(
              controller: widget.notifications!,
              onPressed: widget.onNotifications,
            ),
      // #392: no wallet button and no secondary links on Home. Wallet, profile and "cập nhật điều kiện" live under Tài khoản.
      footer: widget.session.status == SessionStatus.guest
          ? N11Link(
              'Đăng nhập tài khoản shipper',
              key: const Key('guest-login'),
              onPressed: widget.session.ready
                  ? () => Navigator.of(context).push(
                        n11Route(
                          LoginScreen(
                            session: widget.session,
                            brand: shipBrand,
                            reset: widget.reset,
                          ),
                        ),
                      )
                  : null,
            )
          : null,
      offers: offers,
    );
  }
}

class ShipHomeLayout extends StatelessWidget {
  const ShipHomeLayout({
    super.key,
    this.online,
    required this.reason,
    required this.onNotifications,
    this.bell,
    this.footer,
    this.gpsStatus,
    this.position,
    this.onToggle,
    this.paused = false,
    this.busy = false,
    this.message,
    this.problem,
    this.alert,
    this.connection,
    this.locationView,
    this.radiusExempt = false,
    this.onLocate,
    this.locateState = ShipLocateState.idle,
    this.onOpenSettings,
    this.offers,
  });
  final bool? online;

  /// True only when the server states the account is exempt from the receiving radius (PLATFORM). The app is not given the driver type today, so
  /// the home leaves it false; the label and the grey mask then never claim an exemption they cannot know.
  final bool radiusExempt;

  /// "Bật định vị ngay" in the receiving-area card: shown only while the area cannot be drawn yet. Null = no button. Local only (see the home).
  final VoidCallback? onLocate;
  final ShipLocateState locateState;

  /// Opens the phone's own settings screen for 'app' or 'location' (used after a refusal).
  final void Function(String kind)? onOpenSettings;
  final String reason;
  final VoidCallback onNotifications;
  final VoidCallback? onToggle;
  final Widget? bell;
  final Widget? footer;

  /// The "Đơn có thể nhận" block under the map (#392), or null. Built by the home from the same offer source as the Orders tab.
  final Widget? offers;

  /// The one small status line (null: nothing to say). Comes from the same state as the online button.
  final String? gpsStatus;
  final Map<String, dynamic>? position;
  final bool paused;
  final bool busy;
  final String? message;
  final Widget? problem;

  /// The single alert above the map (#194), or null. [connection] is the normal connection banner, shown only when there is no alert.
  final Widget? alert;
  final Widget? connection;

  /// The map label and its explanation; when given it replaces the small [gpsStatus] line.
  final ShipLocationView? locationView;

  /// The short plain-language line under the card after a refusal (no technical wording), with the one action that fixes it. Null when there is
  /// nothing to explain (the area can be drawn, or nothing has been tried yet).
  Widget? _locateHelp() {
    if (onLocate == null || shipRadiusCentreUsable(position)) return null;
    final ({String text, String action, VoidCallback? run})? help =
        switch (locateState) {
      ShipLocateState.denied => (
          text:
              'Bạn chưa cho 11Ship dùng vị trí nên chưa vẽ được khu vực nhận đơn quanh bạn.',
          action: 'Mở cài đặt',
          run: () => onOpenSettings?.call('app'),
        ),
      ShipLocateState.disabled => (
          text:
              'Định vị của điện thoại đang tắt. Bật định vị để xem khu vực nhận đơn.',
          action: 'Mở cài đặt',
          run: () => onOpenSettings?.call('location'),
        ),
      ShipLocateState.failed => (
          text: 'Chưa lấy được vị trí. Hãy ra nơi thoáng hơn rồi thử lại.',
          action: 'Thử lại',
          run: onLocate,
        ),
      ShipLocateState.idle || ShipLocateState.busy => null,
    };
    if (help == null) return null;
    return Row(
      children: <Widget>[
        Expanded(
            child: Text(help.text,
                key: const Key('home-locate-note'), style: N11Text.caption)),
        TextButton(
          key: const Key('home-locate-action'),
          onPressed: help.run,
          child: Text(help.action),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) => LayoutBuilder(
        builder: (BuildContext context, BoxConstraints constraints) {
          final double mapHeight =
              (constraints.maxHeight - kShipHomeReservedHeight)
                  .clamp(N11V5.shipMapMinHeight, N11V5.shipMapMaxHeight)
                  .toDouble();
          return SingleChildScrollView(
            key: const Key('ship-home-scroll'),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: <Widget>[
                // #392 one header row: the title on the left, the bell on the right. No large logo, no placeholder band.
                Container(
                  key: const Key('ship-home-header'),
                  decoration:
                      const BoxDecoration(gradient: N11V5.shipHomeGradient),
                  padding: const EdgeInsets.fromLTRB(16, 8, 8, 8),
                  child: Row(
                    children: <Widget>[
                      Expanded(
                        child: Text(
                          'Nhận đơn giao hàng',
                          key: const Key('ship-home-title'),
                          style: N11Text.title
                              .copyWith(fontSize: N11V5.homeTitleSize),
                        ),
                      ),
                      bell ??
                          IconButton(
                            key: const Key('home-notifications'),
                            tooltip: 'Thông báo',
                            onPressed: onNotifications,
                            icon: const Icon(
                              Icons.notifications_outlined,
                              color: N11Colors.black,
                            ),
                          ),
                    ],
                  ),
                ),
                if (alert != null)
                  alert!
                else if (connection != null)
                  connection!,
                if (gpsStatus != null && locationView == null)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
                    child: Text(
                      gpsStatus!,
                      key: const Key('home-gps-status'),
                      style: N11Text.caption,
                    ),
                  ),
                Padding(
                  padding: const EdgeInsets.fromLTRB(
                      N11Space.pad, 12, N11Space.pad, 8),
                  child: ShipActivityPanel(
                    online: online,
                    reason: reason,
                    footer: footer,
                    onToggle: onToggle,
                    paused: paused,
                    busy: busy,
                    message: message,
                    problem: problem,
                  ),
                ),
                Container(
                  key: const Key('home-v5-map-panel'),
                  margin: const EdgeInsets.symmetric(horizontal: N11Space.pad),
                  padding: const EdgeInsets.all(N11Space.gap3),
                  decoration: BoxDecoration(
                    color: N11Colors.white,
                    boxShadow: N11V5.cardShadow,
                    borderRadius: BorderRadius.circular(N11V5.shipMapRadius),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: <Widget>[
                      _RadiusHeader(
                        ready: shipRadiusCentreUsable(position),
                        exempt: radiusExempt,
                      ),
                      const SizedBox(height: N11Space.gap2),
                      if (_locateHelp() case final Widget help) ...<Widget>[
                        help,
                        const SizedBox(height: N11Space.gap2),
                      ],
                      ClipRRect(
                        borderRadius: BorderRadius.circular(N11V5.inputRadius),
                        // The locate button is laid over the map's top-right corner, never in the text flow: the map keeps its height and its place
                        // on the first screen (a line added above it pushed it under the bottom navigation on 390x844).
                        child: Stack(
                          children: <Widget>[
                            locationView == null
                                ? _HomeMap(
                                    height: mapHeight,
                                    position: position,
                                    radiusExempt: radiusExempt)
                                : _MapWithLocation(
                                    height: mapHeight,
                                    position: position,
                                    view: locationView!,
                                    radiusExempt: radiusExempt,
                                  ),
                            if (onLocate != null &&
                                !shipRadiusCentreUsable(position))
                              Positioned(
                                top: 8,
                                right: 8,
                                child: N11Button(
                                  key: const Key('home-locate-cta'),
                                  label: locateState == ShipLocateState.busy
                                      ? 'Đang tìm vị trí…'
                                      : 'Bật định vị ngay',
                                  kind: ButtonKind.secondary,
                                  compact: true,
                                  icon: Icons.my_location,
                                  onPressed: locateState == ShipLocateState.busy
                                      ? null
                                      : onLocate,
                                ),
                              ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
                if (offers != null)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(
                        N11Space.pad, 12, N11Space.pad, N11Space.gap3),
                    child: offers,
                  ),
              ],
            ),
          );
        },
      );
}

/// The title of the receiving-area card, the short radius chip and its (i). The explanation opens right under the row, on this screen.
class _RadiusHeader extends StatefulWidget {
  const _RadiusHeader({required this.ready, required this.exempt});
  final bool ready;
  final bool exempt;

  @override
  State<_RadiusHeader> createState() => _RadiusHeaderState();
}

class _RadiusHeaderState extends State<_RadiusHeader> {
  bool _open = false;

  @override
  Widget build(BuildContext context) {
    final String chip = !widget.ready
        ? 'Chờ vị trí để hiện bán kính'
        : widget.exempt
            ? kShipRadiusExemptLabel
            : kShipRadiusLabel;
    final String help = widget.exempt ? kShipRadiusExemptHelp : kShipRadiusHelp;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: <Widget>[
        Row(
          children: <Widget>[
            const Expanded(child: Text('Khu vực nhận đơn', style: N11Text.h2)),
            Flexible(
              child: Container(
                key: Key(!widget.ready
                    ? 'home-radius-pending'
                    : 'home-radius-ready'),
                padding:
                    const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                decoration: BoxDecoration(
                  color: !widget.ready
                      ? N11Colors.disabledBg
                      : N11Colors.yellowSoft,
                  borderRadius: BorderRadius.circular(kRadiusPill),
                ),
                child: Text(chip, style: N11Text.caption, softWrap: true),
              ),
            ),
            IconButton(
              key: const Key('home-radius-info'),
              tooltip: 'Giải thích bán kính',
              visualDensity: VisualDensity.compact,
              onPressed: () => setState(() => _open = !_open),
              icon: Icon(_open ? Icons.info : Icons.info_outline,
                  color: N11Colors.ink2),
            ),
          ],
        ),
        if (_open)
          Padding(
            padding: const EdgeInsets.only(top: N11Space.gap1),
            child: Text(help,
                key: const Key('home-radius-help'), style: N11Text.caption),
          ),
      ],
    );
  }
}

/// The map with the location label laid over its top-left corner; the (i) opens the explanation right under the map, in the same screen (no dialog).
class _MapWithLocation extends StatefulWidget {
  const _MapWithLocation({
    required this.height,
    required this.position,
    required this.view,
    this.radiusExempt = false,
  });
  final double height;
  final Map<String, dynamic>? position;
  final ShipLocationView view;
  final bool radiusExempt;
  @override
  State<_MapWithLocation> createState() => _MapWithLocationState();
}

class _MapWithLocationState extends State<_MapWithLocation> {
  bool _open = false;
  @override
  Widget build(BuildContext context) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: <Widget>[
          Stack(
            children: <Widget>[
              _HomeMap(
                height: widget.height,
                position: widget.position,
                radiusExempt: widget.radiusExempt,
                topInset: 56,
              ),
              Positioned(
                top: 8,
                left: 12,
                right: 12,
                child: Align(
                  alignment: Alignment.topLeft,
                  child: ShipLocationBadge(
                    view: widget.view,
                    open: _open,
                    onToggle: () => setState(() => _open = !_open),
                  ),
                ),
              ),
            ],
          ),
          if (!_open && widget.view.defaultLine != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 6, 16, 0),
              child: Text(widget.view.defaultLine!, key: const Key('home-location-default'), style: N11Text.caption),
            ),
          if (_open) ShipLocationExplainer(view: widget.view),
        ],
      );
}

class _HomeMap extends StatefulWidget {
  const _HomeMap(
      {required this.height,
      this.position,
      this.topInset = 0,
      this.radiusExempt = false});
  final double height;
  final bool radiusExempt;

  /// Space kept free at the top for the location label laid over the map.
  final double topInset;
  final Map<String, dynamic>? position;
  @override
  State<_HomeMap> createState() => _HomeMapState();
}

class _HomeMapState extends State<_HomeMap> {
  String? _error;
  bool _ready = false;
  int _generation = 0;
  int _centerRequest = 0;
  Timer? _timeout;

  @override
  void initState() {
    super.initState();
    _wait();
  }

  void _wait() {
    _timeout?.cancel();
    if (kM14MapEnabled) {
      _timeout = Timer(
        const Duration(seconds: 30),
        () => _failed(
          'Bản đồ Cao Bằng chưa sẵn sàng. Thử lại hoặc cập nhật ứng dụng có gói bản đồ.',
        ),
      );
    }
  }

  void _failed(String message) {
    if (!mounted) return;
    _timeout?.cancel();
    setState(() => _error = message);
  }

  @override
  void dispose() {
    _timeout?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final String? unavailable = !kM14MapEnabled
        ? 'Bản cài này chưa bật gói bản đồ Cao Bằng. Cập nhật ứng dụng có bản đồ offline.'
        : _error;
    if (unavailable != null) {
      return Padding(
        padding: EdgeInsets.fromLTRB(16, 8 + widget.topInset, 16, 8),
        child: N11Card(
          key: const Key('home-map-unavailable'),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              Text(unavailable, style: N11Text.caption),
              if (kM14MapEnabled)
                TextButton.icon(
                  onPressed: () {
                    setState(() {
                      _error = null;
                      _ready = false;
                      _generation++;
                    });
                    _wait();
                  },
                  icon: const Icon(Icons.refresh),
                  label: const Text('Thử lại bản đồ'),
                ),
            ],
          ),
        ),
      );
    }
    // A position the ring cannot honestly be drawn around ((0,0), NaN, out of range) is treated as no position at all.
    final Map<String, dynamic>? position =
        shipRadiusCentreUsable(widget.position) ? widget.position : null;
    return Semantics(
      container: true,
      explicitChildNodes: true,
      liveRegion: _ready,
      label: _ready
          ? 'Bản đồ offline Cao Bằng đã hiển thị'
          : 'Đang mở bản đồ offline Cao Bằng',
      child: SizedBox(
        height: widget.height,
        child: Stack(
          fit: StackFit.expand,
          children: <Widget>[
            M14OfflineMap(
              key: ValueKey<int>(_generation),
              centerRequest: _centerRequest,
              pins: <Map<String, dynamic>>[
                if (position != null)
                  <String, dynamic>{
                    'lat': position['lat'],
                    'lon': position['lon'],
                    'label': 'Vị trí của bạn',
                    'color': 0xFF1976D2,
                  },
              ],
              radiusCircle: position == null
                  ? null
                  : <String, dynamic>{
                      'lat': position['lat'],
                      'lon': position['lon'],
                      'radius_m': kShipSearchRadiusM,
                      'color': kShipRadiusBorderColor,
                      // No tint inside; outside is greyed (not for an exempt account, whose ring is only a reference).
                      if (!widget.radiusExempt)
                        'outside_color': kShipRadiusOutsideColor,
                    },
              onReady: () {
                _timeout?.cancel();
                if (mounted) setState(() => _ready = true);
              },
              onError: _failed,
            ),
            if (!_ready) const Center(child: Text('Đang mở bản đồ Cao Bằng…')),
            Positioned(
              right: 12,
              bottom: 28,
              child: IconButton.filledTonal(
                key: const Key('home-recenter'),
                tooltip: 'Về vị trí hiện tại',
                onPressed: _ready && position != null
                    ? () => setState(() => _centerRequest++)
                    : null,
                icon: const Icon(Icons.my_location),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// The online status block (#392): ONE round power button, the Online/Offline label with its colour dot, and the (i) for the detail. Warnings that
/// matter (GPS, background location, blocked) and a server refusal stay visible; the long explanation and the disclosure sit behind the (i).
class ShipActivityPanel extends StatefulWidget {
  const ShipActivityPanel({
    super.key,
    this.online,
    required this.reason,
    this.onToggle,
    this.footer,
    this.paused = false,
    this.busy = false,
    this.message,
    this.problem,
  });

  /// The switch ([online]) is on. Receiving orders also needs [paused] to be false: the server holds a current position.
  final bool? online;
  final String reason;
  final VoidCallback? onToggle;
  final Widget? footer;
  final bool paused;
  final bool busy;

  /// A plain sentence when the server refused turning on (never a code or an id).
  final String? message;

  /// The short instruction and button of a location problem; shown only when there is one.
  final Widget? problem;

  @override
  State<ShipActivityPanel> createState() => _ShipActivityPanelState();
}

class _ShipActivityPanelState extends State<ShipActivityPanel> {
  bool _showInfo = false;

  @override
  Widget build(BuildContext context) {
    final bool? online = widget.online;
    final bool receiving = online == true && !widget.paused;
    final String label = online == null
        ? 'Chưa xác định'
        : online
            ? 'Online'
            : 'Offline';
    final Color dot = online == null
        ? N11Colors.placeholder
        : receiving
            ? N11Colors.successInk
            : N11Colors.ink2;
    final String? sub = online == null
        ? 'Chưa có trạng thái hoạt động'
        : online && widget.paused
            ? 'Tạm dừng nhận đơn'
            : null;
    // 20/11 Owner update: the round button is about 56 dp (hit target >= 48), and the card is slimmer (vertical padding gap2, not gap4).
    return Container(
      key: const Key('home-activity-panel'),
      padding: const EdgeInsets.symmetric(
          horizontal: N11Space.gap4, vertical: N11Space.gap2),
      decoration: BoxDecoration(
        color: N11Colors.white,
        boxShadow: const <BoxShadow>[
          BoxShadow(
              color: Color(0x0A191919),
              offset: Offset(0, 4),
              blurRadius: 16)
        ],
        border: Border.all(color: N11Colors.line),
        borderRadius: BorderRadius.circular(kRadiusCard),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: <Widget>[
          Row(
            children: <Widget>[
              Semantics(
                // The one online control for TalkBack and the device smoke: it is a button, and only enabled when a tap would act.
                label: online == true ? 'Tắt online' : 'Bật online',
                button: true,
                enabled: online != null && !widget.busy && widget.onToggle != null,
                child: SizedBox(
                  width: kShipOnlineButtonSize,
                  height: kShipOnlineButtonSize,
                  child: FilledButton(
                    key: const Key('online-button'),
                    onPressed:
                        online == null || widget.busy ? null : widget.onToggle,
                    style: FilledButton.styleFrom(
                      shape: const CircleBorder(),
                      padding: EdgeInsets.zero,
                      minimumSize: const Size.square(kShipOnlineButtonSize),
                      backgroundColor:
                          receiving ? N11Colors.successInk : N11Colors.yellow,
                      foregroundColor:
                          receiving ? N11Colors.white : N11Colors.black,
                      disabledBackgroundColor: N11Colors.disabledBg,
                      disabledForegroundColor: N11Colors.disabledInk,
                    ),
                    child: widget.busy
                        ? const SizedBox(
                            width: 22,
                            height: 22,
                            child: CircularProgressIndicator(strokeWidth: 2.5),
                          )
                        : const Icon(Icons.power_settings_new, size: 28),
                  ),
                ),
              ),
              const SizedBox(width: N11Space.gap3),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: <Widget>[
                    Row(
                      children: <Widget>[
                        Container(
                          width: 10,
                          height: 10,
                          decoration:
                              BoxDecoration(color: dot, shape: BoxShape.circle),
                        ),
                        const SizedBox(width: 8),
                        Flexible(
                          child: Text(
                            label,
                            key: const Key('home-activity-status'),
                            style: N11Text.h2,
                          ),
                        ),
                      ],
                    ),
                    if (sub != null)
                      Padding(
                        padding: const EdgeInsets.only(top: 4),
                        child: Text(sub,
                            key: const Key('home-activity-sub'),
                            style: N11Text.caption),
                      ),
                    // Badge while the server does not yet allow turning online (the button is disabled): visible, not hidden behind the (i).
                    if (widget.onToggle == null && online != null)
                      Padding(
                        padding: const EdgeInsets.only(top: 6),
                        child: Container(
                          key: const Key('home-status-badge'),
                          padding: const EdgeInsets.symmetric(
                              horizontal: 10, vertical: 4),
                          decoration: BoxDecoration(
                            color: N11Colors.yellowSoft,
                            borderRadius: BorderRadius.circular(kRadiusPill),
                          ),
                          child: const Text('Chưa đủ điều kiện',
                              style: N11Text.caption, softWrap: true),
                        ),
                      ),
                  ],
                ),
              ),
              IconButton(
                key: const Key('home-status-info'),
                tooltip: 'Chi tiết trạng thái',
                onPressed: () => setState(() => _showInfo = !_showInfo),
                icon: Icon(_showInfo ? Icons.info : Icons.info_outline,
                    color: N11Colors.ink2),
              ),
            ],
          ),
          if (widget.problem != null)
            Padding(
                padding: const EdgeInsets.only(top: N11Space.gap2),
                child: widget.problem!),
          if (widget.message != null)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text(
                widget.message!,
                key: const Key('home-online-message'),
                style: N11Text.captionInk2,
              ),
            ),
          if (_showInfo) ...<Widget>[
            const SizedBox(height: N11Space.gap2),
            Text(
              widget.reason,
              key: const Key('home-online-reason'),
              style: N11Text.caption,
            ),
            if (online == false)
              const Padding(
                padding: EdgeInsets.only(top: 8),
                child: Text(
                  'Bật online sẽ chia sẻ vị trí của bạn khoảng 1 phút một lần, kể cả khi khóa màn hình, để nhận đơn gần bạn và cho quán biết bạn đang tới. Tắt online để ngừng nhận đơn mới.',
                  key: Key('home-online-disclosure'),
                  style: N11Text.caption,
                ),
              ),
          ],
          if (widget.footer != null)
            Padding(
                padding: const EdgeInsets.only(top: 8), child: widget.footer),
        ],
      ),
    );
  }
}
