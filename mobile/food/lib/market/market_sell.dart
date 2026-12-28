part of 'market_views.dart';

class _Publish extends StatefulWidget {
  const _Publish({required this.api, this.copy});
  final MarketApi api;
  final MarketData? copy;
  @override
  State<_Publish> createState() => _PublishState();
}

class _PublishState extends State<_Publish> {
  final form = GlobalKey<FormState>();
  final requestKey = _RequestKey();
  final fields = <String, String>{};
  late String category = widget.copy?['category'] ?? 'produce';
  int hours = 24;
  DateTime? useBy;
  Uint8List? image;
  DeliveryAddress? pickup;
  bool busy = false;

  Future<void> _pick() async {
    if (busy) return;
    setState(() {
      busy = true;
    });
    try {
      final picker = widget.api.flows.picker;
      bool camera = false;
      if (picker is DeviceImagePicker) {
        final choice = await showModalBottomSheet<bool>(
            context: context,
            builder: (c) => SafeArea(
                    child: Column(mainAxisSize: MainAxisSize.min, children: [
                  ListTile(
                      leading: const Icon(Icons.photo_camera_outlined),
                      title: const Text('Chụp ảnh'),
                      onTap: () => Navigator.pop(c, true)),
                  ListTile(
                      leading: const Icon(Icons.photo_library_outlined),
                      title: const Text('Chọn từ thư viện'),
                      onTap: () => Navigator.pop(c, false)),
                ])));
        if (choice == null || !mounted) return;
        camera = choice;
      }
      final photo = await (camera
          ? (picker as DeviceImagePicker).takePhoto()
          : picker.pick());
      if (photo == null || !mounted) return;
      final buffer = await ui.ImmutableBuffer.fromUint8List(photo.bytes);
      final codec =
          await ui.instantiateImageCodecWithSize(buffer, getTargetSize: (w, h) {
        final scale = 420 / (w > h ? w : h);
        if (scale >= 1) return ui.TargetImageSize(width: w, height: h);
        return ui.TargetImageSize(
            width: (scale * w).ceil(), height: (scale * h).ceil());
      });
      try {
        final frame = await codec.getNextFrame();
        try {
          final data =
              await frame.image.toByteData(format: ui.ImageByteFormat.png);
          if (data == null || data.lengthInBytes > 760000) {
            throw const MarketFailure('INVALID_MENU_IMAGE');
          }
          if (mounted) {
            setState(() {
              image = data.buffer
                  .asUint8List(data.offsetInBytes, data.lengthInBytes);
            });
          }
        } finally {
          frame.image.dispose();
        }
      } finally {
        codec.dispose();
      }
    } on Object {
      if (mounted) {
        _toast(context, 'Không đọc được ảnh. Vui lòng chọn ảnh khác.');
      }
    } finally {
      if (mounted) {
        setState(() {
          busy = false;
        });
      }
    }
  }

  Future<void> _useBy() async {
    final now = DateTime.now();
    final day = await showDatePicker(
        context: context,
        firstDate: now,
        lastDate: DateTime(now.year + 20),
        initialDate: useBy ?? now.add(const Duration(days: 2)));
    if (!mounted || day == null) return;
    final time = await showTimePicker(
        context: context, initialTime: const TimeOfDay(hour: 18, minute: 0));
    if (mounted && time != null) {
      setState(() {
        useBy = DateTime(day.year, day.month, day.day, time.hour, time.minute);
      });
    }
  }

  Future<void> _submit() async {
    if (busy || !form.currentState!.validate()) return;
    if (image == null && widget.copy == null) {
      _toast(context, 'Hãy chọn ảnh hàng bán.');
      return;
    }
    if (pickup == null) {
      _toast(context, 'Hãy chọn điểm lấy hàng.');
      return;
    }
    form.currentState!.save();
    final body = <String, dynamic>{
      ...fields,
      'price': int.parse(fields['price']!),
      'quantity': int.parse(fields['stock']!),
      'category': category,
      'address_id': pickup!.id,
      'hours': hours,
      if (useBy != null) 'use_by': useBy!.toUtc().toIso8601String(),
      if (image != null)
        'image': {
          'content_type': 'image/png',
          'data_base64': base64Encode(image!)
        }
      else
        'copy_id': widget.copy!['id'],
    }..remove('stock');
    setState(() {
      busy = true;
    });
    try {
      await widget.api
          .request('listings', body: body, key: requestKey.forBody(body));
      if (mounted) {
        _toast(context, 'Đã đăng tin lên Chợ.');
        Navigator.pop(context);
      }
    } on Object catch (e) {
      if (mounted) _toast(context, _error(e));
    } finally {
      if (mounted) {
        setState(() {
          busy = false;
        });
      }
    }
  }

