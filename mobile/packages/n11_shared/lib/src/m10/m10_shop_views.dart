import '../address_change/address_change_widgets.dart';
import '../guidance/order_incident_guidance.dart';
import 'dart:async';

import 'package:flutter/material.dart';

import '../account/account_views.dart';
import '../m02/m02_widgets.dart';
import '../m07/m07_models.dart';
import '../m07/m07_shop_views.dart';
import '../m02/menu_models.dart';
import '../m07/m07_source.dart';
import '../m11/m11_entries.dart';
import '../m02/m02_format.dart';
import '../m07/m07_widgets.dart';
import '../tokens.dart';
import '../widgets/components.dart';
import '../widgets/info_hint.dart';
import '../widgets/shop_order_filters.dart';
import 'm10_cart.dart';
import 'm10_common.dart';
import 'm10_customer_views.dart';
import 'm10_models.dart';
import 'm10_source.dart';
import 'order_chat_models.dart';
import 'order_chat_view.dart';
import 'order_sections.dart';

// The shop's side of M10 in 11Food: "Đơn hàng" with two parts — "Đơn món" (what customers ordered in the app) and "Giao hàng" (calls for a Shipper, from an
// order or direct, M07) —, the filters, the detail with every step: edit before confirming (after contacting the customer), confirm (a reason when edited),
// refuse, "Gọi shipper" (which itself means the dishes are ready: there is no "Đã chuẩn bị xong" step), cancel the dish order BEFORE pickup (ends the waiting
// delivery too; after pickup only the customer who placed the order can cancel it) and close an order as not completed once its goods were settled.
// The app records no payment of the dishes (Owner decision 2026-10-23).

class ShopOrdersTab extends StatefulWidget {
  const ShopOrdersTab({super.key, required this.runtime, required this.deliveries, this.deliveriesBuilder});

  final OrderRuntime runtime;

  /// M07: the delivery source, used by the "Giao hàng" part and by the goods handling from an order.
  final ShopDeliverySource? deliveries;
  final Widget Function(ShopDeliverySource source)? deliveriesBuilder;

  @override
  State<ShopOrdersTab> createState() => _ShopOrdersTabState();
}

class _ShopOrdersTabState extends State<ShopOrdersTab> {
  bool _deliveries = false;

  @override
  Widget build(BuildContext context) {
    final ShopDeliverySource? d = widget.deliveries;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: <Widget>[
        Row(
          children: <Widget>[
            Expanded(child: _Segment(key: const Key('orders-part-orders'), label: 'Đơn món', selected: !_deliveries, onTap: () => setState(() => _deliveries = false))),
            const SizedBox(width: N11Space.gap2),
            Expanded(child: _Segment(key: const Key('orders-part-deliveries'), label: 'Giao hàng', selected: _deliveries, onTap: d == null ? null : () => setState(() => _deliveries = true))),
          ],
        ),
        const SizedBox(height: N11Space.gap3),
        if (_deliveries && d != null) (widget.deliveriesBuilder?.call(d) ?? ShopDeliveryHub(source: d)) else ShopOrderList(runtime: widget.runtime, deliveries: d),
      ],
    );
  }
}

class _Segment extends StatelessWidget {
  const _Segment({super.key, required this.label, required this.selected, required this.onTap});

  final String label;
  final bool selected;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      selected: selected,
      child: InkWell(
        borderRadius: BorderRadius.circular(kRadiusControl),
        onTap: onTap,
        child: Container(
          height: kControlHeight,
          alignment: Alignment.center,
          decoration: BoxDecoration(color: selected ? N11Colors.black : N11Colors.white, borderRadius: BorderRadius.circular(kRadiusControl), border: Border.all(color: selected ? N11Colors.black : N11Colors.line)),
          child: Text(label, style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: selected ? N11Colors.white : (onTap == null ? N11Colors.disabledInk : N11Colors.black))),
        ),
      ),
    );
  }
}

class ShopOrderList extends StatefulWidget {
  const ShopOrderList({super.key, required this.runtime, this.deliveries});

  final OrderRuntime runtime;
  final ShopDeliverySource? deliveries;

  @override
  State<ShopOrderList> createState() => _ShopOrderListState();
}

const List<ShopOrderFilterChoice> _orderStatusOptions = <ShopOrderFilterChoice>[
  (value: 'all', label: 'Tất cả'),
  (value: 'pending', label: 'Chờ xác nhận'),
  (value: 'preparing', label: 'Đang chuẩn bị'),
  (value: 'scheduled', label: 'Đơn hẹn'),
  (value: 'delivering', label: 'Đang giao'),
  (value: 'attention', label: 'Cần xử lý'),
  (value: 'history', label: 'Lịch sử'),
];

