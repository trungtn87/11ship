import 'dart:async';

import 'package:flutter/material.dart';

import '../account/api_client.dart';
import '../features.dart';
import '../tokens.dart';
import '../wallet/wallet_models.dart';
import '../widgets/components.dart';
import 'm07_models.dart';
import 'm07_source.dart';

typedef M07FeedbackSlot = Widget Function(BuildContext context, DeliveryView delivery);

const String kM07SampleLabel = 'Dữ liệu minh họa';
const String kFeeUnknown = 'Chưa xác định phí';

class M07SampleBanner extends StatelessWidget {
  const M07SampleBanner({super.key});

  @override
  Widget build(BuildContext context) => const N11Banner(
        key: Key('m07-sample-banner'),
        kind: BannerKind.warn,
        title: kM07SampleLabel,
        text: 'Chỉ để xem giao diện. Không có đơn nào được tạo hay nhận.',
        icon: Icons.visibility_outlined,
      );
}

String m07Vnd(int? amount) => amount == null ? kFeeUnknown : formatWalletVnd(amount);

String m07Hm(DateTime t) {
  final DateTime local = t.toLocal();
  return '${local.hour.toString().padLeft(2, '0')}:${local.minute.toString().padLeft(2, '0')}';
}

String m07Km(int? meters) {
  if (meters == null) {
    return 'Chưa rõ';
  }
  final String v = (meters / 1000).toStringAsFixed(1).replaceAll('.', ',');
  return '${v.endsWith(',0') ? v.substring(0, v.length - 2) : v} km';
}

String m07Countdown(Duration d) {
  final int total = d.inSeconds < 0 ? 0 : d.inSeconds;
  return '${(total ~/ 60).toString().padLeft(2, '0')}:${(total % 60).toString().padLeft(2, '0')}';
}

String m07Ago(int seconds) {
  if (seconds < 60) {
    return 'vừa xong';
  }
  if (seconds < 3600) {
    return '${seconds ~/ 60} phút trước';
  }
  return '${seconds ~/ 3600} giờ trước';
}

String m07NewKey() => newIdempotencyKey();

({String label, ChipKind kind}) m07StateChip(DeliveryState state) => switch (state) {
      DeliveryState.waitingDriver => (label: state.label, kind: ChipKind.warn),
      DeliveryState.accepted || DeliveryState.locationConfirmed => (label: state.label, kind: ChipKind.info),
      DeliveryState.pickedUp || DeliveryState.delivering => (label: state.label, kind: ChipKind.yellow),
      DeliveryState.completed => (label: state.label, kind: ChipKind.ok),
      DeliveryState.failed => (label: state.label, kind: ChipKind.bad),
      DeliveryState.cancelledByMerchant || DeliveryState.cancelledBySystem => (label: state.label, kind: ChipKind.neutral),
      DeliveryState.searchStopped => (label: state.label, kind: ChipKind.warn),
    };

bool m07NeedsAttention(DeliveryView d) =>
    d.state == DeliveryState.searchStopped ||
    (d.fee.agreement?.state == 'COUNTERED' && d.state.isActive) ||
    (d.fee.negotiation != null && d.state.isActive) ||
    (d.fee.status == 'AWAITING_CUSTOMER' && d.state.isActive) ||
    (d.incident?.isOpen ?? false);

class M07Fetcher<T> extends ChangeNotifier {
  M07Fetcher(this._load, {Duration? refreshEvery}) {
    unawaited(reload());
    if (refreshEvery != null) {
      _timer = Timer.periodic(refreshEvery, (Timer _) {
        if (!_inFlight) {
          unawaited(reload(quiet: true));
        }
      });
    }
  }

  final Future<T> Function() _load;
  T? value;
  M07Failure? failure;
  DateTime? loadedAt;
  bool loading = true;
  Timer? _timer;
  bool _disposed = false;

  bool _inFlight = false;
  bool _queued = false;
  Completer<void>? _queuedDone;

