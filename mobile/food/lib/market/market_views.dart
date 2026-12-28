import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:n11_shared/n11_shared.dart';

import '../food_m14.dart';
import '../image_picker_adapter.dart';
import 'market_api.dart';

part 'market_purchase.dart';
part 'market_sell.dart';
part 'market_orders.dart';

const _categories = {
  'all': 'Tất cả',
  'produce': 'Rau quả',
  'food': 'Thực phẩm',
  'household': 'Gia dụng'
};
const _icons = {
  'all': Icons.grid_view_rounded,
  'produce': Icons.eco_outlined,
  'food': Icons.egg_alt_outlined,
  'household': Icons.chair_outlined
};
const _title = TextStyle(fontSize: 20, fontWeight: FontWeight.w800);
const _price = TextStyle(
    fontSize: 17, color: N11Colors.homeLocateInk, fontWeight: FontWeight.w800);
const _small = TextStyle(fontSize: 13, color: N11Colors.ink2);
const _gap = SizedBox(height: 12);
String _money(int n) =>
    '${n.toString().replaceAllMapped(RegExp(r"(\d)(?=(\d{3})+$)"), (m) => "${m[1]}.")}đ';
String _when(dynamic value) {
  final t = DateTime.parse(value as String).toLocal();
  String z(int n) => n.toString().padLeft(2, '0');
  return '${z(t.hour)}:${z(t.minute)} · ${z(t.day)}/${z(t.month)}/${t.year}';
}

String _remaining(MarketData p) {
  final diff = DateTime.parse(p['expires_at'])
      .difference(DateTime.parse(p['server_time']));
  if (!diff.isNegative && diff.inSeconds > 0) {
    if (diff.inDays > 0) {
      return 'Tin còn ${diff.inDays} ngày ${diff.inHours % 24} giờ';
    }
    if (diff.inHours > 0) {
      return 'Tin còn ${diff.inHours} giờ ${diff.inMinutes % 60} phút';
    }
    return 'Tin còn ${diff.inMinutes + 1} phút';
  }
  return 'Hết hạn';
}

Widget _panel(List<Widget> children) => Container(
    margin: const EdgeInsets.only(bottom: 12),
    padding: const EdgeInsets.all(14),
    decoration: BoxDecoration(
        color: Colors.white,
        border: Border.all(color: N11Colors.line),
        borderRadius: BorderRadius.circular(17)),
    child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch, children: children));
Widget _photo(MarketApi api, MarketData p) {
  final placeholder = ColoredBox(
      color: N11Colors.yellowFaint,
      child: Center(
          child: Icon(_icons[p['category']],
              size: 40, color: N11Colors.homeLocateInk)));
  if (api.session.apiBaseUrl == null) return placeholder;
  return Image.network(api.photo(p['id']),
      fit: BoxFit.cover,
      cacheWidth: 640,
      excludeFromSemantics: true,
      errorBuilder: (context, error, stack) => placeholder);
}

void _toast(BuildContext context, String message) {
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(message)));
}

String _error(Object error) => error is MarketFailure
    ? error.toString()
    : 'Chưa kết nối được. Vui lòng thử lại.';
Future<bool> _confirm(
        BuildContext context, String title, String text, String action) async =>
    await showDialog<bool>(
        context: context,
        builder: (c) =>
            AlertDialog(title: Text(title), content: Text(text), actions: [
              TextButton(
                  onPressed: () => Navigator.pop(c, false),
                  child: const Text('Quay lại')),
              FilledButton(
                  onPressed: () => Navigator.pop(c, true), child: Text(action)),
            ])) ??
    false;
Future<bool> _login(BuildContext context, MarketApi api) async {
  if (!api.signed) {
    await Navigator.of(context).push(n11Route(LoginScreen(
        session: api.session,
        brand: foodBrand,
        reset: api.flows.reset,
        shop: api.flows.shop)));
  }
  return api.signed;
}

Widget _options(List<String> labels, int selected, ValueChanged<int> change) =>
    Container(
        padding: const EdgeInsets.all(4),
        decoration: BoxDecoration(
            color: Colors.white,
            borderRadius: BorderRadius.circular(17),
            border: Border.all(color: N11Colors.line)),
        child: Row(
            children: List.generate(
                labels.length,
                (index) => Expanded(
                    child: Semantics(
                        selected: index == selected,
                        child: TextButton(
                            style: TextButton.styleFrom(
                                backgroundColor: index == selected
                                    ? N11Colors.yellow
                                    : Colors.transparent,
                                foregroundColor: N11Colors.black,
                                minimumSize: const Size(0, 44),
                                shape: RoundedRectangleBorder(
                                    borderRadius: BorderRadius.circular(13))),
                            onPressed: () => change(index),
                            child: Text(labels[index],
                                style: const TextStyle(
                                    fontWeight: FontWeight.w800))))))));