class _ShopOrderListState extends State<ShopOrderList> {
  ShopOrderFilters _filters = const ShopOrderFilters();
  String _query = '';
  final TextEditingController _search = TextEditingController();
  int _round = 0;
  int _offset = 0;

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  Future<void> _openFilters() async {
    final ShopOrderFilters? next = await showShopOrderFilters(
      context,
      current: _filters,
      statuses: _orderStatusOptions,
    );
    if (mounted && next != null) {
      setState(() {
        _filters = next;
        _offset = 0;
      });
    }
  }

  void _reset() {
    _search.clear();
    setState(() {
      _filters = const ShopOrderFilters();
      _query = '';
      _offset = 0;
    });
  }

  @override
  Widget build(BuildContext context) {
    final ShopOrderSource source = widget.runtime.shop;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: <Widget>[
        if (source.isSample) const Padding(padding: EdgeInsets.only(bottom: N11Space.gap3), child: M10SampleBanner()),
        Row(
          children: <Widget>[
            Expanded(
              child: TextField(
                key: const Key('shop-orders-search'),
                controller: _search,
                textInputAction: TextInputAction.search,
                onSubmitted: (String value) => setState(() {
                  _query = value.trim();
                  _offset = 0;
                }),
                decoration: InputDecoration(
                  hintText: 'Tìm mã đơn hoặc tên người nhận',
                  prefixIcon: const Icon(Icons.search),
                  filled: true,
                  fillColor: N11Colors.white,
                  border: OutlineInputBorder(borderRadius: BorderRadius.circular(kRadiusControl), borderSide: const BorderSide(color: N11Colors.line)),
                ),
              ),
            ),
            const SizedBox(width: N11Space.gap2),
            IconButton(
              key: const Key('shop-orders-filter'),
              tooltip: 'Lọc trạng thái và ngày',
              onPressed: _openFilters,
              icon: Stack(clipBehavior: Clip.none, children: <Widget>[
                const Icon(Icons.filter_list),
                if (_filters.isActive) const Positioned(right: -3, top: -3, child: CircleAvatar(radius: 4, backgroundColor: Colors.orange)),
              ]),
            ),
          ],
        ),
        const SizedBox(height: N11Space.gap3),
        M07Loader<OrderList>(
          key: ValueKey<String>('shop-orders-${_filters.status}-$_query-${_filters.from?.toIso8601String()}-${_filters.toExclusive?.toIso8601String()}-$_round-$_offset'),
          keyPrefix: 'shop-orders',
          load: () => source.listPage(filter: _filters.status, query: _query, from: _filters.from, to: _filters.toExclusive, offset: _offset),
          refreshEvery: const Duration(seconds: 15),
          builder: (BuildContext context, OrderList list, Future<void> Function() reload) => vstack(<Widget>[
            if (list.orders.isEmpty) ...<Widget>[
              const EmptyState(key: Key('shop-orders-empty'), icon: Icons.receipt_long_outlined, title: 'Không có đơn phù hợp', text: 'Hãy thử tìm kiếm hoặc thay đổi bộ lọc.'),
              if (_filters.isActive || _query.isNotEmpty) TextButton(key: const Key('shop-orders-clear-filters'), onPressed: _reset, child: const Text('Xóa bộ lọc')),
            ] else
              for (final OrderSummary o in list.orders)
                OrderSummaryCard(
                  summary: o,
                  forShop: true,
                  onTap: () async {
                    await Navigator.of(context).push(n11Route(ShopOrderDetailScreen(runtime: widget.runtime, orderId: o.orderId, deliveries: widget.deliveries)));
                    if (mounted) setState(() => _round += 1);
                  },
                ),
            if (_offset > 0 || list.orders.length == 50)
              Row(
                children: <Widget>[
                  if (_offset > 0)
                    TextButton(
                      key: const Key('shop-orders-page-previous'),
                      onPressed: () => setState(() => _offset -= 50),
                      child: const Text('Trang trước'),
                    ),
                  const Spacer(),
                  Text('Trang ${_offset ~/ 50 + 1}', style: N11Text.caption),
                  const Spacer(),
                  if (list.orders.length == 50)
                    TextButton(
                      key: const Key('shop-orders-page-next'),
                      onPressed: () => setState(() => _offset += 50),
                      child: const Text('Trang sau'),
                    ),
                ],
              ),
          ]),
        ),
      ],
    );
  }
}

// ---- the detail ------------------------------------------------------------------------------------------------------

class ShopOrderDetailScreen extends StatefulWidget {
  const ShopOrderDetailScreen({super.key, required this.runtime, required this.orderId, this.deliveries, this.mapBuilder});

  final OrderRuntime runtime;
  final String orderId;
  final ShopDeliverySource? deliveries;
  final M07MapBuilder? mapBuilder;

  @override
  State<ShopOrderDetailScreen> createState() => _ShopOrderDetailState();
}

class _ShopOrderDetailState extends State<ShopOrderDetailScreen> with M07Actions<ShopOrderDetailScreen> {
  late final M07Fetcher<OrderView> _fetcher = M07Fetcher<OrderView>(() => widget.runtime.shop.get(widget.orderId), refreshEvery: const Duration(seconds: 10))..addListener(_changed);