  Widget _field(String key, String label, int length,
          {int? max, String? hint}) =>
      TextFormField(
          initialValue:
              widget.copy?[key]?.toString() ?? (key == 'stock' ? '1' : null),
          maxLength: length,
          maxLines: key == 'description' ? 4 : 1,
          keyboardType: max == null ? TextInputType.text : TextInputType.number,
          decoration: InputDecoration(
              labelText: label, hintText: hint, alignLabelWithHint: true),
          validator: (v) {
            if (v == null || v.trim().isEmpty) return 'Vui lòng nhập thông tin';
            if (max != null &&
                (!RegExp(r'^[0-9]+$').hasMatch(v) ||
                    (int.tryParse(v) ?? 0) < 1 ||
                    int.parse(v) > max)) {
              return 'Nhập số từ 1 đến $max';
            }
            return null;
          },
          onSaved: (v) => fields[key] = v!.trim());
  @override
  Widget build(BuildContext context) {
    const periods = {
      2: '2 giờ',
      6: '6 giờ',
      24: '24 giờ',
      72: '3 ngày',
      168: '7 ngày'
    };
    return Scaffold(
        appBar: AppBar(
            title: Text(widget.copy == null ? 'Đăng bán' : 'Đăng lại tin')),
        body: SafeArea(
            child: AbsorbPointer(
                absorbing: busy,
                child: SingleChildScrollView(
                    padding: const EdgeInsets.all(16),
                    child: Form(
                        key: form,
                        child: Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              _panel([
                                if (image != null)
                                  ClipRRect(
                                      borderRadius: BorderRadius.circular(14),
                                      child: Image.memory(image!,
                                          height: 185, fit: BoxFit.contain))
                                else if (widget.copy != null)
                                  const Text(
                                      'Dùng lại ảnh của tin trước. Hãy kiểm tra lại hàng và hạn dùng.')
                                else
                                  const Icon(Icons.add_a_photo_outlined,
                                      size: 46),
                                OutlinedButton(
                                    onPressed: _pick,
                                    child: Text(
                                        image == null && widget.copy == null
                                            ? 'Thêm ảnh sản phẩm'
                                            : 'Đổi ảnh')),
                                _field('title', 'Tên sản phẩm', 60,
                                    hint: 'Dâu tây vườn'),
                                DropdownButtonFormField<String>(
                                    initialValue: category,
                                    decoration: const InputDecoration(
                                        labelText: 'Nhóm hàng'),
                                    items: [
                                      for (final c
                                          in _categories.entries.skip(1))
                                        DropdownMenuItem(
                                            value: c.key, child: Text(c.value))
                                    ],
                                    onChanged: (v) =>
                                        setState(() => category = v!)),
                                _gap,
                                _field('description', 'Mô tả', 400,
                                    hint:
                                        'Quy cách, ngày đóng gói, tình trạng và cách bảo quản'),
                                _field('price', 'Giá mỗi đơn vị (đ)', 8,
                                    max: 10000000),
                                Row(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      Expanded(
                                          child: _field('unit', 'Đơn vị', 16,
                                              hint: 'Hộp, kg, cái')),
                                      const SizedBox(width: 12),
                                      Expanded(
                                          child: _field('stock', 'Số lượng', 3,
                                              max: 999)),
                                    ]),
                              ]),
                              _panel([
                                const Text('Thời gian hiển thị', style: _title),
                                Wrap(spacing: 8, children: [
                                  for (final e in periods.entries)
                                    ChoiceChip(
                                        label: Text(e.value),
                                        selected: hours == e.key,
                                        onSelected: (_) =>
                                            setState(() => hours = e.key))
                                ]),
                                Row(children: [
                                  Expanded(
                                      child: TextButton.icon(
                                          onPressed: _useBy,
                                          icon:
                                              const Icon(Icons.event_outlined),
                                          label: Text(useBy == null
                                              ? 'Thêm hạn sử dụng (nếu có)'
                                              : 'Dùng trước ${_when(useBy!.toIso8601String())}'))),
                                  if (useBy != null)
                                    IconButton(
                                        tooltip: 'Bỏ hạn sử dụng',
                                        onPressed: () =>
                                            setState(() => useBy = null),
                                        icon: const Icon(Icons.close))
                                ]),
                                const Text(
                                    'Hết giờ, tin tự ẩn. Đơn đã đặt vẫn được xử lý. Hạn sử dụng phải dài hơn thời gian hiển thị ít nhất 1 giờ.',
                                    style: _small),
                              ]),
                              _AddressPicker(
                                  api: widget.api,
                                  pickup: true,
                                  change: (a) => pickup = a),
                              const Text(
                                  'Chỉ đăng hàng được phép vận chuyển. Không đưa số điện thoại, địa chỉ nhà vào ảnh hoặc mô tả.',
                                  style: _small),
                              _gap,
                              if (busy) const LinearProgressIndicator(),
                              FilledButton(
                                  onPressed: busy ? null : _submit,
                                  child: const Text('Đăng tin')),
                            ]))))));
  }
}