class MarketHome extends StatefulWidget {
  const MarketHome(
      {super.key, required this.gate, required this.food, this.bell});
  final MarketGate gate;
  final Widget Function(Widget? mode) food;
  final Widget? bell;
  @override
  State<MarketHome> createState() => _MarketHomeState();
}

class _MarketHomeState extends State<MarketHome> {
  bool market = false, visited = false;
  @override
  void didUpdateWidget(MarketHome oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!widget.gate.enabled) {
      market = false;
      visited = false;
    }
  }

  Widget mode(int selected) => _options(['Đồ ăn', 'Chợ'], selected, (n) {
        setState(() {
          market = n == 1;
          visited = visited || market;
        });
        if (market) unawaited(widget.gate.refresh());
      });
  @override
  Widget build(BuildContext context) {
    return IndexedStack(index: market ? 1 : 0, children: [
      widget.food(widget.gate.enabled ? mode(0) : null),
      if (visited)
        TickerMode(
            enabled: market,
            child: _MarketFeed(
                key: ValueKey(widget.gate.api.session.identity?.userId),
                api: widget.gate.api,
                mode: mode(1),
                bell: widget.bell)),
    ]);
  }
}

class _MarketFeed extends StatefulWidget {
  const _MarketFeed(
      {super.key, required this.api, required this.mode, this.bell});
  final MarketApi api;
  final Widget mode;
  final Widget? bell;
  @override
  State<_MarketFeed> createState() => _MarketFeedState();
}

class _MarketFeedState extends State<_MarketFeed> {
  MarketApi get api => widget.api;
  final search = TextEditingController();
  String category = 'all', sort = 'near';
  String? selectedArea;
  bool saved = false, loading = false, more = false;
  int seq = 0, page = 0;
  String? problem;
  Timer? delay, refresh;
  List<MarketData> items = [];
  @override
  void initState() {
    super.initState();
    _load();
    refresh = Timer.periodic(const Duration(minutes: 1), (_) {
      if (TickerMode.valuesOf(context).enabled &&
          ModalRoute.of(context)?.isCurrent == true &&
          page == 0 &&
          !loading) {
        _load();
      }
    });
  }

  @override
  void dispose() {
    delay?.cancel();
    refresh?.cancel();
    search.dispose();
    super.dispose();
  }

  Future<void> _load({bool append = false}) async {
    final round = ++seq;
    final next = append ? page + 1 : 0;
    setState(() {
      loading = true;
      problem = null;
    });
    final point = api.flows.addresses?.defaultAddress;
    final area = selectedArea ?? api.flows.m02?.discovery.areaId;
    final query = Uri(queryParameters: {
      'category': category,
      'sort': sort,
      'q': search.text.trim(),
      'page': '$next',
      if (area != null && !saved) 'area_id': area,
      if (api.signed &&
          point != null &&
          point.latitude != null &&
          point.longitude != null)
        'address_id': point.id,
      if (saved) 'saved': '1',
    }).query;
    try {
      final result = await api.request(
          '${api.signed ? "browse" : "listings"}?$query',
          guest: !api.signed);
      if (!mounted || round != seq) return;
      final rows = (result['items'] as List).cast<MarketData>();
      setState(() {
        page = next;
        items = [if (append) ...items, ...rows];
        more = result['more'] == true;
      });
    } on Object catch (e) {
      if (mounted && round == seq) {
        setState(() {
          problem = _error(e);
          if (!append) items = [];
        });
      }
    } finally {
      if (mounted && round == seq) {
        setState(() {
          loading = false;
        });
      }
    }
  }

  Future<void> _open(Widget child, {bool login = false}) async {
    if (login && !await _login(context, api)) return;
    if (!mounted) return;
    await Navigator.of(context).push(n11Route(child));
    if (mounted) await _load();
  }

  Future<void> _favorite(MarketData p) async {
    if (!await _login(context, api) || !mounted) return;
    try {
      await api.request('listings/${p["id"]}',
          body: {
            'action': p['saved'] == true ? 'unsave' : 'save',
            'version': p['version']
          },
          key: newIdempotencyKey());
      if (mounted) await _load();
    } on Object catch (e) {
      if (mounted) _toast(context, _error(e));
    }
  }

