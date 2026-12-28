part of 'market_views.dart';

const _stages = {
  'pending': 'Chờ người bán xác nhận',
  'confirmed': 'Đã xác nhận · Chờ gọi ship',
  'reprice': 'Chờ người mua duyệt phí mới',
  'retry': 'Chưa tìm được tài xế',
  'waiting_driver': 'Đang tìm shipper',
  'accepted': 'Tài xế đã nhận chuyến',
  'location_confirmed': 'Đã xác nhận vị trí',
  'picked_up': 'Đã lấy hàng',
  'delivering': 'Đang giao',
  'completed': 'Đã giao',
  'cancelled': 'Đã hủy',
  'expired': 'Hết giờ xử lý',
  'incident': 'Cần xử lý sự cố',
};

class MarketOrdersPage extends StatelessWidget {
  const MarketOrdersPage(
      {super.key, required this.api, this.sell = false, this.orderId});
  final MarketApi api;
  final bool sell;
  final String? orderId;
  @override
  Widget build(BuildContext context) => Scaffold(
      appBar: AppBar(title: const Text('Đơn Chợ')),
      body: SafeArea(
          child: SingleChildScrollView(
              padding: const EdgeInsets.all(16),
              child: MarketOrders(api: api, sell: sell, orderId: orderId))));
}

class MarketOrders extends StatefulWidget {
  const MarketOrders(
      {super.key, required this.api, this.sell = false, this.orderId});
  final MarketApi api;
  final bool sell;
  final String? orderId;
  @override
  State<MarketOrders> createState() => _MarketOrdersState();
}

class _MarketOrdersState extends State<MarketOrders> {
  late bool sell = widget.sell;
  int page = 0, seq = 0;
  Timer? timer;
  List<MarketData> items = [];
  String? problem;
  bool loading = false, busy = false, sending = false, more = false;
  final requestKey = _RequestKey();
  @override
  void initState() {
    super.initState();
    _load();
    timer = Timer.periodic(const Duration(seconds: 20), (_) {
      if (!busy &&
          !loading &&
          page == 0 &&
          TickerMode.valuesOf(context).enabled &&
          ModalRoute.of(context)?.isCurrent == true) {
        _load();
      }
    });
  }

  @override
  void dispose() {
    timer?.cancel();
    super.dispose();
  }

