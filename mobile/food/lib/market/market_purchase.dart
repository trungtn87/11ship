part of 'market_views.dart';

class _RequestKey {
  String? _payload;
  String _key = newIdempotencyKey();
  String forBody(MarketData body) {
    final next = jsonEncode(body);
    if (_payload != next) {
      _payload = next;
      _key = newIdempotencyKey();
    }
    return _key;
  }
}

class _AddressPicker extends StatefulWidget {
  const _AddressPicker(
      {required this.api, required this.change, this.pickup = false});
  final MarketApi api;
  final ValueChanged<DeliveryAddress?> change;
  final bool pickup;
  @override
  State<_AddressPicker> createState() => _AddressPickerState();
}

class _AddressPickerState extends State<_AddressPicker> {
  DeliveryAddress? current;
  List<DeliveryAddress> choices = [];
  bool loading = true;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _load();
    });
  }

  Future<void> _load() async {
    final book = widget.api.flows.addresses;
    if (book == null) {
      setState(() {
        loading = false;
      });
      return;
    }
    setState(() {
      loading = true;
    });
    widget.change(null);
    await book.load();
    if (!mounted) return;
    if (book.loadState == AddressLoad.loading) {
      book.addListener(_waitForBook);
      return;
    }
    _read(book);
  }

  void _waitForBook() {
    final book = widget.api.flows.addresses!;
    if (book.loadState == AddressLoad.loading) return;
    book.removeListener(_waitForBook);
    if (mounted) _read(book);
  }

  @override
  void dispose() {
    widget.api.flows.addresses?.removeListener(_waitForBook);
    super.dispose();
  }

  void _read(AddressBookController book) {
    final preferred = widget.pickup
        ? book.defaultFor(AddressDefaultKind.pickup)
        : book.defaultAddress;
    setState(() {
      loading = false;
      choices = book.addresses
          .where((a) => a.latitude != null && a.longitude != null)
          .toList();
      current = choices.where((a) => a.id == preferred?.id).firstOrNull ??
          choices.firstOrNull;
    });
    widget.change(current);
  }

  @override
  Widget build(BuildContext context) {
    final book = widget.api.flows.addresses;
    return _panel([
      Text(widget.pickup ? 'Điểm lấy hàng' : 'Giao đến', style: _title),
      if (loading)
        const LinearProgressIndicator()
      else if (current == null)
        const Text('Thêm địa chỉ có ghim bản đồ trong sổ địa chỉ.')
      else ...[
        DropdownButton<DeliveryAddress>(
            isExpanded: true,
            value: current,
            items: [
              for (final a in choices)
                DropdownMenuItem(
                    value: a,
                    child: Text(a.addressText,
                        maxLines: 2, overflow: TextOverflow.ellipsis))
            ],
            onChanged: (a) {
              setState(() {
                current = a;
              });
              widget.change(a);
            }),
        Text('${current!.recipientName ?? ""} · ${current!.phoneText}',
            style: _small),
      ],
      if (book != null)
        Align(
            alignment: Alignment.centerLeft,
            child: TextButton.icon(
                icon: const Icon(Icons.edit_location_alt_outlined),
                label: const Text('Sổ địa chỉ'),
                onPressed: loading
                    ? null
                    : () async {
                        await Navigator.of(context).push(
                            n11Route(AddressBookScreen(controller: book)));
                        if (mounted) await _load();
                      })),
      if (widget.pickup)
        const Text(
            'Chỉ khu vực được hiển thị trên tin. Tài xế nhận chuyến sẽ thấy điểm lấy và số liên hệ.',
            style: _small),
    ]);
  }
}

Widget _line(String label, int amount, {bool total = false}) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 4),
    child: Row(children: [
      Expanded(child: Text(label, style: total ? _price : null)),
      Text(_money(amount), style: total ? _price : null)
    ]));