  Future<void> reload({bool quiet = false}) async {
    if (_disposed) {
      return;
    }
    if (_inFlight) {
      _queued = true;
      return (_queuedDone ??= Completer<void>()).future;
    }
    _inFlight = true;
    if (!quiet && !_disposed) {
      loading = true;
      notifyListeners();
    }
    try {
      final T next = await _load().whenComplete(() => _inFlight = false);
      if (_disposed) {
        return;
      }
      value = next;
      failure = null;
      loadedAt = DateTime.now();
    } on M07Failure catch (error) {
      if (_disposed) {
        return;
      }
      failure = error;
    } on Object {
      if (_disposed) {
        return;
      }
      failure = const M07Failure(M07FailureKind.server);
    }
    _inFlight = false;
    loading = false;
    notifyListeners();
    if (_queued && !_disposed) {
      _queued = false;
      final Completer<void>? done = _queuedDone;
      _queuedDone = null;
      try {
        await reload(quiet: true);
      } finally {
        if (done != null && !done.isCompleted) {
          done.complete();
        }
      }
    }
  }

  @override
  void dispose() {
    _disposed = true;
    _timer?.cancel();
    final Completer<void>? waiting = _queuedDone;
    _queuedDone = null;
    if (waiting != null && !waiting.isCompleted) {
      waiting.complete();
    }
    super.dispose();
  }
}

Widget m07Fetched<T>(BuildContext context, M07Fetcher<T> f, String keyPrefix, Widget Function(T value) onValue) {
  final T? value = f.value;
  final M07Failure? failure = f.failure;
  if (value == null) {
    if (failure != null) {
      return M07FailureBanner(key: Key('$keyPrefix-failed'), failure: failure, onRetry: f.reload);
    }
    return Padding(key: Key('$keyPrefix-loading'), padding: const EdgeInsets.all(N11Space.gap8), child: const Center(child: CircularProgressIndicator()));
  }
  final Widget body = onValue(value);
  if (failure == null && !f.loading) {
    return body;
  }
  return Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: <Widget>[
      if (failure != null)
        Padding(
          padding: const EdgeInsets.only(bottom: N11Space.gap3),
          child: N11Banner(
            key: Key('$keyPrefix-stale'),
            kind: BannerKind.warn,
            title: failure.kind == M07FailureKind.offline ? 'Mất kết nối' : 'Chưa cập nhật được',
            text: 'Đang hiển thị dữ liệu lúc ${m07Hm(f.loadedAt ?? DateTime.now())}. ${failure.message}',
            icon: Icons.cloud_off_outlined,
            trailing: N11Button(key: Key('$keyPrefix-stale-retry'), label: 'Thử lại', compact: true, onPressed: () => unawaited(f.reload())),
          ),
        ),
      if (f.loading && failure == null) const Padding(padding: EdgeInsets.only(bottom: N11Space.gap3), child: LinearProgressIndicator()),
      body,
    ],
  );
}

class M07Loader<T> extends StatefulWidget {
  const M07Loader({super.key, required this.load, required this.builder, required this.keyPrefix, this.refreshEvery, this.isEmpty, this.emptyIcon = Icons.inbox_outlined, this.emptyTitle = 'Chưa có dữ liệu', this.emptyText = ''});

  final Future<T> Function() load;
  final Widget Function(BuildContext context, T value, Future<void> Function() reload) builder;
  final String keyPrefix;
  final Duration? refreshEvery;
  final bool Function(T value)? isEmpty;
  final IconData emptyIcon;
  final String emptyTitle;
  final String emptyText;

  @override
  State<M07Loader<T>> createState() => _M07LoaderState<T>();
}

class _M07LoaderState<T> extends State<M07Loader<T>> {
  late final M07Fetcher<T> _fetcher = M07Fetcher<T>(widget.load, refreshEvery: widget.refreshEvery)..addListener(_changed);

  void _changed() {
    if (mounted) {
      setState(() {});
    }
  }

  @override
  void dispose() {
    _fetcher.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return m07Fetched<T>(
      context,
      _fetcher,
      widget.keyPrefix,
      (T value) => (widget.isEmpty?.call(value) ?? false)
          ? EmptyState(key: Key('${widget.keyPrefix}-empty'), icon: widget.emptyIcon, title: widget.emptyTitle, text: widget.emptyText)
          : widget.builder(context, value, _fetcher.reload),
    );
  }
}

class M07PageParts {
  const M07PageParts(this.body, {this.bottom});

  final List<Widget> body;
  final Widget? bottom;
}

class M07DetailPage<T> extends StatefulWidget {
  const M07DetailPage({super.key, required this.title, required this.sample, required this.keyPrefix, required this.load, required this.builder, this.refreshEvery = const Duration(seconds: 10)});