  Future<void> _load({bool append = false}) async {
    final round = ++seq;
    final next = append ? page + 1 : 0;
    setState(() {
      loading = true;
      problem = null;
    });
    try {
      final filter = widget.orderId == null
          ? ''
          : '&id=${Uri.encodeQueryComponent(widget.orderId!)}';
      final result = await widget.api
          .request('orders?side=${sell ? "sell" : "buy"}&page=$next$filter');
      if (mounted && round == seq) {
        final rows = (result['items'] as List).cast<MarketData>();
        setState(() {
          page = next;
          more = result['more'] == true;
          items = [if (append) ...items, ...rows];
        });
      }
    } on Object catch (e) {
      if (mounted && round == seq) {
        setState(() {
          problem = _error(e);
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

  Future<void> _act(
      MarketData order, String action, String label, String message) async {
    if (busy) return;
    setState(() {
      busy = true;
    });
    try {
      String? reason;
      if (action == 'reject') {
        reason = await showDialog<String>(
            context: context,
            builder: (c) =>
                SimpleDialog(title: const Text('Lý do từ chối'), children: [
                  for (final option in [
                    'Không còn đủ hàng',
                    'Chưa thể bàn giao',
                    'Hàng không đảm bảo chất lượng'
                  ])
                    SimpleDialogOption(
                        onPressed: () => Navigator.pop(c, option),
                        child: Text(option)),
                ]));
        if (reason == null) return;
      } else if (!await _confirm(context, label, message, label)) {
        return;
      }
      if (!mounted) return;
      setState(() {
        sending = true;
      });
      final body = {
        'action': action,
        'version': order['version'],
        if (reason != null) 'reason': reason
      };
      final result = await widget.api.request('orders/${order["id"]}',
          body: body, key: requestKey.forBody({'id': order['id'], ...body}));
      if (mounted && result['state'] == 'reprice') {
        _toast(context, 'Phí đã đổi. Cần người mua xác nhận lại.');
      }
    } on Object catch (e) {
      if (mounted) _toast(context, _error(e));
    } finally {
      if (mounted) {
        await _load();
        if (mounted) {
          setState(() {
            busy = false;
            sending = false;
          });
        }
      }
    }
  }

  Future<void> _track(String id) async {
    await Navigator.of(context).push(n11Route(CustomerDeliveryDetailScreen(
        source: widget.api.flows.customerDeliveries!,
        deliveryId: id,
        mapBuilder: foodMapBuilder())));
    if (mounted) await _load();
  }

  Widget _order(MarketData o) {
    final stage = o['stage'];
    final ready = stage == 'confirmed' || stage == 'retry';
    final open = stage == 'pending' || ready || stage == 'reprice';
    final String goods = '${o["quantity"]} ${o["unit"]} ${o["title"]}';
    final int total = o['subtotal'] + o['fee'];
    Widget action(String code, String label, String text) => FilledButton(
        onPressed: busy ? null : () => _act(o, code, label, text),
        child: Text(label));
    return _panel([
      Text('${_when(o["created_at"])} · #${o["id"].toString().substring(0, 8)}',
          style: _small),
      Text(_stages[stage] ?? 'Đang cập nhật', style: _price),
      _gap,
      Text(goods, style: _title),
      Text(sell
          ? 'Lấy tại ${o["address"]}'
          : '${o["seller_name"]} · ${o["area"]}'),
      if (!sell) Text('Giao đến ${o["address"]}'),
      if (o['note'] != '') Text('Ghi chú · ${o["note"]}'),
      if (o['reason'] != null) Text('Lý do · ${o["reason"]}'),
      const Divider(),
      _line('Tiền hàng', o['subtotal']),
      _line('Phí giao', o['fee']),
      _line(sell ? 'Thu khi giao' : 'Trả khi nhận', total, total: true),
      if (open) ...[
        _gap,
        Text(
            stage == 'retry'
                ? 'Có thể tìm lại một lần trước ${_when(o["retry_until"])}.'
                : 'Xử lý trước ${_when(o["deadline"])}',
            style: _small),
        if (sell && stage == 'pending')
          action('accept', 'Xác nhận đơn',
              'Bạn có đủ $goods và có thể gọi ship trong 15 phút?'),
        if (sell && ready)
          action(
              'dispatch',
              stage == 'retry' ? 'Tìm lại shipper' : 'Gọi shipper',
              'Hãy chuẩn bị $goods tại ${o["address"]}. Tài xế thu hộ ${_money(o["subtotal"])} và thu phí giao từ người nhận.'),
        if (!sell && stage == 'reprice')
          action('approve', 'Đồng ý phí mới',
              'Phí giao ${_money(o["fee"])}. Tổng thanh toán ${_money(total)}.'),
        TextButton(
            onPressed: busy
                ? null
                : () => _act(o, sell ? 'reject' : 'cancel',
                    sell ? 'Từ chối' : 'Hủy đơn', 'Bạn muốn hủy đơn $goods?'),
            child: Text(sell ? 'Từ chối' : 'Hủy đơn')),
      ],
      if (!sell &&
          !open &&
          o['delivery_id'] != null &&
          widget.api.flows.customerDeliveries != null)
        OutlinedButton.icon(
            onPressed: () => _track(o['delivery_id']),
            icon: const Icon(Icons.two_wheeler),
            label: const Text('Xem chuyến và phí giao')),
    ]);
  }

  @override
  Widget build(BuildContext context) =>
      Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        if (widget.orderId == null)
          _options(['Tôi mua', 'Tôi bán'], sell ? 1 : 0, (i) {
            if (busy || sell == (i == 1)) return;
            sell = i == 1;
            items = [];
            more = false;
            _load();
          }),
        Row(children: [
          Expanded(child: Text(sell ? 'Đơn bán' : 'Đơn mua', style: _title)),
          IconButton(
              tooltip: 'Làm mới',
              onPressed: busy || loading ? null : _load,
              icon: const Icon(Icons.refresh))
        ]),
        if (loading || sending) const LinearProgressIndicator(),
        if (problem != null)
          _panel([
            Text(problem!),
            TextButton(onPressed: _load, child: const Text('Thử lại'))
          ])
        else if (items.isEmpty && !loading)
          Text(sell ? 'Chưa có đơn bán.' : 'Chưa có đơn mua.'),
        for (final o in items) _order(o),
        if (more && !loading)
          TextButton(
              onPressed: () => _load(append: true),
              child: const Text('Xem thêm')),
      ]);
}