class MarketMine extends StatefulWidget {
  const MarketMine({super.key, required this.api});
  final MarketApi api;
  @override
  State<MarketMine> createState() => _MarketMineState();
}

class _MarketMineState extends State<MarketMine> {
  List<MarketData> items = [];
  bool busy = false;
  String? problem;
  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    if (busy) return;
    setState(() {
      busy = true;
      problem = null;
    });
    try {
      final data = await widget.api.request('mine');
      if (mounted) {
        setState(() {
          items = (data['items'] as List).cast<MarketData>();
        });
      }
    } on Object catch (e) {
      if (mounted) {
        setState(() {
          problem = _error(e);
        });
      }
    } finally {
      if (mounted) {
        setState(() {
          busy = false;
        });
      }
    }
  }

  Future<void> _publish([MarketData? previous]) async {
    await Navigator.of(context)
        .push(n11Route(_Publish(api: widget.api, copy: previous)));
    if (mounted) await _load();
  }

  Future<void> _modify(MarketData p, String action) async {
    if (action == 'sold' &&
        !await _confirm(
            context,
            'Đã bán hết?',
            'Tin sẽ ngừng nhận đơn mới. Đơn cũ vẫn cần được xử lý.',
            'Đã bán hết')) {
      return;
    }
    if (!mounted || busy) return;
    setState(() {
      busy = true;
    });
    try {
      await widget.api.request('listings/${p["id"]}',
          key: newIdempotencyKey(),
          body: {'action': action, 'version': p['version']});
    } on Object catch (e) {
      if (mounted) _toast(context, _error(e));
    } finally {
      if (mounted) {
        busy = false;
        await _load();
      }
    }
  }

  Widget _card(MarketData p) {
    final expired = _remaining(p) == 'Hết hạn',
        sold = p['state'] == 'sold',
        hidden = p['state'] == 'hidden',
        blocked = p['state'] == 'blocked';
    final status = blocked
        ? 'Bị gỡ'
        : sold
            ? 'Đã bán hết'
            : expired
                ? 'Hết hạn'
                : hidden
                    ? 'Tạm ẩn'
                    : p['available'] == 0
                        ? 'Đã có người đặt'
                        : 'Đang bán';
    return _panel([
      Text('$status · ${_when(p["expires_at"])}', style: _small),
      Text(p['title'], style: _title),
      Text('${_money(p["price"])} / ${p["unit"]}', style: _price),
      Text('Còn ${p["available"]} / ${p["stock"]} ${p["unit"]} · ${p["area"]}'),
      if (!blocked)
        if (expired || sold)
          OutlinedButton(
              onPressed: busy ? null : () => _publish(p),
              child: const Text('Kiểm tra và đăng lại'))
        else
          Wrap(spacing: 10, children: [
            TextButton(
                onPressed:
                    busy ? null : () => _modify(p, hidden ? 'show' : 'hide'),
                child: Text(hidden ? 'Hiện lại' : 'Tạm ẩn')),
            TextButton(
                onPressed: busy ? null : () => _modify(p, 'sold'),
                child: const Text('Đã bán hết')),
          ]),
    ]);
  }

  @override
  Widget build(BuildContext context) => Scaffold(
      appBar: AppBar(title: const Text('Tin của tôi')),
      body: SafeArea(
          child: RefreshIndicator(
              onRefresh: _load,
              child: ListView(
                  physics: const AlwaysScrollableScrollPhysics(),
                  padding: const EdgeInsets.all(16),
                  children: [
                    FilledButton.icon(
                        icon: const Icon(Icons.add),
                        onPressed: () => _publish(),
                        label: const Text('Đăng bán')),
                    _gap,
                    if (busy) const LinearProgressIndicator(),
                    if (problem != null)
                      TextButton(
                          onPressed: _load, child: Text('$problem Thử lại'))
                    else if (!busy && items.isEmpty)
                      const Text('Bạn chưa đăng tin nào.'),
                    for (final p in items) _card(p),
                  ]))));
}