  final String title;
  final bool sample;
  final String keyPrefix;
  final Future<T> Function() load;
  final M07PageParts Function(BuildContext context, T value, Future<void> Function() reload) builder;
  final Duration? refreshEvery;

  @override
  State<M07DetailPage<T>> createState() => M07DetailPageState<T>();
}

class M07DetailPageState<T> extends State<M07DetailPage<T>> {
  late final M07Fetcher<T> fetcher = M07Fetcher<T>(widget.load, refreshEvery: widget.refreshEvery)..addListener(_changed);

  void _changed() {
    if (mounted) {
      setState(() {});
    }
  }

  @override
  void dispose() {
    fetcher.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final T? value = fetcher.value;
    final M07PageParts? parts = value == null ? null : widget.builder(context, value, fetcher.reload);
    return m07Page(
      widget.title,
      widget.sample,
      <Widget>[
        m07Fetched<T>(
          context,
          fetcher,
          widget.keyPrefix,
          (T v) => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: <Widget>[for (final Widget w in parts!.body) Padding(padding: const EdgeInsets.only(bottom: N11Space.gap3), child: w)]),
        ),
      ],
      bottom: parts?.bottom,
    );
  }
}

class M07FailureBanner extends StatelessWidget {
  const M07FailureBanner({super.key, required this.failure, this.onRetry});

  final M07Failure failure;
  final Future<void> Function()? onRetry;

  @override
  Widget build(BuildContext context) {
    final bool offline = failure.kind == M07FailureKind.offline;
    return N11Banner(
      kind: failure.kind == M07FailureKind.notReady ? BannerKind.warn : BannerKind.error,
      title: offline ? 'Mất kết nối' : (failure.kind == M07FailureKind.conflict ? 'Dữ liệu đã thay đổi' : 'Chưa hoàn tất'),
      text: failure.code == 'SHOP_WALLET_DEBT_BLOCKED' && isWired(FeatureId.wallet, context)
          ? '${failure.message} Mở Phí dịch vụ để xem nợ và nạp thêm tiền.'
          : failure.message,
      icon: offline ? Icons.cloud_off_outlined : Icons.error_outline,
      trailing: onRetry == null || failure.kind == M07FailureKind.notReady || failure.kind == M07FailureKind.sessionEnded
          ? null
          : N11Button(key: const Key('m07-retry'), label: failure.kind == M07FailureKind.conflict ? 'Tải lại' : 'Thử lại', compact: true, onPressed: () => unawaited(onRetry!())),
    );
  }
}

mixin M07Actions<T extends StatefulWidget> on State<T> {
  bool busy = false;
  M07Failure? actionFailure;
  final Map<String, String> _keys = <String, String>{};

  String keyFor(String intent) => _keys.putIfAbsent(intent, m07NewKey);

  void forgetKey(String intent) => _keys.remove(intent);

  Future<bool> act(String intent, Future<void> Function(String key) body, {Future<void> Function()? onConflict}) async {
    if (busy) {
      return false;
    }
    setState(() {
      busy = true;
      actionFailure = null;
    });
    try {
      await body(keyFor(intent));
      _keys.remove(intent);
      if (mounted) {
        setState(() => busy = false);
      }
      return true;
    } on M07Failure catch (failure) {
      if (failure.kind != M07FailureKind.offline) {
        _keys.remove(intent);
      }
      if (mounted) {
        setState(() {
          busy = false;
          actionFailure = failure;
        });
      }
      if (failure.kind == M07FailureKind.conflict && onConflict != null) {
        await onConflict();
      }
      return false;
    } on Object {
      if (mounted) {
        setState(() {
          busy = false;
          actionFailure = const M07Failure(M07FailureKind.server);
        });
      }
      return false;
    }
  }

  Widget actionBanner() => actionFailure == null ? const SizedBox.shrink() : M07FailureBanner(key: const Key('m07-action-failed'), failure: actionFailure!);
}

Future<String?> showReasonDialog(
  BuildContext context, {
  required String title,
  required String explanation,
  required String confirmLabel,
  String reasonLabel = 'Lý do',
  bool danger = true,
}) {
  return showDialog<String>(
    context: context,
    builder: (BuildContext dialogContext) => _ReasonDialog(title: title, explanation: explanation, confirmLabel: confirmLabel, reasonLabel: reasonLabel, danger: danger),
  );
}