  Widget _tile(MarketData p, double w) {
    final own = p['own'] == true;
    return SizedBox(
        width: w,
        child: Material(
            color: Colors.white,
            elevation: 1,
            shadowColor: Colors.black26,
            borderRadius: BorderRadius.circular(17),
            clipBehavior: Clip.antiAlias,
            child: InkWell(
                onTap: () => _open(
                    own ? MarketMine(api: api) : _Detail(api: api, item: p)),
                child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Stack(children: [
                        AspectRatio(aspectRatio: 1.4, child: _photo(api, p)),
                        if (!own)
                          Positioned(
                              right: 1,
                              top: 1,
                              child: IconButton(
                                  tooltip:
                                      p['saved'] == true ? 'Bỏ lưu' : 'Lưu tin',
                                  style: IconButton.styleFrom(
                                      backgroundColor: Colors.white),
                                  icon: Icon(
                                      p['saved'] == true
                                          ? Icons.favorite
                                          : Icons.favorite_border,
                                      color: p['saved'] == true
                                          ? Colors.red
                                          : N11Colors.black,
                                      size: 19),
                                  onPressed: () => _favorite(p))),
                        Positioned(
                            left: 6,
                            bottom: 6,
                            right: 6,
                            child: Align(
                                alignment: Alignment.centerLeft,
                                child: Container(
                                    padding: const EdgeInsets.symmetric(
                                        horizontal: 7, vertical: 4),
                                    decoration: BoxDecoration(
                                        color: Colors.black87,
                                        borderRadius: BorderRadius.circular(9)),
                                    child: Text(_remaining(p),
                                        style: const TextStyle(
                                            color: Colors.white,
                                            fontSize: 12))))),
                      ]),
                      Padding(
                          padding: const EdgeInsets.all(11),
                          child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(p['title'],
                                    maxLines: 2,
                                    overflow: TextOverflow.ellipsis,
                                    style: const TextStyle(
                                        fontWeight: FontWeight.w800,
                                        fontSize: 15)),
                                const SizedBox(height: 5),
                                Text.rich(TextSpan(
                                    text: _money(p['price']),
                                    style: _price,
                                    children: [
                                      TextSpan(
                                          text: ' / ${p["unit"]}',
                                          style: _small)
                                    ])),
                                const SizedBox(height: 5),
                                Text(
                                    own
                                        ? 'Tin của bạn'
                                        : '${p["seller_name"]} · ${p["approx_km"] == null ? p["area"] : p["approx_km"] == 0 ? "< 1 km" : "≈ ${p["approx_km"]} km"}',
                                    style: _small,
                                    maxLines: 2,
                                    overflow: TextOverflow.ellipsis),
                              ])),
                    ]))));
  }

  @override
  Widget build(BuildContext context) {
    final book = api.flows.addresses;
    final areas = api.flows.m02?.discovery.areas ?? const <AreaChoice>[];
    const sorting = {
      'near': 'Gần nhất',
      'price': 'Giá thấp trước',
      'expiry': 'Sắp hết hạn'
    };
    return SafeArea(
        bottom: false,
        child: RefreshIndicator(
            onRefresh: _load,
            child: ListView(
                key: const PageStorageKey('market-feed'),
                physics: const AlwaysScrollableScrollPhysics(),
                padding: const EdgeInsets.fromLTRB(16, 4, 16, 32),
                children: [
                  Row(children: [
                    Expanded(
                        child: TextButton.icon(
                            onPressed: book == null
                                ? null
                                : () => _open(
                                    AddressBookScreen(controller: book),
                                    login: true),
                            style: TextButton.styleFrom(
                                alignment: Alignment.centerLeft,
                                foregroundColor: N11Colors.black),
                            icon: const Icon(Icons.location_on,
                                color: N11Colors.homeLocateInk, size: 18),
                            label: Text(
                                'Giao đến · ${book?.defaultAddress?.addressText ?? api.flows.m02?.discovery.area?.name ?? "Chọn địa chỉ"}',
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis))),
                    if (widget.bell != null) widget.bell!,
                  ]),
                  widget.mode,
                  if (areas.length > 1 && !saved)
                    DropdownButton<String>(
                      isExpanded: true,
                      hint: const Text('Khu vực bán'),
                      value: selectedArea ?? api.flows.m02?.discovery.areaId,
                      items: [
                        for (final area in areas)
                          DropdownMenuItem(
                              value: area.id,
                              child: Text(area.name,
                                  overflow: TextOverflow.ellipsis))
                      ],
                      onChanged: (id) {
                        selectedArea = id;
                        _load();
                      },
                    ),
                  _gap,
                  Row(children: [
                    Expanded(
                        child: TextField(
                            controller: search,
                            maxLength: 60,
                            textInputAction: TextInputAction.search,
                            onSubmitted: (_) => _load(),
                            onChanged: (_) {
                              delay?.cancel();
                              delay = Timer(
                                  const Duration(milliseconds: 350), _load);
                            },
                            decoration: const InputDecoration(
                                counterText: '',
                                hintText: 'Tìm món đồ bạn cần',
                                prefixIcon: Icon(Icons.search),
                                filled: true,
                                fillColor: Colors.white))),
                    const SizedBox(width: 8),
                    PopupMenuButton<String>(
                        tooltip: 'Sắp xếp',
                        initialValue: sort,
                        icon: const Icon(Icons.tune),
                        onSelected: (v) {
                          sort = v;
                          _load();
                        },
                        itemBuilder: (_) => [
                              for (final s in sorting.entries)
                                PopupMenuItem(
                                    value: s.key, child: Text(s.value))
                            ]),
                  ]),
                  _gap,
                  Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    for (final c in _categories.entries)
                      Expanded(
                          child: Semantics(
                              selected: category == c.key,
                              child: InkWell(
                                  onTap: () {
                                    category = c.key;
                                    _load();
                                  },
                                  child: Column(children: [
                                    Container(
                                        width: 48,
                                        height: 44,
                                        decoration: BoxDecoration(
                                            color: category == c.key
                                                ? N11Colors.yellow
                                                : N11Colors.white,
                                            borderRadius:
                                                BorderRadius.circular(15)),
                                        child: Icon(_icons[c.key])),
                                    const SizedBox(height: 5),
                                    Text(c.value,
                                        style: const TextStyle(
                                            fontWeight: FontWeight.bold,
                                            fontSize: 12),
                                        textAlign: TextAlign.center)
                                  ]))))
                  ]),
                  _gap,
                  Row(children: [
                    Expanded(
                        child: Text(saved ? 'Tin đã lưu' : 'Chợ gần bạn',
                            style: _title)),
                    FilledButton.icon(
                        style: FilledButton.styleFrom(
                            backgroundColor: N11Colors.yellow,
                            foregroundColor: N11Colors.black),
                        onPressed: () => _open(_Publish(api: api), login: true),
                        icon: const Icon(Icons.add),
                        label: const Text('Đăng bán'))
                  ]),
                  Wrap(spacing: 8, children: [
                    TextButton(
                        onPressed: () async {
                          if (await _login(context, api) && mounted) {
                            saved = !saved;
                            _load();
                          }
                        },
                        child: Text(saved ? 'Xem tất cả' : 'Đã lưu')),
                    TextButton(
                        onPressed: () =>
                            _open(MarketMine(api: api), login: true),
                        child: const Text('Tin của tôi')),
                    TextButton(
                        onPressed: () =>
                            _open(MarketOrdersPage(api: api), login: true),
                        child: const Text('Đơn Chợ')),
                  ]),
                  if (loading) const LinearProgressIndicator(),
                  if (problem != null)
                    _panel([
                      Text(problem!),
                      TextButton(onPressed: _load, child: const Text('Thử lại'))
                    ])
                  else if (!loading && items.isEmpty)
                    _panel([
                      const Text('Chưa có tin phù hợp.'),
                      TextButton(
                          onPressed: () {
                            category = 'all';
                            search.clear();
                            saved = false;
                            _load();
                          },
                          child: const Text('Bỏ bộ lọc'))
                    ]),
                  LayoutBuilder(builder: (c, box) {
                    final w = box.maxWidth;
                    final width =
                        w < 290 || MediaQuery.textScalerOf(c).scale(14) > 18
                            ? w
                            : (w - 12) / 2;
                    return Wrap(
                        spacing: 12,
                        runSpacing: 12,
                        children: [for (final p in items) _tile(p, width)]);
                  }),
                  if (more && !loading)
                    TextButton(
                        onPressed: () => _load(append: true),
                        child: const Text('Xem thêm')),
                ])));
  }
}