Widget _summary(int subtotal, int fee) => _panel([
      _line('Tiền hàng', subtotal),
      _line('Phí giao', fee),
      const Divider(),
      _line('Nếu bạn trả phí giao', subtotal + fee, total: true),
      _line('Nếu người bán trả phí', subtotal),
    ]);

class _Detail extends StatefulWidget {
  const _Detail({required this.api, required this.item});
  final MarketApi api;
  final MarketData item;
  @override
  State<_Detail> createState() => _DetailState();
}

class _DetailState extends State<_Detail> {
  int quantity = 1;
  Future<void> _report() async {
    if (!await _login(context, widget.api) || !mounted) return;
    if (!await _confirm(context, 'Báo cáo tin này?',
            'Gửi tin cho quản trị viên kiểm tra nội dung.', 'Gửi báo cáo') ||
        !mounted) {
      return;
    }
    try {
      await widget.api.request('listings/${widget.item["id"]}',
          key: newIdempotencyKey(),
          body: {'action': 'report', 'version': widget.item['version']});
      if (mounted) _toast(context, 'Đã gửi báo cáo.');
    } on Object catch (e) {
      if (mounted) _toast(context, _error(e));
    }
  }

  Future<void> _buy() async {
    if (!await _login(context, widget.api) || !mounted) return;
    final placed = await Navigator.of(context).push(MaterialPageRoute<bool>(
        builder: (_) =>
            _Checkout(api: widget.api, item: widget.item, quantity: quantity)));
    if (mounted && placed == true) {
      await Navigator.of(context)
          .pushReplacement(n11Route(MarketOrdersPage(api: widget.api)));
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = widget.item;
    final int price = p['price'];
    return Scaffold(
        appBar: AppBar(title: const Text('Chi tiết tin'), actions: [
          IconButton(
              tooltip: 'Báo cáo tin',
              onPressed: _report,
              icon: const Icon(Icons.flag_outlined))
        ]),
        body: SafeArea(
            child: ListView(padding: const EdgeInsets.all(16), children: [
          AspectRatio(
              aspectRatio: 1.25,
              child: ClipRRect(
                  borderRadius: BorderRadius.circular(20),
                  child: _photo(widget.api, p))),
          _gap,
          _panel([
            Text('${_categories[p["category"]]}  ·  ${_remaining(p)}',
                style: _small),
            _gap,
            Text(p['title'], style: _title),
            Text('${_money(price)} / ${p["unit"]}', style: _price),
            _gap,
            Text(p['description']),
            if (p['use_by'] != null) Text('Dùng trước ${_when(p["use_by"])}'),
            const Divider(height: 26),
            Text('Người bán · ${p["seller_name"]}  •  ${p["area"]}'),
            Text('Tin hiển thị đến ${_when(p["expires_at"])}', style: _small),
          ]),
          _panel([
            Row(children: [
              const Expanded(child: Text('Số lượng mua')),
              IconButton(
                  tooltip: 'Giảm',
                  onPressed:
                      quantity <= 1 ? null : () => setState(() => quantity--),
                  icon: const Icon(Icons.remove_circle_outline)),
              Text('$quantity', style: _title),
              IconButton(
                  tooltip: 'Tăng',
                  onPressed:
                      quantity >= 999 || price * (quantity + 1) > 10000000
                          ? null
                          : () => setState(() => quantity++),
                  icon: const Icon(Icons.add_circle_outline)),
            ]),
            _line('Tạm tính', price * quantity, total: true),
            const Text('Phí giao được tính theo địa chỉ nhận ở bước tiếp theo.',
                style: _small),
          ]),
          FilledButton(onPressed: _buy, child: const Text('Mua ngay')),
        ])));
  }
}

class _Checkout extends StatefulWidget {
  const _Checkout(
      {required this.api, required this.item, required this.quantity});
  final MarketApi api;
  final MarketData item;
  final int quantity;
  @override
  State<_Checkout> createState() => _CheckoutState();
}

class _CheckoutState extends State<_Checkout> {
  final note = TextEditingController();
  final requestKey = _RequestKey();
  DeliveryAddress? destination;
  MarketData? quote;
  int seq = 0;
  bool loading = false, busy = false, consent = false;
  String? problem;