  ShopOrderSource get source => widget.runtime.shop;

  /// "Trao đổi đơn hàng", held above the collapsible card so closing it keeps the typed text, the pages read and the key of a send in flight.
  OrderChatController? _chat;

  @override
  void initState() {
    super.initState();
    final OrderChatApi? api = source.chat;
    if (api != null) {
      _chat = OrderChatController(api: api, room: ChatRoomRef(ChatDoor.shopOrder, widget.orderId));
    }
  }

  void _changed() {
    final OrderView? o = _fetcher.value;
    if (o != null) {
      _chat?.noteVersion(o.version);
    }
    if (mounted) {
      setState(() {});
    }
  }

  @override
  void dispose() {
    _chat?.dispose();
    _fetcher.dispose();
    super.dispose();
  }

  Future<void> _run(String intent, Future<OrderView> Function(String key) body) async {
    await act(intent, (String key) async {
      await body(key);
      await _fetcher.reload(quiet: true);
    }, onConflict: _fetcher.reload);
  }

  Future<void> _confirm(OrderView o) async {
    String? reason;
    if (o.edited) {
      reason = await showReasonDialog(context, title: 'Lý do thay đổi', explanation: 'Đơn đã được sửa. Tiền món: bản ban đầu ${formatVnd(o.money.originalItemsVnd)} → bản chốt ${formatVnd(o.money.itemsVnd)}. Khách sẽ thấy bản ban đầu, bản chốt và lý do này; phí giao và tiền đã trả không đổi vì thế.', confirmLabel: 'Xác nhận đơn', reasonLabel: 'Lý do thay đổi', danger: false);
      if (reason == null) {
        return;
      }
    }
    await _run('confirm', (String key) => source.confirm(o.orderId, changeReason: reason, expectedVersion: o.version, key: key));
  }

  Future<void> _reject(OrderView o) async {
    final String? reason = await showReasonDialog(context, title: 'Từ chối đơn?', explanation: 'Khách sẽ được báo và thấy lý do này.', confirmLabel: 'Từ chối đơn', reasonLabel: 'Lý do từ chối');
    if (reason != null) {
      await _run('reject', (String key) => source.reject(o.orderId, reason: reason, expectedVersion: o.version, key: key));
    }
  }

  Future<void> _call(OrderView o) async {
    if (o.money.fee.customerProposed) {
      final int proposed = o.money.fee.estimateVnd ?? 0;
      final String? payer = await showDecision(
        context,
        title: 'Gọi shipper',
        text: 'Khách đã chủ động đề xuất tổng phí giao ${m10Money(proposed)} và khách là người trả khoản này. Quán không bị chuyển khoản phí hoặc tiền cảm ơn sang mình.',
        dismissible: true,
        actions: const <DialogAction>[DialogAction('Gọi shipper · Khách trả phí', 'CUSTOMER', kind: ButtonKind.primary, key: Key('call-payer-customer-proposed'))],
      );
      if (payer != null) await _callWith(o, payer, null);
      return;
    }
    final String? payer = await showDecision(
      context,
      title: 'Gọi shipper',
      text: 'Ai trả phí giao? Phí tính theo bảng giá khi gọi. Gọi shipper nghĩa là món đã chuẩn bị xong, sẵn sàng để shipper đến lấy.',
      dismissible: true,
      actions: const <DialogAction>[DialogAction('Khách trả phí', 'CUSTOMER', kind: ButtonKind.primary, key: Key('call-payer-customer')), DialogAction('Quán trả phí', 'SHOP', key: Key('call-payer-shop'))],
    );
    if (payer != null) {
      await _callWith(o, payer, null);
    }
  }

  /// The call; when the fee table cannot price this order the server says FEE_REQUIRED and the shop proposes a fee (the payer and the Shipper settle it).
  Future<void> _callWith(OrderView o, String payer, AgreedFeeProposal? fee) async {
    var needsFee = false;
    await act(fee == null ? 'call' : 'call-fee-${fee.amountVnd}-${fee.reasonCode}', (String key) async {
      try {
        await source.callShipper(o.orderId, feePayer: payer, agreedFee: fee, expectedVersion: o.version, key: key);
      } on M07Failure catch (failure) {
        if (<String>{'FEE_REQUIRED', 'PICKUP_PIN_MISSING', 'DROPOFF_PIN_MISSING', 'ROUTE_UNAVAILABLE', 'ROUTE_TIMEOUT', 'OUT_OF_PRICE_RANGE', 'POLICY_NOT_CONFIGURED'}.contains(failure.code)) {
          needsFee = true;
          if (mounted) m02Toast(context, _callQuoteFailure(failure.code));
          return;
        }
        rethrow;
      }
      await _fetcher.reload(quiet: true);
    }, onConflict: _fetcher.reload);
    if (needsFee && mounted) {
      final AgreedFeeProposal? proposal = await showFeeProposalDialog(context, payerIsCustomer: payer == 'CUSTOMER');
      if (proposal != null && mounted) {
        await _callWith(o, payer, proposal);
      }
    }
  }