class _ReasonDialog extends StatefulWidget {
  const _ReasonDialog({required this.title, required this.explanation, required this.confirmLabel, required this.reasonLabel, required this.danger});

  final String title;
  final String explanation;
  final String confirmLabel;
  final String reasonLabel;
  final bool danger;

  @override
  State<_ReasonDialog> createState() => _ReasonDialogState();
}

class _ReasonDialogState extends State<_ReasonDialog> {
  final TextEditingController _reason = TextEditingController();
  final GlobalKey<FormState> _form = GlobalKey<FormState>();

  @override
  void dispose() {
    _reason.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final bool ready = _reason.text.trim().isNotEmpty;
    return Form(key: _form, child: AlertDialog(
      key: const Key('m07-reason-dialog'),
      title: Text(widget.title, style: N11Text.h2),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            Text(widget.explanation, style: N11Text.lead),
            const SizedBox(height: N11Space.gap3),
            N11Field(requiredInput: true, fieldKey: const Key('m07-reason-field'), label: widget.reasonLabel, controller: _reason, maxLength: 200, onChanged: () => setState(() {})),
          ],
        ),
      ),
      actions: <Widget>[
        TextButton(key: const Key('m07-reason-back'), onPressed: () => Navigator.of(context).pop(), child: const Text('Quay lại')),
        TextButton(
          key: const Key('m07-reason-confirm'),
          onPressed: () { if (_form.currentState!.validate()) Navigator.of(context).pop(_reason.text.trim()); },
          child: Text(widget.confirmLabel, style: TextStyle(fontWeight: FontWeight.w700, color: ready ? (widget.danger ? N11Colors.error : N11Colors.black) : N11Colors.ink3)),
        ),
      ],
    ));
  }
}

Future<bool> showConfirmDialog(BuildContext context, {required String title, required Widget content, required String confirmLabel}) async {
  final bool? yes = await showDialog<bool>(
    context: context,
    builder: (BuildContext dialogContext) => AlertDialog(
      key: const Key('m07-confirm-dialog'),
      title: Text(title, style: N11Text.h2),
      content: SingleChildScrollView(child: content),
      actions: <Widget>[
        TextButton(key: const Key('m07-confirm-back'), onPressed: () => Navigator.of(dialogContext).pop(false), child: const Text('Quay lại')),
        TextButton(key: const Key('m07-confirm-yes'), onPressed: () => Navigator.of(dialogContext).pop(true), child: Text(confirmLabel, style: const TextStyle(fontWeight: FontWeight.w700))),
      ],
    ),
  );
  return yes ?? false;
}

class KeyValueRows extends StatelessWidget {
  const KeyValueRows(this.rows, {super.key, this.valueKeys = const <String, Key>{}, this.responsive = false});

  final List<(String, String)> rows;
  final Map<String, Key> valueKeys;
  final bool responsive;

  Widget _line(BuildContext context, String label, String value) {
    final Widget caption = Text(label, style: N11Text.caption);
    final Widget amount = Text(value, key: valueKeys[label], textAlign: TextAlign.right, style: N11Text.bodyStrong);
    final Widget row = Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: <Widget>[
        Expanded(flex: 4, child: caption),
        Expanded(flex: 6, child: amount),
      ],
    );
    if (!responsive) return row;
    return LayoutBuilder(
      builder: (BuildContext context, BoxConstraints constraints) {
        if (constraints.maxWidth < 280 || MediaQuery.textScalerOf(context).scale(16) > 21) {
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: <Widget>[
              caption,
              const SizedBox(height: N11Space.gap1),
              amount,
            ],
          );
        }
        return row;
      },
    );
  }

  @override
  Widget build(BuildContext context) => Column(
    children: <Widget>[
      for (final (String label, String value) in rows)
        Padding(
          padding: const EdgeInsets.symmetric(vertical: N11Space.gap1),
          child: _line(context, label, value),
        ),
    ],
  );
}

class SearchTimerCard extends StatefulWidget {
  const SearchTimerCard({super.key, required this.search});

  final SearchView search;

  @override
  State<SearchTimerCard> createState() => _SearchTimerCardState();
}

class _SearchTimerCardState extends State<SearchTimerCard> {
  Timer? _tick;
  late DateTime _shownAt;