  @override
  void dispose() {
    note.dispose();
    super.dispose();
  }

  MarketData get cart => {
        'address_id': destination!.id,
        'quantity': widget.quantity,
        'listing_id': widget.item['id']
      };
  Future<void> _priceDelivery(DeliveryAddress? address) async {
    final round = ++seq;
    setState(() {
      destination = address;
      quote = null;
      problem = null;
      loading = address != null;
      consent = false;
    });
    if (address == null) return;
    try {
      final data = await widget.api.request('quotes', body: cart);
      if (mounted && round == seq) {
        setState(() {
          quote = data;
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

  Future<void> _submit() async {
    final q = quote;
    if (q == null || busy || !consent) return;
    setState(() {
      busy = true;
    });
    final body = {
      ...cart,
      'fee': q['fee'],
      'version': q['version'],
      'address_version': q['address_version'],
      'note': note.text.trim(),
      'authorize_shipping': true
    };
    try {
      await widget.api
          .request('orders', body: body, key: requestKey.forBody(body));
      if (mounted) Navigator.pop(context, true);
    } on Object catch (e) {
      if (!mounted) return;
      _toast(context, _error(e));
      if (e is MarketFailure &&
          ['VERSION_CONFLICT', 'MARKET_UNAVAILABLE', 'MARKET_CLOSED']
              .contains(e.code)) {
        await _priceDelivery(destination);
      }
    } finally {
      if (mounted) {
        setState(() {
          busy = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = widget.item;
    final q = quote;
    return Scaffold(
        appBar: AppBar(title: const Text('Xác nhận đơn Chợ')),
        bottomNavigationBar: SafeArea(
            minimum: const EdgeInsets.all(16),
            child: FilledButton(
                onPressed: !busy && consent && q != null ? _submit : null,
                child: Text(q == null
                    ? 'Đặt hàng'
                    : 'Đặt hàng · tối đa ${_money(q["subtotal"] + q["fee"])}'))),
        body: SafeArea(
            child: AbsorbPointer(
                absorbing: busy,
                child: ListView(padding: const EdgeInsets.all(16), children: [
                  _panel([
                    Text(p['title'], style: _title),
                    Text(
                        '${widget.quantity} ${p["unit"]} × ${_money(p["price"])} · ${p["seller_name"]}')
                  ]),
                  _AddressPicker(api: widget.api, change: _priceDelivery),
                  TextField(
                      controller: note,
                      maxLength: 160,
                      decoration: const InputDecoration(
                          labelText: 'Ghi chú cho người bán',
                          hintText: 'Không ghi số điện thoại, địa chỉ')),
                  if (loading || busy) const LinearProgressIndicator(),
                  if (problem != null)
                    _panel([
                      Text(problem!),
                      TextButton(
                          onPressed: () => _priceDelivery(destination),
                          child: const Text('Tính lại phí'))
                    ]),
                  if (q != null) ...[
                    _summary(q['subtotal'], q['fee']),
                    CheckboxListTile(
                        contentPadding: EdgeInsets.zero,
                        controlAffinity: ListTileControlAffinity.leading,
                        value: consent,
                        onChanged: (v) => setState(() => consent = v == true),
                        title: const Text(
                            'Tôi đồng ý để người bán gọi shipper cho đơn này với phí đã hiển thị.')),
                    const Text(
                        'Người bán có 10 phút để xác nhận và chọn bên trả phí khi gọi shipper. Nếu phí bạn trả thay đổi, bạn sẽ được hỏi lại.',
                        style: _small),
                    _gap,
                  ],
                ]))));
  }
}