  String _callQuoteFailure(String? code) => switch (code) {
        'PICKUP_PIN_MISSING' => 'Quán chưa có ghim lấy hàng; chưa thể tính tuyến.',
        'DROPOFF_PIN_MISSING' => 'Khách chưa chọn ghim điểm giao; chưa thể tính tuyến.',
        'ROUTE_TIMEOUT' => 'Tính tuyến hết thời gian chờ. Bạn có thể thử lại hoặc đề xuất phí.',
        'ROUTE_UNAVAILABLE' => 'Tạm thời không tìm được tuyến. Bạn có thể thử lại hoặc đề xuất phí.',
        'OUT_OF_PRICE_RANGE' => 'Tuyến nằm ngoài bảng giá; cần đề xuất phí thỏa thuận.',
        'POLICY_NOT_CONFIGURED' => 'Chưa có bảng giá; cần đề xuất phí thỏa thuận.',
        _ => 'Chưa tính được phí tự động; cần đề xuất phí thỏa thuận.',
      };

  Future<void> _cancel(OrderView o) async {
    final String? reason = await showReasonDialog(
      context,
      title: 'Hủy đơn món?',
      explanation: o.shopDelivery != null && (o.shopDelivery!.state.isActive) ? 'Đơn món và yêu cầu giao đang chờ lấy sẽ cùng kết thúc; hoa hồng shipper được giải phóng.' : 'Đơn món sẽ kết thúc và khách được báo.',
      confirmLabel: 'Hủy đơn món',
      reasonLabel: 'Lý do hủy',
    );
    if (reason != null) {
      await _run('cancel', (String key) => source.cancel(o.orderId, reason: reason, expectedVersion: o.version, key: key));
    }
  }

  Future<void> _close(OrderView o) async {
    final String? reason = await showReasonDialog(context, title: 'Đóng đơn "Không hoàn tất"?', explanation: 'Hàng đã được xử lý và không giao lại. Hệ thống chỉ ghi nhận, không tự hoàn tiền hay bồi thường.', confirmLabel: 'Đóng đơn', reasonLabel: 'Lý do');
    if (reason != null) {
      await _run('close', (String key) => source.closeNotCompleted(o.orderId, reason: reason, expectedVersion: o.version, key: key));
    }
  }

  Future<void> _decideAddressChange(OrderView o, bool accept, String? reason) async {
    await act('address-change-decide-$accept', (String key) async {
      await source.decideAddressChange(
        o.orderId,
        accept: accept,
        reason: reason,
        expectedVersion: o.addressChange?.version ?? 1,
        key: key,
      );
      await _fetcher.reload();
    }, onConflict: _fetcher.reload);
  }

  Future<void> _edit(OrderView o) async {
    final List<LineEdit>? changes = await showModalBottomSheet<List<LineEdit>>(context: context, isScrollControlled: true, backgroundColor: N11Colors.white, builder: (BuildContext sheet) => _EditSheet(order: o));
    if (changes != null && changes.isNotEmpty) {
      await _run('edit', (String key) => source.edit(o.orderId, changes: changes, expectedVersion: o.version, key: key));
    }
  }

  @override
  Widget build(BuildContext context) {
    final OrderView? o = _fetcher.value;
    return m07Page(
      o == null ? 'Chi tiết đơn' : 'Đơn ${o.code}',
      source.isSample,
      <Widget>[actionBanner(), m07Fetched<OrderView>(context, _fetcher, 'shop-order', _body)],
      bottom: o == null ? null : _bottom(o),
    );
  }