  @override
  void initState() {
    super.initState();
    _shownAt = DateTime.now();
    _tick = Timer.periodic(const Duration(seconds: 1), (Timer _) {
      if (mounted) {
        setState(() {});
      }
    });
  }

  @override
  void didUpdateWidget(SearchTimerCard oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.search.serverNow != widget.search.serverNow) {
      _shownAt = DateTime.now();
    }
  }

  @override
  void dispose() {
    _tick?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final DateTime now = widget.search.serverNow.add(DateTime.now().difference(_shownAt));
    final Duration remaining = widget.search.expiresAt.difference(now);
    final int elapsed = now.difference(widget.search.startedAt).inMinutes;
    return N11Card(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          const Text('Thời gian tìm shipper', style: N11Text.label),
          const SizedBox(height: N11Space.gap2),
          Text(m07Countdown(remaining), key: const Key('m07-countdown'), style: N11Text.title),
          const SizedBox(height: N11Space.gap2),
          Text('Đã tìm $elapsed phút · tự ngừng tìm sau 30 phút', style: N11Text.caption),
          const SizedBox(height: N11Space.gap3),
          Wrap(
            spacing: N11Space.gap2,
            runSpacing: N11Space.gap2,
            children: <Widget>[
              for (final int mark in <int>[5, 15, 30]) N11Chip('$mark phút', kind: elapsed >= mark ? ChipKind.warn : ChipKind.neutral),
            ],
          ),
        ],
      ),
    );
  }
}

class M07MapPin {
  const M07MapPin({required this.lat, required this.lng, required this.label, this.color = 0xFFD8AD18});

  final double lat;
  final double lng;
  final String label;
  final int color;
}

typedef M07MapBuilder = Widget Function(BuildContext context, List<M07MapPin> pins, [List<List<double>> route]);

typedef M07PinPickerBuilder = Widget Function(BuildContext context, {required void Function(double lat, double lng) onPick, double? lat, double? lng, String? label});

({String label, ChipKind kind}) _freshnessChip(Freshness f) => switch (f) {
      Freshness.live => (label: 'Trực tiếp', kind: ChipKind.ok),
      Freshness.stale => (label: 'Vị trí cũ', kind: ChipKind.warn),
      Freshness.lost => (label: 'Mất kết nối vị trí', kind: ChipKind.bad),
    };

class LocationCard extends StatelessWidget {
  const LocationCard({super.key, required this.location, this.mapBuilder, this.pins = const <M07MapPin>[], this.who = 'Shipper', this.route = const <List<double>>[]});

  final LocationView? location;
  final M07MapBuilder? mapBuilder;
  final List<M07MapPin> pins;
  final String who;

  final List<List<double>> route;

  @override
  Widget build(BuildContext context) {
    final LocationView? loc = location;
    if (loc == null) {
      return const N11Card(
        key: Key('m07-location-none'),
        child: ReasonNote('Chưa có vị trí của shipper. Vị trí chỉ hiện khi shipper đang giữ đơn và đã chia sẻ vị trí.'),
      );
    }
    final ({String label, ChipKind kind}) chip = _freshnessChip(loc.freshness);
    final List<M07MapPin> all = <M07MapPin>[M07MapPin(lat: loc.lat, lng: loc.lng, label: who, color: 0xFF2A2A2E), ...pins];
    return N11Card(
      key: const Key('m07-location-card'),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          Row(
            children: <Widget>[
              Expanded(child: Text('Vị trí $who', style: N11Text.label)),
              N11Chip(chip.label, kind: chip.kind),
            ],
          ),
          const SizedBox(height: N11Space.gap2),
          if (mapBuilder != null) SizedBox(height: 200, child: ClipRRect(borderRadius: BorderRadius.circular(kRadiusControl), child: mapBuilder!(context, all, route)))
          else Text('${loc.lat.toStringAsFixed(5)}, ${loc.lng.toStringAsFixed(5)}', style: N11Text.body),
          const SizedBox(height: N11Space.gap2),
          Text('Cập nhật lúc ${m07Hm(loc.recordedAt)} · ${m07Ago(loc.ageSeconds)}', key: const Key('m07-location-time'), style: N11Text.caption),
          if (loc.freshness != Freshness.live) ReasonNote(loc.freshness == Freshness.lost ? 'Đã lâu không nhận được vị trí. Đây không phải vị trí trực tiếp.' : 'Vị trí đã cũ. Có thể shipper đã di chuyển.'),
        ],
      ),
    );
  }
}