  Widget? _bottom(OrderView o) {
    final List<Widget> buttons = <Widget>[
      if (o.allowed('confirm')) N11Button(key: const Key('order-confirm'), label: o.edited ? 'Xác nhận đơn đã sửa' : 'Xác nhận đơn', loading: busy, onPressed: () => unawaited(_confirm(o))),
      if (o.allowed('edit') || o.allowed('reject'))
        OrderActionsBar(
          edit: o.allowed('edit') ? N11Button(key: const Key('order-edit'), label: 'Sửa đơn', icon: Icons.edit_outlined, kind: ButtonKind.secondary, onPressed: busy ? null : () => unawaited(_edit(o))) : null,
          destructive: o.allowed('reject') ? DangerButton(key: const Key('order-reject'), label: 'Từ chối đơn', outlined: false, onPressed: busy ? null : () => unawaited(_reject(o))) : null,
        ),
      if (o.allowed('call_shipper')) N11Button(key: const Key('order-call'), label: o.deliveries.isEmpty ? 'Gọi shipper' : 'Gọi lại shipper', loading: busy, onPressed: () => unawaited(_call(o))),
      if (o.allowed('close_not_completed')) N11Button(key: const Key('order-close'), label: 'Đóng đơn "Không hoàn tất"', kind: ButtonKind.secondary, onPressed: busy ? null : () => unawaited(_close(o))),
      if (o.allowed('cancel')) DangerButton(label: 'Hủy đơn món', onPressed: busy ? null : () => unawaited(_cancel(o))),
    ];
    if (buttons.isEmpty) {
      return null;
    }
    return Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: <Widget>[for (int i = 0; i < buttons.length; i++) Padding(padding: EdgeInsets.only(top: i == 0 ? 0 : N11Space.gap2), child: buttons[i])]);
  }

  /// The shop's incident guidance: the same widget as before, opened from the "?" in a sheet.
  Widget _guidance(OrderView o, DeliveryView? d, {required bool expanded}) => OrderIncidentGuidance(
        role: 'SHOP',
        orderStatus: o.status,
        deliveryState: d?.state.name,
        hasShipper: d?.assignment != null,
        customerPhone: o.recipient.phone,
        shipperPhone: d?.assignment?.shipperPhone,
        onCallCustomer: () => orderPhoneDialer.dial(o.recipient.phone),
        onCallShipper: d?.assignment?.shipperPhone != null ? () => orderPhoneDialer.dial(d!.assignment!.shipperPhone!) : null,
        incident: d?.incident,
        isAfterPickup: d != null && ['delivering', 'completed', 'failed'].contains(d.state.name),
        initiallyExpanded: expanded,
      );

  Future<void> _openGuidance(OrderView o, DeliveryView? d) => showModalBottomSheet<void>(
        context: context,
        isScrollControlled: true,
        backgroundColor: N11Colors.white,
        builder: (BuildContext sheet) => SafeArea(
          child: SingleChildScrollView(
            key: const Key('order-guidance-sheet'),
            padding: const EdgeInsets.all(N11Space.pad),
            child: _guidance(o, d, expanded: true),
          ),
        ),
      );

  /// The notes of the order that are not warnings: they sit behind the card's ⓘ and are read on tap (the warnings stay as banners).
  List<String> _orderNotes(OrderView o) => <String>[
        if (o.allowed('edit')) 'Đổi nội dung hoặc tăng tiền cần được khách đồng ý trước. Khi xác nhận đơn đã sửa, bạn phải ghi lý do.',
        if (o.display == DisplayStatus.delivering) 'Đơn này do khách đặt nên chỉ khách mới hủy được. Nếu shipper báo không giao được, hãy gọi khách và shipper để thống nhất.',
      ];

  Widget _body(OrderView o) {
    final DeliveryView? d = o.shopDelivery;
    final bool live = !o.ended;
    return vstack(<Widget>[
      // Issue #238: the customer replaced the content while the Order waited; this screen always shows the newest version (a confirm of an older one is refused).
      if (o.customerEdited && o.status == 'PENDING_CONFIRMATION')
        N11Banner(key: const Key('order-customer-edited'), kind: BannerKind.info, title: 'Khách vừa cập nhật đơn hàng', text: 'Nội dung đơn đã thay đổi (lần ${o.customerEditCount}). Hãy xem lại món, ghi chú và địa chỉ trước khi xác nhận.'),
      N11Card(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            // The order code is already the page title; the name is the customer's, shown as the customer's page shows the shop's.
            Row(
              children: <Widget>[
                Expanded(child: Text(o.recipient.name, key: const Key('order-recipient'), style: N11Text.h2)),
                if (_orderNotes(o).isNotEmpty) InfoHint(buttonKey: const Key('order-header-info'), tapSize: kTapMin, title: 'Ghi chú về đơn', message: _orderNotes(o).join('\n\n')),
                // The incident guidance: a small "?" beside the title, the same content in a sheet (no separate card in the page).
                Semantics(
                  button: true,
                  label: 'Hướng dẫn xử lý sự cố',
                  child: InkWell(
                    key: const Key('order-guidance-button'),
                    customBorder: const CircleBorder(),
                    onTap: () => unawaited(_openGuidance(o, d)),
                    child: SizedBox(
                      width: kTapMin,
                      height: kTapMin,
                      child: Center(
                        child: Container(
                          width: 24,
                          height: 24,
                          alignment: Alignment.center,
                          decoration: BoxDecoration(shape: BoxShape.circle, border: Border.all(color: N11Colors.ink2)),
                          child: Text('?', style: N11Text.caption.copyWith(fontWeight: FontWeight.w700, color: N11Colors.ink2)),
                        ),
                      ),
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 4),
            Align(alignment: Alignment.centerLeft, child: OrderStatusChip(o.display, endActor: o.endActor)),
            const SizedBox(height: 4),
            Text('Đặt lúc ${m10When(o.createdAt)}', style: N11Text.caption),
            if (o.isScheduled) Padding(padding: const EdgeInsets.only(top: 6), child: Row(children: <Widget>[const N11Chip('Đơn hẹn', kind: ChipKind.dark), const SizedBox(width: N11Space.gap2), Expanded(child: Text('Khách muốn nhận món lúc ${m10When(o.scheduledFor!)}', key: const Key('order-wanted'), style: N11Text.body))])),
            const Divider(height: N11Space.gap4, color: N11Colors.line),
            Row(
              children: <Widget>[
                Expanded(child: Text(o.money.expectedTotalVnd != null ? 'Tổng dự kiến' : 'Tiền món', style: N11Text.bodyStrong)),
                Text(m10Money(o.money.expectedTotalVnd ?? o.money.itemsVnd), key: const Key('order-total'), textAlign: TextAlign.right, style: N11Text.title.copyWith(fontSize: 20)),
              ],
            ),
          ],
        ),
      ),
      if (o.addressChange != null)
        AddressChangeBanner(
          request: o.addressChange!,
          canDecide: o.allowed('decide_address_change'),
          onAccept: busy ? null : () => _decideAddressChange(o, true, null),
          onReject: busy ? null : (String reason) => _decideAddressChange(o, false, reason),
        ),
      if (o.scheduleConflict) const N11Banner(key: Key('order-schedule-conflict'), kind: BannerKind.warn, title: 'Giờ hẹn nằm ngoài giờ hoạt động mới', text: 'Quán đã đổi lịch sau khi nhận đơn. Đơn vẫn giữ nguyên, không tự hủy — hãy liên hệ khách để xử lý.'),
      if (o.display == DisplayStatus.searchStopped) const N11Banner(key: Key('order-search-stopped'), kind: BannerKind.warn, title: 'Chưa tìm được shipper', text: 'Đơn món vẫn còn. Bạn có thể gọi lại shipper hoặc hủy đơn món.'),
      if (o.display == DisplayStatus.deliveryFailed && !o.allowed('call_shipper')) const N11Banner(key: Key('order-goods-out'), kind: BannerKind.error, title: 'Hàng chưa về quán', text: 'Giao thất bại. Khi hàng còn ở shipper hoặc chưa rõ thì chưa gọi lại được. Xác nhận hàng đã về hoặc đã xử lý ở phần giao hàng.'),
      // Same order as the customer's page: the Shipper (open, with "Gọi"), then the customer, then the incident guidance, the dishes, the money, the rest.
      if (d != null) _deliverySection(o, d),
      // The customer: the number on the ORDER (the one the customer typed for the recipient), never the account's number.
      OrderSection(
        id: 'customer',
        title: 'Khách / Người nhận',
        summary: [o.recipient.name, dialNumberText(o.recipient.phone) ?? ''].where((String s) => s.isNotEmpty).join(' · '),
        // Closed by default: the name and the number are in the header, the page reads at a glance. The name and the call stay in the header.
        initiallyExpanded: false,
        trailing: live ? QuickCall(phone: o.recipient.phone, who: 'khách') : null,
        builder: (BuildContext _) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: <Widget>[
          KeyValueRows(<(String, String)>[('Địa chỉ', o.recipient.addressText)]),
          if (o.note != null) Container(key: const Key('order-customer-note'), margin: const EdgeInsets.only(top: 6), padding: const EdgeInsets.all(N11Space.gap2), decoration: BoxDecoration(color: N11Colors.yellowFaint, borderRadius: BorderRadius.circular(kRadiusControl)), child: Text('Ghi chú của khách: ${o.note}', style: N11Text.body))
        ]),
      ),
      OrderSection(id: 'items', title: 'Món đã đặt', summary: orderLinesSummary(o.items, o.money.itemsVnd), initiallyExpanded: live, builder: (BuildContext _) => OrderLinesBody(key: const Key('m10-lines'), lines: o.items, compact: true)),
      OrderSection(
        id: 'money',
        title: 'Tiền món và phí giao',
        summary: orderMoneySummary(o.money),
        initiallyExpanded: true,
        info: InfoHint(buttonKey: const Key('order-money-info'), tapSize: kTapMin, title: 'Tiền món và phí giao', message: '$kManualPaidNote\n\n$kDirectPayNote'),
        builder: (BuildContext _) => OrderMoneyBody(key: const Key('m10-money'), money: o.money, edited: o.edited, showNotes: false, compact: true, rejected: o.display == DisplayStatus.rejected),
      ),
      OrderSection(id: 'other', title: 'Thông tin khác', summary: 'Đặt lúc ${m10When(o.createdAt)}', builder: (BuildContext _) => _otherInfo(o, d)),
      if (d != null || o.recipient.hasPin)
        OrderSection(
          id: 'map',
          title: 'Bản đồ giao hàng',
          summary: !live
              ? 'Xem bản đồ · Đơn đã kết thúc'
              : d?.location != null
                  ? 'Xem bản đồ · Đang theo dõi shipper'
                  : 'Xem bản đồ · Chưa có vị trí shipper',
          info: InfoHint(buttonKey: const Key('order-map-info'), tapSize: kTapMin, title: 'Bản đồ giao hàng', message: 'Vị trí shipper chỉ hiện khi shipper đang giữ đơn và đã chia sẻ vị trí. Khi đơn đã kết thúc, bản đồ chỉ còn các điểm đã lưu.'),
          // Closed by default: the heavy map is not built until the shop asks for it.
          builder: (BuildContext _) => OrderMapCard(
            framed: false,
            showHints: false,
            pickupLat: d?.pickup.lat,
            pickupLng: d?.pickup.lng,
            dropoffLat: d?.recipient.lat ?? o.recipient.lat,
            dropoffLng: d?.recipient.lng ?? o.recipient.lng,
            location: o.ended ? null : d?.location,
            mapBuilder: widget.mapBuilder ?? widget.runtime.mapBuilder,
            ended: o.ended,
            who: 'shipper',
            route: o.route,
            legacyReferenceOnly: o.legacyReferenceOnly,
          ),
        ),
      if (_chat != null)
        ListenableBuilder(
          listenable: _chat!,
          builder: (BuildContext context, Widget? _) => OrderSection(id: 'chat', title: 'Trao đổi đơn hàng', summary: _chat!.summary, initiallyExpanded: true, builder: (BuildContext _) => OrderChatPanel(controller: _chat!)),
        ),
    ]);
  }

  /// Times that really happened (from the order and its delivery) and the route distance only when it is a measured route; nothing is guessed.
  Widget _otherInfo(OrderView o, DeliveryView? d) {
    final DateTime? pickedUp = d?.assignment?.pickedUpAt;
    final int? distance = d != null && d.fee.basis == 'ROUTE' ? d.fee.distanceM : null;
    return KeyValueRows(<(String, String)>[
      ('Thời gian đặt', m10When(o.createdAt)),
      if (o.confirmedAt != null) ('Quán xác nhận', m10When(o.confirmedAt!)),
      if (pickedUp != null) ('Shipper lấy hàng', m10When(pickedUp)),
      if (o.endedAt != null) (o.display == DisplayStatus.completed ? 'Hoàn thành' : 'Kết thúc', m10When(o.endedAt!)),
      if (distance != null) ('Khoảng cách đường đi', '${(distance / 1000).toStringAsFixed(1)} km'),
    ]);
  }

  /// The current call for a Shipper, read and acted on inside the order: there is no second page for it. Its card is the Shipper block (open, with "Gọi"),
  /// the status and the cancel of the request sit under it (compact panel); a second or later call is named in its summary. Earlier calls are milestones of
  /// "Trao đổi đơn hàng".
  Widget _deliverySection(OrderView o, DeliveryView d) {
    final ShopDeliverySource? source = widget.deliveries;
    if (source == null) {
      // Without the delivery source there is no panel: the Shipper's card still shows the same name, the number and the call.
      final AssignmentView? a = d.assignment;
      if (a == null) {
        return const SizedBox.shrink();
      }
      final String calls = o.deliveries.length > 1 ? ' · Lần gọi shipper thứ ${o.deliveries.length}' : '';
      return OrderSection(
        id: 'shipper',
        title: 'Shipper',
        summary: '${a.shipperName} · ${d.state.label}$calls',
        initiallyExpanded: true,
        trailing: QuickCall(phone: a.shipperPhone, who: 'shipper'),
        builder: (BuildContext _) => ContactRow(name: a.shipperName, detail: a.plateNumber == null ? null : 'Biển số ${a.plateNumber}', phone: a.shipperPhone, who: 'shipper', showCall: false),
      );
    }
    return Column(
      key: const Key('order-delivery'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: <Widget>[
        ShopDeliveryPanel(
          source: source,
          delivery: d,
          onChanged: () => _fetcher.reload(quiet: true),
          mapBuilder: widget.mapBuilder ?? widget.runtime.mapBuilder,
          showLocation: false,
          allowCancel: true,
          compact: true,
          callCount: o.deliveries.length,
          feedbackSlot: widget.runtime.feedback == null ? null : shopDeliveryFeedbackSlot(source: widget.runtime.feedback!, picker: widget.runtime.picker ?? const NoImagePicker()),
        ),
      ],
    );
  }
}

class _EditSheet extends StatefulWidget {
  const _EditSheet({required this.order});

  final OrderView order;

  @override
  State<_EditSheet> createState() => _EditSheetState();
}

class _EditSheetState extends State<_EditSheet> {
  late final Map<String, int> _qty = <String, int>{for (final OrderLine l in widget.order.items) l.lineId: l.quantity};
  late final Map<String, TextEditingController> _price = <String, TextEditingController>{for (final OrderLine l in widget.order.items) l.lineId: TextEditingController(text: l.unitPriceVnd.toString())};
  final Set<String> _removed = <String>{};

  @override
  void dispose() {
    for (final TextEditingController c in _price.values) {
      c.dispose();
    }
    super.dispose();
  }

  List<LineEdit> _changes() {
    final List<LineEdit> out = <LineEdit>[];
    for (final OrderLine l in widget.order.items) {
      if (l.removed) {
        continue;
      }
      if (_removed.contains(l.lineId)) {
        out.add(LineEdit(lineId: l.lineId, remove: true));
        continue;
      }
      final int? price = int.tryParse(_price[l.lineId]!.text.replaceAll(RegExp(r'[^0-9]'), ''));
      final int? q = _qty[l.lineId];
      if ((q != null && q != l.quantity) || (price != null && price != l.unitPriceVnd)) {
        out.add(LineEdit(lineId: l.lineId, quantity: q != l.quantity ? q : null, priceVnd: price != null && price != l.unitPriceVnd ? price : null));
      }
    }
    return out;
  }

  @override
  Widget build(BuildContext context) {
    final List<LineEdit> changes = _changes();
    return Form(
        child: Padding(
      padding: EdgeInsets.fromLTRB(N11Space.pad, N11Space.gap4, N11Space.pad, MediaQuery.of(context).viewInsets.bottom + N11Space.gap4),
      child: SingleChildScrollView(
        child: Column(
          key: const Key('edit-sheet'),
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: <Widget>[
            const Text('Sửa đơn', style: N11Text.h2),
            const SizedBox(height: N11Space.gap2),
            const ReasonNote('Chỉ sửa sau khi đã liên hệ và được khách đồng ý. Sau khi xác nhận, món và tiền món bị khóa.'),
            for (final OrderLine l in widget.order.items.where((OrderLine l) => !l.removed))
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 6),
                child: _removed.contains(l.lineId)
                    ? Row(children: <Widget>[Expanded(child: Text('${l.name} — sẽ bỏ khỏi đơn', style: N11Text.body.copyWith(decoration: TextDecoration.lineThrough))), TextButton(key: Key('edit-undo-${l.lineId}'), onPressed: () => setState(() => _removed.remove(l.lineId)), child: const Text('Giữ lại'))])
                    : Column(crossAxisAlignment: CrossAxisAlignment.start, children: <Widget>[
                        Text(l.name, style: N11Text.bodyStrong),
                        if ((l.note ?? '').trim().isNotEmpty) Text('Ghi chú: ${l.note!.trim()}', key: Key('edit-note-${l.lineId}'), style: N11Text.caption),
                        Row(children: <Widget>[
                          IconButton(key: Key('edit-minus-${l.lineId}'), tooltip: 'Giảm số lượng ${l.name}', onPressed: (_qty[l.lineId] ?? 1) > 1 ? () => setState(() => _qty[l.lineId] = _qty[l.lineId]! - 1) : null, icon: const Icon(Icons.remove_circle_outline)),
                          Text('${_qty[l.lineId]}', key: Key('edit-qty-${l.lineId}'), style: N11Text.bodyStrong),
                          IconButton(key: Key('edit-plus-${l.lineId}'), tooltip: 'Tăng số lượng ${l.name}', onPressed: () => setState(() => _qty[l.lineId] = _qty[l.lineId]! + 1), icon: const Icon(Icons.add_circle, color: N11Colors.yellowStrong)),
                          const SizedBox(width: N11Space.gap2),
                          Expanded(
                              child: N11Field(
                                  validator: (String value) {
                                    final int? price = int.tryParse(value.replaceAll(RegExp(r'[^0-9]'), ''));
                                    return price == null || price < 1 || price > 99999999 ? 'Đơn giá cần từ 1 đến 99.999.999đ.' : null;
                                  },
                                  fieldKey: Key('edit-price-${l.lineId}'),
                                  label: 'Đơn giá (đ)',
                                  controller: _price[l.lineId]!,
                                  keyboard: TextInputType.number,
                                  maxLength: 9,
                                  onChanged: () => setState(() {}))),
                          IconButton(key: Key('edit-remove-${l.lineId}'), tooltip: 'Bỏ món', onPressed: () => setState(() => _removed.add(l.lineId)), icon: const Icon(Icons.delete_outline, color: N11Colors.error)),
                        ]),
                      ]),
              ),
            const SizedBox(height: N11Space.gap3),
            N11Button(key: const Key('edit-save'), validate: true, label: 'Lưu thay đổi', onPressed: changes.isEmpty ? null : () => Navigator.of(context).pop(changes)),
            const SizedBox(height: N11Space.gap2),
            N11Button(key: const Key('edit-back'), label: 'Quay lại', kind: ButtonKind.secondary, onPressed: () => Navigator.of(context).pop()),
          ],
        ),
      ),
    ));
  }
}