class MoneySummary extends StatelessWidget {
  const MoneySummary({super.key, required this.goods, required this.fee});

  final GoodsView goods;
  final FeeView fee;

  @override
  Widget build(BuildContext context) {
    return N11Card(
      key: const Key('m07-money'),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          const Text('Tiền hàng và phí giao', style: N11Text.label),
          KeyValueRows(<(String, String)>[
            if (goods.valueVnd > 0 || (goods.codVnd ?? 0) == 0) ('Giá trị hàng', m07Vnd(goods.valueVnd)),
            if (goods.advanceVnd != null) ('Ứng cho người bán khi lấy', m07Vnd(goods.advanceVnd!)),
            if ((goods.codVnd ?? 0) > 0) ('Thu hộ (COD)', m07Vnd(goods.codVnd!)),
            ('Phí giao', fee.amountVnd == null ? kFeeUnknown : m07Vnd(fee.amountVnd)),
            if (fee.estimated) ('Cách tính phí', 'Ước tính theo mốc, không phải quãng đường đo trên bản đồ'),
            ('Người trả phí', fee.payerText),
            if (goods.recipientPaysVnd != null) ('Tổng cần thu', m07Vnd(goods.recipientPaysVnd!)),
          ]),
        ],
      ),
    );
  }
}

Widget m07Page(String title, bool sample, List<Widget> children, {Widget? bottom}) => _M07Scaffold(title: title, sample: sample, bottom: bottom, children: children);

class _M07Scaffold extends StatelessWidget {
  const _M07Scaffold({required this.title, required this.sample, required this.children, this.bottom});

  final String title;
  final bool sample;
  final List<Widget> children;
  final Widget? bottom;

  @override
  Widget build(BuildContext context) {
    final bool hasGradient = N11PageBackground.maybeOf(context) != null;
    return Form(child: N11PageBackdrop(
      child: Scaffold(
        backgroundColor: hasGradient ? Colors.transparent : N11Colors.bg,
        resizeToAvoidBottomInset: true,
        body: SafeArea(
          child: Column(
            children: <Widget>[
              N11AppBar(title: title, onBack: () => Navigator.of(context).maybePop()),
              Expanded(
                child: SingleChildScrollView(
                  padding: const EdgeInsets.fromLTRB(N11Space.pad, N11Space.gap4, N11Space.pad, N11Space.gap6),
                  child: vstack(<Widget>[if (sample) const M07SampleBanner(), ...children]),
                ),
              ),
              if (bottom != null)
                Container(
                  padding: const EdgeInsets.fromLTRB(N11Space.pad, N11Space.gap3, N11Space.pad, N11Space.gap3),
                  decoration: const BoxDecoration(color: N11Colors.white, border: Border(top: BorderSide(color: N11Colors.line))),
                  child: bottom,
                ),
            ],
          ),
        ),
      ),
    ));
  }
}

class DangerButton extends StatelessWidget {
  const DangerButton({super.key, required this.label, required this.onPressed, this.outlined = true});

  final String label;
  final VoidCallback? onPressed;
  final bool outlined;

  @override
  Widget build(BuildContext context) {
    if (!outlined) {
      return TextButton.icon(
        onPressed: onPressed,
        style: TextButton.styleFrom(
          foregroundColor: N11Colors.error,
          backgroundColor: N11Colors.errorSoft,
          disabledBackgroundColor: N11Colors.disabledBg,
          disabledForegroundColor: N11Colors.disabledInk,
          minimumSize: const Size(kTapMin, kControlHeight),
          padding: const EdgeInsets.symmetric(horizontal: N11Space.gap4, vertical: N11Space.gap3),
          textStyle: N11Text.bodyStrong,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(kRadiusControl)),
        ),
        icon: const Icon(Icons.close, size: 18),
        label: Text(label, textAlign: TextAlign.center),
      );
    }
    return SizedBox(
      height: kControlHeight,
      child: OutlinedButton(
        onPressed: onPressed,
        style: OutlinedButton.styleFrom(
          side: BorderSide(color: onPressed == null ? N11Colors.line : N11Colors.error, width: 1.5),
          foregroundColor: N11Colors.error,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(kRadiusControl)),
        ),
        child: Text(label, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
      ),
    );
  }
}
