import '../address_change/address_change_widgets.dart';
import '../guidance/order_incident_guidance.dart';

import 'dart:async';

import '../m02/availability_refresh.dart';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../account/account_views.dart';
import '../account/api_client.dart';
import '../account/models.dart';
import '../account/session_controller.dart';
import '../addresses/address_controller.dart';
import '../addresses/address_models.dart';
import '../addresses/address_location_picker.dart';
import '../addresses/shared_address_flow.dart';
import '../m02/m02_widgets.dart';
import '../m02/route_distance.dart';
import '../m02/shop_contact.dart';
import '../m07/m07_customer_views.dart';
import '../m07/m07_models.dart';
import '../m07/m07_source.dart';
import '../m11/m11_entries.dart';
import '../m07/m07_widgets.dart';
import '../tokens.dart';
import '../widgets/components.dart';
import '../widgets/form_feedback.dart';
import '../guide/guide_controller.dart';
import 'm10_cart.dart';
import 'm10_common.dart';
import 'customer_order_progress.dart';
import 'm10_models.dart';
import 'm10_order_edit.dart';
import 'm10_source.dart';
import 'own_shop.dart';
import 'order_chat_models.dart';
import 'order_chat_view.dart';
import 'order_sections.dart';

class DishStepper extends StatelessWidget {
  const DishStepper({
    super.key,
    required this.cart,
    required this.shopId,
    required this.shopName,
    required this.itemId,
    required this.name,
    required this.priceVnd,
    this.canOrder,
  });

  final bool Function()? canOrder;

  final CartController cart;
  final String shopId;
  final String shopName;
  final String itemId;
  final String name;
  final int priceVnd;

  Future<void> _add(BuildContext context) async {
    if (canOrder != null && !canOrder!()) {
      m02Toast(context, 'Đăng nhập tài khoản khách để đặt món.');
      return;
    }
    if (await cart.ownsShop(shopId)) {
      if (context.mounted) {
        m02Toast(context, kOwnShopText);
      }
      return;
    }
    if (!context.mounted) {
      return;
    }
    var replace = false;
    if (cart.needsReplace(shopId)) {
      final String? choice = await showDecision(
        context,
        title: 'Thay giỏ hàng?',
        text:
            'Giỏ đang có món của ${cart.shopName}. Mỗi giỏ chỉ đặt từ một quán. Bạn muốn xóa giỏ cũ và bắt đầu giỏ mới ở $shopName?',
        actions: const <DialogAction>[
          DialogAction('Giữ giỏ cũ', 'keep', key: Key('cart-replace-keep')),
          DialogAction(
            'Thay giỏ',
            'replace',
            kind: ButtonKind.primary,
            key: Key('cart-replace-yes'),
          ),
        ],
      );
      if (choice != 'replace') {
        return;
      }
      replace = true;
    }
    await cart.add(
      shopId: shopId,
      shopName: shopName,
      itemId: itemId,
      name: name,
      priceVnd: priceVnd,
      replace: replace,
    );
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: cart,
      builder: (BuildContext context, Widget? _) {
        final int q = cart.shopId == shopId ? cart.quantityOf(itemId) : 0;
        if (q == 0) {
          return SizedBox(
            width: kTapMin,
            height: kTapMin,
            child: GuideAnchor(
              id: 'dish-add',
              child: IconButton(
                key: Key('dish-add-$itemId'),
                tooltip: 'Thêm $name vào giỏ',
                onPressed: () => unawaited(_add(context)),
                style: IconButton.styleFrom(backgroundColor: N11Colors.yellow),
                icon: const Icon(Icons.add, color: N11Colors.black),
              ),
            ),
          );
        }
        return Row(
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            SizedBox(
              width: kTapMin,
              height: kTapMin,
              child: IconButton(
                key: Key('dish-minus-$itemId'),
                tooltip: 'Bớt $name',
                onPressed: () => unawaited(cart.decrease(itemId)),
                icon: const Icon(Icons.remove_circle_outline),
              ),
            ),
            ConstrainedBox(
              constraints: const BoxConstraints(minWidth: 24),
              child: Text(
                '$q',
                key: Key('dish-qty-$itemId'),
                textAlign: TextAlign.center,
                style: N11Text.bodyStrong,
              ),
            ),
            SizedBox(
              width: kTapMin,
              height: kTapMin,
              child: IconButton(
                key: Key('dish-plus-$itemId'),
                tooltip: 'Thêm $name',
                onPressed: () => unawaited(_add(context)),
                icon: const Icon(Icons.add_circle, color: N11Colors.black),
              ),
            ),
          ],
        );
      },
    );
  }
}

Future<void> showDishSheet(
  BuildContext context, {
  required CartController cart,
  required String shopId,
  required String shopName,
  required String itemId,
  required String name,
  required int priceVnd,
  String? description,
  bool Function()? canAdd,
}) async {
  if (await cart.ownsShop(shopId)) {
    if (context.mounted) {
      m02Toast(context, kOwnShopText);
    }
    return;
  }
  if (!context.mounted) {
    return;
  }
  var replace = false;
  if (cart.needsReplace(shopId)) {
    final String? choice = await showDecision(
      context,
      title: 'Thay giỏ hàng?',
      text:
          'Giỏ đang có món của ${cart.shopName}. Mỗi giỏ chỉ đặt từ một quán. Bạn muốn xóa giỏ cũ và bắt đầu giỏ mới ở $shopName?',
      actions: const <DialogAction>[
        DialogAction('Giữ giỏ cũ', 'keep'),
        DialogAction(
          'Thay giỏ',
          'replace',
          kind: ButtonKind.primary,
          key: Key('cart-replace-yes'),
        ),
      ],
    );
    if (choice != 'replace' || !context.mounted) {
      return;
    }
    replace = true;
  }
  if (!context.mounted) {
    return;
  }
  await showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: N11Colors.white,
    builder: (BuildContext sheet) => _DishSheet(
      cart: cart,
      shopId: shopId,
      shopName: shopName,
      itemId: itemId,
      name: name,
      priceVnd: priceVnd,
      replace: replace,
      description: description,
      canAdd: canAdd,
    ),
  );
}

class _DishSheet extends StatefulWidget {
  const _DishSheet({
    required this.cart,
    required this.shopId,
    required this.shopName,
    required this.itemId,
    required this.name,
    required this.priceVnd,
    required this.replace,
    this.description,
    this.canAdd,
  });

  final CartController cart;
  final String shopId;
  final String shopName;
  final String itemId;
  final String name;
  final int priceVnd;
  final bool replace;
  final String? description;
  final bool Function()? canAdd;

  @override
  State<_DishSheet> createState() => _DishSheetState();
}

class _DishSheetState extends State<_DishSheet> {
  final TextEditingController _note = TextEditingController();
  int _qty = 1;
  bool _adding = false;

  @override
  void dispose() {
    _note.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Form(
      child: SingleChildScrollView(
        child: Padding(
          padding: EdgeInsets.fromLTRB(
            N11Space.pad,
            N11Space.gap4,
            N11Space.pad,
            MediaQuery.of(context).viewInsets.bottom + N11Space.gap4,
          ),
          child: Column(
            key: const Key('dish-sheet'),
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: <Widget>[
              Text(widget.name, style: N11Text.h2),
              Text(m10Money(widget.priceVnd), style: N11Text.bodyStrong),
              ExpandableDishDescription(text: widget.description),
              const SizedBox(height: N11Space.gap3),
              Row(
                children: <Widget>[
                  const Expanded(child: Text('Số lượng', style: N11Text.label)),
                  IconButton(
                    key: const Key('sheet-minus'),
                    tooltip: 'Giảm số lượng ${widget.name}',
                    onPressed:
                        _qty > 1 ? () => setState(() => _qty -= 1) : null,
                    icon: const Icon(Icons.remove_circle_outline),
                  ),
                  Text(
                    '$_qty',
                    key: const Key('sheet-qty'),
                    style: N11Text.bodyStrong,
                  ),
                  IconButton(
                    key: const Key('sheet-plus'),
                    tooltip: 'Tăng số lượng ${widget.name}',
                    onPressed:
                        _qty < 99 ? () => setState(() => _qty += 1) : null,
                    icon: const Icon(
                      Icons.add_circle,
                      color: N11Colors.yellowStrong,
                    ),
                  ),
                ],
              ),
              N11Field(
                fieldKey: const Key('sheet-note'),
                label: 'Ghi chú cho món',
                controller: _note,
                maxLength: 200,
                optionalLabel: true,
                placeholder: 'Ví dụ: ít cay, không hành',
              ),
              const SizedBox(height: N11Space.gap3),
              N11Button(
                key: const Key('sheet-add'),
                validate: true,
                loading: _adding,
                label: 'Thêm vào giỏ · ${m10Money(widget.priceVnd * _qty)}',
                onPressed: () async {
                  if (_adding) {
                    return;
                  }
                  if (widget.canAdd != null && !widget.canAdd!()) {
                    m02Toast(
                      context,
                      'Trạng thái quán đã thay đổi. Vui lòng tải lại quán.',
                    );
                    return;
                  }
                  final NavigatorState navigator = Navigator.of(context);
                  final ModalRoute<Object?>? route = ModalRoute.of(context);
                  setState(() => _adding = true);
                  try {
                    await widget.cart.add(
                      shopId: widget.shopId,
                      shopName: widget.shopName,
                      itemId: widget.itemId,
                      name: widget.name,
                      priceVnd: widget.priceVnd,
                      note: _note.text,
                      by: _qty,
                      replace: widget.replace,
                    );
                  } finally {
                    if (mounted) {
                      setState(() => _adding = false);
                    }
                  }
                  if (mounted && (route?.isCurrent ?? false)) {
                    navigator.pop();
                  }
                },
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class ExpandableDishDescription extends StatefulWidget {
  const ExpandableDishDescription({super.key, this.text});
  final String? text;
  @override
  State<ExpandableDishDescription> createState() =>
      _ExpandableDishDescriptionState();
}

class _ExpandableDishDescriptionState extends State<ExpandableDishDescription> {
  bool expanded = false;
  @override
  Widget build(BuildContext context) {
    final String text = widget.text ?? '';
    if (text.trim().isEmpty) return const SizedBox.shrink();
    return LayoutBuilder(
      builder: (context, constraints) {
        final TextPainter measure = TextPainter(
          text: TextSpan(text: text, style: N11Text.body),
          maxLines: 3,
          textDirection: Directionality.of(context),
        )..layout(maxWidth: constraints.maxWidth);
        final bool long = measure.didExceedMaxLines;
        measure.dispose();
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            const SizedBox(height: 12),
            Text(
              text,
              key: const Key('dish-description-text'),
              style: N11Text.body,
              maxLines: expanded ? null : 3,
              overflow: expanded ? null : TextOverflow.ellipsis,
            ),
            if (long)
              TextButton(
                key: const Key('dish-description-expand'),
                onPressed: () => setState(() => expanded = !expanded),
                child: Text(expanded ? 'Thu gọn' : 'Xem thêm'),
              ),
          ],
        );
      },
    );
  }
}

class CartBar extends StatelessWidget {
  const CartBar(
      {super.key,
      required this.runtime,
      required this.shopId,
      this.addresses,
      this.session,
      this.isPreviewMode = false});

  final OrderRuntime runtime;
  final String shopId;
  final AddressBookController? addresses;
  final SessionController? session;
  final bool isPreviewMode;

  @override
  Widget build(BuildContext context) {
    final CartController cart = runtime.cart;
    return ListenableBuilder(
      listenable: cart,
      builder: (BuildContext context, Widget? _) {
        if (cart.isEmpty || cart.shopId != shopId) {
          return const SizedBox.shrink();
        }
        return Material(
          elevation: 6,
          borderRadius: BorderRadius.circular(kRadiusControl),
          color: Colors.transparent,
          child: GuideAnchor(
            id: 'cart-bar',
            child: N11Button(
              key: const Key('cart-bar'),
              label:
                  '${cart.count} món • ${m10Money(cart.itemsVnd)} — Xem giỏ hàng',
              icon: Icons.shopping_basket_outlined,
              onPressed: () => Navigator.of(context).push(n11Route(CartScreen(
                  runtime: runtime,
                  addresses: addresses ?? runtime.addresses,
                  session: session ?? runtime.session,
                  isPreviewMode: isPreviewMode))),
            ),
          ),
        );
      },
    );
  }
}

const String _earlierArrived =
    'Đơn gửi trước đó đã tới quán. Xem trong mục Đơn hàng.';

class CartScreen extends StatefulWidget {
  const CartScreen(
      {super.key,
      required this.runtime,
      this.addresses,
      this.session,
      this.isPreviewMode = false});

  final OrderRuntime runtime;
  final AddressBookController? addresses;
  final SessionController? session;
  final bool isPreviewMode;

  @override
  State<CartScreen> createState() => _CartScreenState();
}

class _CartScreenState extends State<CartScreen> {
  CartController get cart => widget.runtime.cart;
  String? _checkedShop;
  bool? _ownShop;

  @override
  void initState() {
    super.initState();
    cart.freshness.observe();
    cart.addListener(_checkOwnShop);
    _checkOwnShop();
    unawaited(cart.load());
    unawaited(_settleArrived());
  }

  Future<void> _settleArrived() async {
    final int? epoch =
        (widget.session ?? widget.runtime.session)?.sessionEpoch;
    if (!await widget.runtime.settleArrived(epoch) || !mounted) return;
    widget.runtime.unseenArrivals.remove(epoch);
    m02Toast(context, _earlierArrived);
  }

  @override
  void dispose() {
    cart.removeListener(_checkOwnShop);
    super.dispose();
  }

  void _checkOwnShop() {
    final String? shop = cart.shopId;
    if (shop == _checkedShop) {
      return;
    }
    _checkedShop = shop;
    _ownShop = null;
    if (shop == null) {
      return;
    }
    unawaited(cart.ownsShop(shop).then((bool own) {
      if (mounted && _checkedShop == shop) {
        setState(() => _ownShop = own);
      }
    }));
  }

  Widget _cartLine(DraftLine line) => LayoutBuilder(
        builder: (BuildContext context, BoxConstraints constraints) {
          final Widget details = Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              Text(
                line.name,
                style: N11Text.bodyStrong.copyWith(
                  decoration: cart.isUnavailable(line)
                      ? TextDecoration.lineThrough
                      : null,
                ),
              ),
              if (line.note != null)
                Text('Ghi chú: ${line.note}', style: N11Text.caption),
              Text(
                cart.isUnavailable(line)
                    ? 'Không còn bán'
                    : m10Money(line.priceVnd),
                style: N11Text.bodyStrong.copyWith(
                  color: cart.isUnavailable(line)
                      ? N11Colors.error
                      : N11Colors.black,
                ),
              ),
            ],
          );
          final Widget controls = Row(
            mainAxisSize: MainAxisSize.min,
            children: <Widget>[
              IconButton(
                key: Key('cart-minus-${line.itemId}'),
                tooltip: 'Bớt',
                onPressed: () =>
                    unawaited(cart.setQuantity(line, line.quantity - 1)),
                icon: const Icon(Icons.remove_circle_outline),
              ),
              Text(
                '${line.quantity}',
                key: Key('cart-qty-${line.itemId}'),
                style: N11Text.bodyStrong,
              ),
              IconButton(
                key: Key('cart-plus-${line.itemId}'),
                tooltip: 'Thêm',
                onPressed: () =>
                    unawaited(cart.setQuantity(line, line.quantity + 1)),
                icon: const Icon(Icons.add_circle, color: N11Colors.black),
              ),
              IconButton(
                key: Key('cart-remove-${line.itemId}'),
                tooltip: 'Xóa khỏi giỏ',
                onPressed: () => unawaited(cart.setQuantity(line, 0)),
                icon: const Icon(Icons.delete_outline, color: N11Colors.error),
              ),
            ],
          );
          final bool stacked = constraints.maxWidth < 320 ||
              MediaQuery.textScalerOf(context).scale(16) > 21;
          return Padding(
            padding: const EdgeInsets.symmetric(vertical: N11Space.gap2),
            child: stacked
                ? Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: <Widget>[
                      details,
                      const SizedBox(height: N11Space.gap2),
                      Align(alignment: Alignment.centerRight, child: controls),
                    ],
                  )
                : Row(
                    children: <Widget>[
                      Expanded(child: details),
                      controls,
                    ],
                  ),
          );
        },
      );

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: cart,
      builder: (BuildContext context, Widget? _) {
        final bool sample = widget.runtime.customer.isSample;
        if (cart.isEmpty) {
          return m07Page('Giỏ hàng', sample, const <Widget>[
            EmptyState(
              key: Key('cart-empty'),
              icon: Icons.shopping_basket_outlined,
              title: 'Giỏ hàng trống',
              text: 'Chọn món ở trang quán để thêm vào giỏ.',
            ),
          ]);
        }
        return m07Page(
          'Giỏ hàng',
          sample,
          <Widget>[
            N11Card(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  Row(
                    children: <Widget>[
                      const Icon(
                        Icons.storefront_outlined,
                        size: 20,
                        color: N11Colors.ink2,
                      ),
                      const SizedBox(width: N11Space.gap2),
                      Expanded(
                        child: Text(
                          cart.shopName,
                          key: const Key('cart-shop'),
                          style: N11Text.h2,
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: N11Space.gap2),
                  Text(
                    cart.availabilityStale
                        ? 'Chưa cập nhật trạng thái quán'
                        : cart.online
                            ? 'Đang mở cửa'
                            : 'Đã đóng cửa',
                    key: const Key('cart-shop-availability'),
                    style: N11Text.caption,
                  ),
                ],
              ),
            ),
            if (cart.availabilityStale)
              TextButton(onPressed: cart.load, child: const Text('Thử lại')),
            if (cart.failure != null)
              N11Banner(
                key: const Key('cart-unsaved'),
                kind: BannerKind.warn,
                title: 'Chưa lưu được giỏ',
                text: switch (cart.failure?.code) {
                  'ORDER_CART_CHANGED' =>
                    'Món vừa thêm không còn bán nên đã được bỏ khỏi giỏ.',
                  'ORDER_SHOP_NOT_OPEN' =>
                    'Quán đang không nhận đơn nên thay đổi vừa rồi chưa được lưu.',
                  _ =>
                    'Giỏ trên máy có thể mới hơn giỏ trên máy chủ. Sẽ lưu lại khi có mạng.',
                },
                icon: Icons.cloud_off_outlined,
              ),
            if (_ownShop == true)
              const N11Banner(
                key: Key('cart-own-shop'),
                kind: BannerKind.error,
                title: 'Không đặt được món của quán mình',
                text: kOwnShopText,
              ),
            if (cart.hasUnavailable)
              const N11Banner(
                key: Key('cart-unavailable'),
                kind: BannerKind.error,
                title: 'Có món không còn bán',
                text: 'Hãy xóa các món đó khỏi giỏ rồi tiếp tục.',
              ),
            N11Card(
              child: Column(
                children: <Widget>[
                  for (final DraftLine l in cart.lines) _cartLine(l),
                ],
              ),
            ),
            N11Card(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: <Widget>[
                  const Text('Tạm tính', style: N11Text.h2),
                  const SizedBox(height: N11Space.gap3),
                  KeyValueRows(
                    <(String, String)>[
                      ('Tiền món', m10Money(cart.itemsVnd)),
                      (
                        'Phí giao (dự tính)',
                        cart.feeEstimateVnd == null
                            ? 'Chưa có bảng giá'
                            : m10Money(cart.feeEstimateVnd!),
                      ),
                      if (cart.feeEstimateVnd != null)
                        (
                          'Tổng dự kiến',
                          m10Money(cart.itemsVnd + cart.feeEstimateVnd!),
                        ),
                    ],
                    valueKeys: const <String, Key>{
                      'Tiền món': Key('cart-total'),
                      'Phí giao (dự tính)': Key('cart-fee-estimate'),
                      'Tổng dự kiến': Key('cart-expected-total'),
                    },
                    responsive: true,
                  ),
                ],
              ),
            ),
            ReasonNote(
              cart.feeEstimateVnd == null ? kNoFeeNote : kFeeEstimateNote,
              icon: Icons.warning_amber_rounded,
            ),
          ],
          bottom: Column(
            mainAxisSize: MainAxisSize.min,
            children: <Widget>[
              GuideAnchor(
                id: 'cart-continue',
                enabled: !(widget.isPreviewMode ||
                    _ownShop != false ||
                    cart.hasUnavailable ||
                    cart.availabilityStale),
                child: N11Button(
                key: const Key('cart-continue'),
                label: cart.feeEstimateVnd == null
                    ? 'Tiếp tục'
                    : 'Tiếp tục · ${m10Money(cart.itemsVnd + cart.feeEstimateVnd!)}',
                onPressed: widget.isPreviewMode ||
                        _ownShop != false ||
                        cart.hasUnavailable ||
                        cart.availabilityStale
                    ? null
                    : () => Navigator.of(context).push(
                          n11Route(
                            CheckoutScreen(
                              runtime: widget.runtime,
                              addresses:
                                  widget.addresses ?? widget.runtime.addresses,
                              session: widget.session ?? widget.runtime.session,
                            ),
                          ),
                        ),
              ),
              ),
              const SizedBox(height: N11Space.gap2),
              N11Link(
                'Xóa giỏ hàng',
                key: const Key('cart-clear'),
                onPressed: () async {
                  final bool yes = await showConfirmDialog(
                    context,
                    title: 'Xóa giỏ hàng?',
                    content: const Text('Tất cả món trong giỏ sẽ bị xóa.'),
                    confirmLabel: 'Xóa giỏ',
                  );
                  if (yes) {
                    await cart.clear();
                  }
                },
              ),
            ],
          ),
        );
      },
    );
  }
}

class CheckoutScreen extends StatefulWidget {
  const CheckoutScreen({
    super.key,
    required this.runtime,
    this.addresses,
    this.session,
    this.pinPicker,
  });

  final OrderRuntime runtime;
  final AddressBookController? addresses;
  final SessionController? session;

  final M07PinPickerBuilder? pinPicker;

  @override
  State<CheckoutScreen> createState() => _CheckoutScreenState();
}

enum _Attempt { none, sending, unknown }

class _CheckoutScreenState extends State<CheckoutScreen> {
  final TextEditingController _name = TextEditingController();
  final TextEditingController _phone = TextEditingController();
  final TextEditingController _note = TextEditingController();
  final TextEditingController _deliveryNote = TextEditingController();
  final TextEditingController _typed = TextEditingController();
  DraftAddress? _address;
  bool _typedMode = false;
  DateTime? _scheduled;
  CheckoutPreview? _preview;
  M07Failure? _failure;
  bool _previewing = false;
  bool _previewFresh = false;
  int _previewEpoch = 0;
  bool _cartReloading = false;
  bool _cartReloadFailed = false;
  int _cartSeen = -1;
  late final AvailabilityRefresh _freshness = AvailabilityRefresh(
    refresh: _check,
    invalidate: () {
      if (mounted) setState(() => _previewFresh = false);
    },
  );
  bool _changed = false;
  _Attempt _attempt = _Attempt.none;
  String _clientRef = newIdempotencyKey();
  String _key = newIdempotencyKey();
  double? _pinLat;
  double? _pinLng;
  bool _tipOn = false;
  int _tipVnd = 0;
  int? _baseFee;
  Timer? _tipDebounce;
  CheckoutDraft? _sendingDraft;
  CheckoutPreview? _sendingPreview;
  bool _lookingUp = false;
  PendingCheckout? _resumed;

  bool get _locked =>
      _attempt == _Attempt.sending ||
      _attempt == _Attempt.unknown ||
      _lookingUp;

  CartController get cart => widget.runtime.cart;
  CustomerOrderSource get source => widget.runtime.customer;

  @override
  void initState() {
    super.initState();
    _freshness.observe();
    _cartSeen = cart.generation;
    cart.addListener(_onCartChanged);
    final Identity? who = widget.session?.identity;
    _name.text = who?.profile.fullName ?? '';
    _phone.text =
        who == null ? '' : '0${who.phoneNormalized.replaceFirst('+84', '')}';
    final DeliveryAddress? book = widget.addresses?.defaultAddress;
    if (book != null) {
      _address = _fromBook(book);
      _name.text = book.recipientName ?? '';
      _phone.text = '0${book.contactPhone.replaceFirst('+84', '')}';
      _deliveryNote.text = book.deliveryNote ?? '';
    }
    final PendingCheckout? earlier = _earlierSendOfCart();
    if (earlier != null) {
      _resumed = earlier;
      _attempt = _Attempt.unknown;
      _sendingDraft = earlier.draft;
      _sendingPreview = earlier.preview;
      _clientRef = earlier.clientRef;
      _key = earlier.key;
    }
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_resumed != null) {
        unawaited(_lookup());
        return;
      }
      unawaited(_check());
      unawaited(_findEarlier());
    });
  }

  PendingCheckout? _earlierSendOfCart() {
    for (final PendingCheckout p
        in widget.runtime.pendingOf(_sessionEpoch).reversed) {
      if (cart.holds(p.draft)) return p;
    }
    return null;
  }

  int? get _sessionEpoch =>
      (widget.session ?? widget.runtime.session)?.sessionEpoch;

  Future<void> _findEarlier() async {
    if (!await widget.runtime.settleArrived(_sessionEpoch) || !mounted) return;
    widget.runtime.unseenArrivals.remove(_sessionEpoch);
    m02Toast(context, _earlierArrived);
  }

  void _renewIds() {
    _key = newIdempotencyKey();
    _clientRef = newIdempotencyKey();
  }

  void _adoptReference() {
    final PendingCheckout? earlier = _earlierSendOfCart();
    if (earlier != null) {
      _clientRef = earlier.clientRef;
    } else if (widget.runtime.isPending(_clientRef)) {
      _clientRef = newIdempotencyKey();
    }
    _key = newIdempotencyKey();
  }

  @override
  void dispose() {
    _tipDebounce?.cancel();
    cart.removeListener(_onCartChanged);
    _name.dispose();
    _phone.dispose();
    _note.dispose();
    _deliveryNote.dispose();
    _typed.dispose();
    _freshness.dispose();
    super.dispose();
  }

  DraftAddress _fromBook(DeliveryAddress a) => DraftAddress.book(
        a.id,
        text: a.addressText,
        lat: a.latitude,
        lng: a.longitude,
      );

  Future<void> _editAddress({bool fresh = false}) async {
    if (_locked) return;
    final SessionController? session = widget.session ?? widget.runtime.session;
    final int? epoch = session?.sessionEpoch;
    final M07PinPickerBuilder? builder =
        widget.pinPicker ?? widget.runtime.pinPicker;
    final AddressLocation initial = fresh
        ? const AddressLocation('')
        : AddressLocation(
            _typedMode ? _typed.text : (_address?.text ?? ''),
            latitude: _typedMode ? _pinLat : _address?.lat,
            longitude: _typedMode ? _pinLng : _address?.lng,
            note: _deliveryNote.text.trim(),
          );
    final SharedAddressSelection? selected = await pickSharedAddress(
      context,
      initial: initial,
      selectedId: fresh ? null : _address?.addressId,
      book: widget.addresses,
      session: session,
      location: widget.runtime.location,
      mapBuilder: builder == null
          ? null
          : (
              BuildContext context,
              double? lat,
              double? lng,
              void Function(double, double) onPick,
            ) =>
              builder(context, lat: lat, lng: lng, onPick: onPick),
      mapOnly: fresh,
    );
    if (selected == null ||
        !mounted ||
        _locked ||
        session?.sessionEpoch != epoch ||
        (session != null && session.status != SessionStatus.signedIn)) {
      return;
    }
    final DeliveryAddress? saved = selected.saved;
    if (saved != null) {
      _address = _fromBook(saved);
      _typedMode = false;
      _name.text = saved.recipientName ?? '';
      _phone.text = formatVnPhone(saved.contactPhone);
      _deliveryNote.text = saved.deliveryNote ?? '';
      _baseFee = null;
      _touch();
      return;
    }
    final AddressLocation chosen = selected.location!;
    _typed.text = chosen.text;
    _pinLat = chosen.latitude;
    _pinLng = chosen.longitude;
    _typedMode = true;
    if (fresh) _deliveryNote.clear();
    if (chosen.note.isNotEmpty) {
      _deliveryNote.text = chosen.note.length > kAddressNoteMaxLength
          ? chosen.note.substring(0, kAddressNoteMaxLength)
          : chosen.note;
    }
    _baseFee = null;
    _touch();
  }

  void _touch() {
    if (_locked) return;
    _tipDebounce?.cancel();
    _previewEpoch++;
    setState(() {
      _previewFresh = false;
      _renewIds();
      _attempt = _Attempt.none;
      _failure = null;
      _changed = false;
    });
    unawaited(_check());
  }

  CheckoutDraft? _draft() {
    final DraftAddress? address = _typedMode && _typed.text.trim().isNotEmpty
        ? DraftAddress.typed(_typed.text.trim(), lat: _pinLat, lng: _pinLng)
        : (_typedMode ? null : _address);
    if (address == null || cart.shopId == null || cart.isEmpty) {
      return null;
    }
    return CheckoutDraft(
      shopId: cart.shopId!,
      shopName: cart.shopName,
      lines: cart.lines,
      note: _note.text.trim().isEmpty ? (cart.note) : _note.text.trim(),
      deliveryNote:
          _deliveryNote.text.trim().isEmpty ? null : _deliveryNote.text.trim(),
      recipientName: _name.text.trim(),
      recipientPhone: _phone.text.trim(),
      address: address,
      scheduledFor: _scheduled,
      tipVnd: _tipVnd,
    );
  }

  Future<void> _check() async {
    if (!mounted || _previewing || _locked || _cartReloadFailed) return;
    final CheckoutDraft? draft = _draft();
    if (draft == null ||
        textError(draft.recipientName, 'tên người nhận', 80) != null ||
        phoneError(draft.recipientPhone) != null ||
        textError(draft.note ?? '', 'ghi chú', 200, optional: true) != null ||
        textError(
              draft.deliveryNote ?? '',
              'hướng dẫn tìm đường',
              200,
              optional: true,
            ) !=
            null) {
      setState(() {
        _preview = null;
        _baseFee = null;
      });
      return;
    }
    final int epoch = _previewEpoch;
    setState(() => _previewing = true);
    try {
      final CheckoutPreview p = await source.preview(draft);
      if (_restartStalePreview(epoch)) return;
      if (!mounted) return;
      setState(() {
        _preview = p;
        _previewFresh = true;
        _baseFee = p.feeEstimateVnd;
        _freshness.arm(p.nextRefreshMs);
        _previewing = false;
      });
    } on M07Failure catch (failure) {
      if (_restartStalePreview(epoch)) return;
      if (!mounted) return;
      setState(() {
        _failure = failure;
        _previewFresh = false;
        _freshness.failed();
        _previewing = false;
      });
    }
  }

  bool _restartStalePreview(int epoch) {
    if (!mounted || (epoch == _previewEpoch && !_cartReloading)) return false;
    setState(() => _previewing = false);
    if (!_cartReloading && (_tipDebounce == null || !_tipDebounce!.isActive)) {
      unawaited(_check());
    }
    return true;
  }

  void _onCartChanged() {
    if (!mounted || cart.generation == _cartSeen) return;
    _cartSeen = cart.generation;
    _previewEpoch++;
    if (_cartReloading) return;
    setState(() => _previewFresh = false);
    if (!_locked) unawaited(_check());
  }

  Future<void> _recoverCart() async {
    setState(() {
      _cartReloading = true;
      _cartReloadFailed = false;
    });
    bool reloaded = false;
    try {
      reloaded = await cart.reloadAfterRefusal();
    } finally {
      if (mounted) {
        setState(() {
          _cartReloading = false;
          _previewEpoch++;
          _previewFresh = false;
        });
      }
    }
    if (!mounted) return;
    if (!reloaded) {
      setState(() => _cartReloadFailed = true);
      return;
    }
    _renewIds();
    await _check();
  }

  Future<void> _pickAddress() => _editAddress();

  Future<void> _pickTime() async {
    if (_locked) return;
    final DateTime now = DateTime.now();
    final DateTime? day = await showDatePicker(
      context: context,
      initialDate: _scheduled ?? now,
      firstDate: now,
      lastDate: now.add(const Duration(days: 7)),
    );
    if (day == null || !mounted || _locked) {
      return;
    }
    final TimeOfDay? t = await showTimePicker(
      context: context,
      initialTime: TimeOfDay.fromDateTime(
        _scheduled ?? now.add(const Duration(hours: 1)),
      ),
    );
    if (t == null || !mounted || _locked) {
      return;
    }
    _scheduled = DateTime(day.year, day.month, day.day, t.hour, t.minute);
    _touch();
  }

  Future<void> _send() async {
    if (_attempt == _Attempt.sending || _lookingUp) {
      return;
    }
    _tipDebounce?.cancel();

    final CheckoutDraft draftToSend;
    final CheckoutPreview previewToSend;

    if (_attempt == _Attempt.unknown) {
      final CheckoutDraft? d = _sendingDraft ?? _draft();
      final CheckoutPreview? p = _sendingPreview ?? _preview;
      if (d == null || p == null) return;
      draftToSend = d;
      previewToSend = p;
    } else {
      if (!_previewFresh || _preview == null) return;
      final CheckoutDraft? d = _draft();
      if (d == null) return;
      _adoptReference();
      draftToSend = CheckoutDraft(
        shopId: d.shopId,
        shopName: d.shopName,
        lines: List<DraftLine>.of(d.lines),
        note: d.note,
        deliveryNote: d.deliveryNote,
        recipientName: d.recipientName,
        recipientPhone: d.recipientPhone,
        address: d.address,
        scheduledFor: d.scheduledFor,
        tipVnd: d.tipVnd,
      );
      previewToSend = _preview!;
      _sendingDraft = draftToSend;
      _sendingPreview = previewToSend;
    }

    setState(() {
      _attempt = _Attempt.sending;
      _failure = null;
    });
    final CartController submittedCart = cart;
    final OrderRuntime runtime = widget.runtime;
    final bool mayStillArrive = runtime.isPending(_clientRef);
    final PendingCheckout pending = PendingCheckout(
      draft: draftToSend,
      preview: previewToSend,
      clientRef: _clientRef,
      key: _key,
      sessionEpoch: _sessionEpoch,
    );
    runtime.keepPending(pending);
    try {
      final OrderView order = await source.place(
        draftToSend,
        preview: previewToSend,
        clientRef: pending.clientRef,
        key: pending.key,
      );
      runtime.forgetPending(pending.clientRef);
      _done(order, submittedCart, draftToSend);
    } on M07Failure catch (failure) {
      if (!mayStillArrive && _settles(failure)) {
        runtime.pendingCheckouts.remove(pending);
      }
      if (!mounted) {
        return;
      }
      if (failure.kind == M07FailureKind.offline) {
        setState(() {
          _attempt = _Attempt.unknown;
          _failure = failure;
        });
      } else {
        _sendingDraft = null;
        _sendingPreview = null;
        final bool quoteChanged = failure.code == 'ORDER_CART_CHANGED' ||
            failure.code == 'ORDER_QUOTE_CHANGED';
        setState(() {
          _attempt = _Attempt.none;
          _failure = failure;
          _changed = quoteChanged;
          if (quoteChanged) _previewFresh = false;
        });
        if (_preview == null && !quoteChanged) unawaited(_check());
        if (failure.code == 'ORDER_SHOP_NOT_OPEN') {
          await _freshness.reload();
          if (!mounted) return;
          await submittedCart.freshness.reload();
        }
        if (failure.code == 'ORDER_CART_CHANGED' ||
            failure.code == 'ORDER_QUOTE_CHANGED') {
          await _recoverCart();
        }
      }
    }
  }

  Future<void> _lookup() async {
    if (_attempt == _Attempt.sending || _lookingUp) return;
    final CartController submittedCart = cart;
    final CheckoutDraft? looked = _sendingDraft;
    setState(() => _lookingUp = true);
    try {
      final OrderView? found = await source.lookup(_clientRef);
      if (found != null) {
        widget.runtime.forgetPending(_clientRef);
        _done(found, submittedCart, looked);
      } else if (mounted) {
        _sendingDraft = null;
        _sendingPreview = null;
        _releaseResumed();
        setState(() {
          _attempt = _Attempt.none;
          _lookingUp = false;
          _failure = null;
        });
        m02Toast(context, 'Đơn chưa được gửi. Bạn có thể gửi lại.');
        if (_preview == null) unawaited(_check());
      }
    } catch (failure) {
      if (mounted) {
        setState(() {
          _attempt = _Attempt.unknown;
          _lookingUp = false;
          if (failure is M07Failure) {
            _failure = failure;
          }
        });
      }
    }
  }

  bool _settles(M07Failure failure) {
    final String? code = failure.code;
    return (failure.kind == M07FailureKind.conflict ||
            failure.kind == M07FailureKind.refused) &&
        code != null &&
        code != 'INTERNAL_ERROR' &&
        !code.startsWith('IDEMPOTENCY');
  }

  void _releaseResumed() {
    if (_resumed == null) return;
    _resumed = null;
    _key = newIdempotencyKey();
  }

  void _chooseNoTip() {
    if (_locked) return;
    if (_tipVnd == 0) {
      setState(() => _tipOn = false);
      return;
    }
    _tipOn = false;
    _tipVnd = 0;
    _touch();
  }

  void _chooseTipLevel(int value) {
    if (_locked || _baseFee == null) return;
    _tipOn = true;
    _tipVnd = value;
    _touch();
  }

  Future<void> _openRecipientSheet() async {
    if (_locked) return;
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: N11Colors.white,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(kRadiusCard)),
      ),
      builder: (BuildContext sheetContext) => StatefulBuilder(
        builder: (BuildContext sheetContext, StateSetter setSheetState) {
          void onFieldChanged() {
            _touch();
            setSheetState(() {});
          }

          return SafeArea(
            child: SingleChildScrollView(
              padding: EdgeInsets.fromLTRB(
                N11Space.pad,
                N11Space.gap4,
                N11Space.pad,
                MediaQuery.of(sheetContext).viewInsets.bottom + N11Space.gap4,
              ),
              child: Form(
                autovalidateMode: AutovalidateMode.onUserInteraction,
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: <Widget>[
                    Row(
                      children: <Widget>[
                        const Expanded(
                          child: Text('Giao đến', style: N11Text.h2),
                        ),
                        TextButton(
                          key: const Key('checkout-recipient-done'),
                          onPressed: () => Navigator.of(sheetContext).pop(),
                          child: const Text('Xong'),
                        ),
                      ],
                    ),
                    const SizedBox(height: N11Space.gap2),
                    N11Field(
                      validator: phoneError,
                      fieldKey: const Key('checkout-phone'),
                      label: 'Số điện thoại người nhận',
                      controller: _phone,
                      keyboard: TextInputType.phone,
                      maxLength: 15,
                      enabled: !_locked,
                      onChanged: onFieldChanged,
                      info: 'Người nhận có thể khác người đặt.',
                    ),
                    const SizedBox(height: N11Space.gap3),
                    N11Field(
                      requiredInput: true,
                      fieldKey: const Key('checkout-name'),
                      label: 'Tên người nhận',
                      controller: _name,
                      maxLength: 80,
                      enabled: !_locked,
                      onChanged: onFieldChanged,
                    ),
                    const SizedBox(height: N11Space.gap3),
                    AddressLocationField(
                      key: const Key('checkout-address-edit'),
                      label: 'Địa chỉ giao',
                      actionLabel: 'Chỉnh sửa',
                      text: _typedMode ? _typed.text : (_address?.text ?? ''),
                      onTap: _locked
                          ? null
                          : () async {
                              Navigator.of(sheetContext).pop();
                              await _editAddress();
                            },
                    ),
                    const SizedBox(height: N11Space.gap2),
                    Row(
                      children: <Widget>[
                        if (widget.addresses != null)
                          Expanded(
                            child: N11Button(
                              key: const Key('checkout-pick'),
                              label: 'Chọn từ sổ địa chỉ',
                              kind: ButtonKind.secondary,
                              compact: true,
                              onPressed: _locked
                                  ? null
                                  : () async {
                                      Navigator.of(sheetContext).pop();
                                      await _pickAddress();
                                    },
                            ),
                          ),
                        if (widget.addresses != null)
                          const SizedBox(width: N11Space.gap2),
                        Expanded(
                          child: N11Button(
                            key: const Key('checkout-typed-toggle'),
                            label: 'Địa chỉ khác',
                            kind: ButtonKind.secondary,
                            compact: true,
                            onPressed: _locked
                                ? null
                                : () async {
                                    Navigator.of(sheetContext).pop();
                                    await _editAddress(fresh: true);
                                  },
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
          );
        },
      ),
    );
    if (mounted) setState(() {});
  }

  Future<void> _openTimeSheet() async {
    if (_locked) return;
    await showModalBottomSheet<void>(
      context: context,
      backgroundColor: N11Colors.white,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(kRadiusCard)),
      ),
      builder: (BuildContext sheetContext) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(
            N11Space.pad,
            N11Space.gap4,
            N11Space.pad,
            N11Space.gap4,
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: <Widget>[
              const Text('Thời gian nhận món', style: N11Text.h2),
              const SizedBox(height: N11Space.gap2),
              _TimeChoice(
                key: const Key('checkout-asap'),
                selected: _scheduled == null,
                label: 'Giao sớm nhất',
                onTap: _locked
                    ? null
                    : () {
                        Navigator.of(sheetContext).pop();
                        _scheduled = null;
                        _touch();
                      },
              ),
              _TimeChoice(
                key: const Key('checkout-scheduled'),
                selected: _scheduled != null,
                label: _scheduled == null
                    ? 'Hẹn giờ nhận món'
                    : 'Hẹn lúc ${m10When(_scheduled!)}',
                onTap: _locked
                    ? null
                    : () {
                        Navigator.of(sheetContext).pop();
                        unawaited(_pickTime());
                      },
              ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _openNotesSheet() async {
    if (_locked) return;
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: N11Colors.white,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(kRadiusCard)),
      ),
      builder: (BuildContext sheetContext) => SafeArea(
        child: SingleChildScrollView(
          padding: EdgeInsets.fromLTRB(
            N11Space.pad,
            N11Space.gap4,
            N11Space.pad,
            MediaQuery.of(sheetContext).viewInsets.bottom + N11Space.gap4,
          ),
          child: Form(
            autovalidateMode: AutovalidateMode.onUserInteraction,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: <Widget>[
                Row(
                  children: <Widget>[
                    const Expanded(child: Text('Ghi chú', style: N11Text.h2)),
                    TextButton(
                      key: const Key('checkout-notes-done'),
                      onPressed: () => Navigator.of(sheetContext).pop(),
                      child: const Text('Xong'),
                    ),
                  ],
                ),
                const SizedBox(height: N11Space.gap2),
                N11Field(
                  fieldKey: const Key('checkout-note'),
                  label: 'Ghi chú cho đơn',
                  controller: _note,
                  maxLength: 200,
                  optionalLabel: true,
                  enabled: !_locked,
                  onChanged: _touch,
                ),
                const SizedBox(height: N11Space.gap3),
                N11Field(
                  fieldKey: const Key('checkout-delivery-note'),
                  label: 'Hướng dẫn tìm đường cho shipper',
                  controller: _deliveryNote,
                  maxLength: 200,
                  optionalLabel: true,
                  enabled: !_locked,
                  onChanged: _touch,
                  info:
                      'Chỉ áp dụng cho đơn này, không tự cập nhật sổ địa chỉ.',
                ),
              ],
            ),
          ),
        ),
      ),
    );
    if (mounted) setState(() {});
  }

  BoxDecoration _compactCardBox({
    Color borderColor = N11Colors.line,
    double borderWidth = 1,
  }) =>
      BoxDecoration(
        color: N11Colors.white,
        boxShadow: const <BoxShadow>[
          BoxShadow(
              color: Color(0x0A191919), offset: Offset(0, 4), blurRadius: 16),
        ],
        border: Border.all(color: borderColor, width: borderWidth),
        borderRadius: BorderRadius.circular(kRadiusCard),
      );

  Widget _compactRow({
    required Key rowKey,
    required IconData icon,
    required String text,
    required TextStyle style,
    required BorderRadius borderRadius,
    required VoidCallback? onTap,
  }) =>
      Material(
        color: Colors.transparent,
        child: InkWell(
          key: rowKey,
          borderRadius: borderRadius,
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: N11Space.gap4),
            child: ConstrainedBox(
              constraints: const BoxConstraints(minHeight: kTapMin),
              child: Row(
                children: <Widget>[
                  Icon(icon, size: 20, color: N11Colors.black),
                  const SizedBox(width: N11Space.gap2),
                  Expanded(
                    child: Text(
                      text,
                      style: style,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                  const Icon(Icons.chevron_right,
                      size: 20, color: N11Colors.ink2),
                ],
              ),
            ),
          ),
        ),
      );

  void _done(
      OrderView order, CartController submittedCart, CheckoutDraft? draft) {
    if (draft == null) {
      submittedCart.sent();
    } else {
      submittedCart.settleSent(draft);
    }
    if (!mounted) {
      return;
    }
    _sendingDraft = null;
    _sendingPreview = null;
    Navigator.of(context).pushReplacement(
      n11Route(
        CustomerOrderDetailScreen(
          runtime: widget.runtime,
          orderId: order.orderId,
          justSent: true,
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final CheckoutPreview? p = _preview;
    final CheckoutPreview? confirmed = _previewFresh && !_previewing ? p : null;
    final bool blocked =
        confirmed != null && (!confirmed.ok || confirmed.blockers.isNotEmpty);
    final bool tipConfirmed = _tipVnd == 0 ||
        (confirmed?.feeEstimateVnd != null && confirmed?.tipVnd == _tipVnd);
    final bool ready = tipConfirmed &&
        confirmed != null &&
        !cart.isEmpty &&
        cart.shopId != null &&
        !blocked &&
        !_locked;
    final int items = confirmed?.itemsVnd ?? cart.itemsVnd;
    final int? estimateFee = confirmed?.feeEstimateVnd;
    final int? expectedTotal = confirmed?.expectedTotalVnd;
    final bool canTip = _baseFee != null;
    final OrderRoute? road = confirmed?.route;
    final List<List<double>> roadPoints =
        road?.points ?? const <List<double>>[];
    final String addressText =
        _typedMode ? _typed.text.trim() : (_address?.text ?? '').trim();
    final String nameText = _name.text.trim();
    final String phoneText = _phone.text.trim();
    final String? phoneMsg = phoneText.isEmpty ? null : phoneError(phoneText);
    final bool missingRecipient = addressText.isEmpty ||
        textError(nameText, 'tên người nhận', 80) != null ||
        phoneError(phoneText) != null;
    final String recipientSummary = <String>[
      if (nameText.isNotEmpty) nameText,
      if (phoneText.isNotEmpty) phoneText,
    ].join(' • ');
    final String noteSummary = <String>[
      if (_note.text.trim().isNotEmpty) _note.text.trim(),
      if (_deliveryNote.text.trim().isNotEmpty) _deliveryNote.text.trim(),
    ].join(' · ');
    final String distanceLine = confirmed?.feeDistanceM == null
        ? (_previewing
            ? 'Đang tính quãng đường…'
            : 'Chưa tính được quãng đường')
        : 'Quãng đường: ≈ ${RouteDistance.text(confirmed!.feeDistanceM!)}${road != null && (road.durationS ?? 0) > 0 ? ' · ≈ ${(road.durationS! / 60).ceil()} phút' : ''}';
    return m07Page(
      'Xác nhận đơn',
      source.isSample,
      <Widget>[
        N11Card(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              Text(cart.shopName, style: N11Text.h2),
              for (final DraftLine l in cart.lines)
                Padding(
                  padding: const EdgeInsets.only(top: 4),
                  child: Row(
                    children: <Widget>[
                      Expanded(
                        child: Text(
                          '${l.quantity}× ${l.name}${l.note == null ? '' : ' (${l.note})'}',
                          style: N11Text.body,
                        ),
                      ),
                      Text(m10Money(l.totalVnd), style: N11Text.body),
                    ],
                  ),
                ),
              const SizedBox(height: N11Space.gap2),
              const Divider(height: 1, color: N11Colors.line),
              const SizedBox(height: N11Space.gap2),
              Row(
                children: <Widget>[
                  const Expanded(
                    child: Text('Tạm tính', style: N11Text.caption),
                  ),
                  Text(m10Money(items), style: N11Text.label),
                ],
              ),
            ],
          ),
        ),
        if (_changed)
          N11Banner(
            key: const Key('checkout-changed'),
            kind: BannerKind.warn,
            title: 'Giá hoặc món đã thay đổi',
            text:
                'Giỏ đã được cập nhật theo giá hiện tại. Hãy kiểm tra lại rồi gửi đơn.',
            icon: Icons.sync_problem_outlined,
          ),
        if (_cartReloadFailed)
          N11Banner(
            key: const Key('checkout-cart-failed'),
            kind: BannerKind.error,
            title: 'Chưa tải lại được giỏ hàng',
            text:
                'Đơn chưa được gửi. Hãy tải lại giỏ hàng; giá cũ không được dùng để gửi.',
          ),
        if (_cartReloadFailed)
          TextButton(
            key: const Key('checkout-cart-retry'),
            onPressed: _cartReloading ? null : () => unawaited(_recoverCart()),
            child: const Text('Tải lại giỏ hàng'),
          ),
        if (confirmed != null && confirmed.blockers.isNotEmpty)
          N11Banner(
            key: const Key('checkout-blockers'),
            kind: BannerKind.error,
            title: 'Chưa gửi được đơn',
            text: confirmed.blockers.map(_blockerText).join('\n'),
          ),
        GuideAnchor(
          id: 'checkout-address',
          child: Container(
          decoration: _compactCardBox(
            borderColor:
                missingRecipient ? N11Colors.homeLocateBorder : N11Colors.line,
            borderWidth: missingRecipient ? 1.5 : 1,
          ),
          child: Material(
            color: Colors.transparent,
            child: InkWell(
              key: const Key('checkout-address'),
              borderRadius: BorderRadius.circular(kRadiusCard),
              onTap: _locked ? null : () => unawaited(_openRecipientSheet()),
              child: Padding(
                padding: const EdgeInsets.symmetric(
                  horizontal: N11Space.gap4,
                  vertical: N11Space.gap3,
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: <Widget>[
                    Row(
                      children: <Widget>[
                        Icon(
                          Icons.location_on_outlined,
                          size: 20,
                          color: missingRecipient
                              ? N11Colors.warning
                              : N11Colors.black,
                        ),
                        const SizedBox(width: N11Space.gap2),
                        Expanded(
                          child: Text(
                            addressText.isEmpty
                                ? 'Chọn địa chỉ giao'
                                : addressText,
                            style: N11Text.bodyStrong,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                        const SizedBox(width: N11Space.gap2),
                        const Icon(
                          Icons.chevron_right,
                          size: 20,
                          color: N11Colors.ink2,
                        ),
                      ],
                    ),
                    Padding(
                      padding: const EdgeInsets.only(left: 28, top: 2),
                      child: Text(
                        recipientSummary.isEmpty
                            ? 'Nhập tên & SĐT người nhận'
                            : recipientSummary,
                        style: N11Text.caption,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                    if (phoneMsg != null)
                      Padding(
                        padding: const EdgeInsets.only(left: 28, top: 2),
                        child: Text(
                          phoneMsg,
                          style: N11Text.caption.copyWith(
                            color: N11Colors.error,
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
        Container(
          decoration: _compactCardBox(),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: <Widget>[
              _compactRow(
                rowKey: const Key('checkout-time'),
                icon: Icons.schedule_outlined,
                text: _scheduled == null
                    ? 'Giao sớm nhất'
                    : 'Hẹn lúc ${m10When(_scheduled!)}',
                style: N11Text.body,
                borderRadius: const BorderRadius.vertical(
                  top: Radius.circular(kRadiusCard),
                ),
                onTap: _locked ? null : () => unawaited(_openTimeSheet()),
              ),
              if (_scheduled != null)
                const Padding(
                  padding: EdgeInsets.fromLTRB(
                    N11Space.gap4,
                    0,
                    N11Space.gap4,
                    N11Space.gap2,
                  ),
                  child: ReasonNote(kScheduleNote, icon: Icons.info_outline),
                ),
              const Padding(
                padding: EdgeInsets.symmetric(horizontal: N11Space.gap4),
                child: Divider(height: 1, color: N11Colors.line),
              ),
              _compactRow(
                rowKey: const Key('checkout-notes'),
                icon: Icons.edit_outlined,
                text: noteSummary.isEmpty ? 'Thêm ghi chú' : noteSummary,
                style: noteSummary.isEmpty ? N11Text.caption : N11Text.body,
                borderRadius: const BorderRadius.vertical(
                  bottom: Radius.circular(kRadiusCard),
                ),
                onTap: _locked ? null : () => unawaited(_openNotesSheet()),
              ),
            ],
          ),
        ),
        Container(
          key: const Key('checkout-tip'),
          padding: const EdgeInsets.symmetric(
            horizontal: N11Space.gap4,
            vertical: N11Space.gap3,
          ),
          decoration: _compactCardBox(),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              const Text(
                'Tiền cảm ơn shipper (không bắt buộc)',
                style: N11Text.label,
              ),
              const SizedBox(height: 2),
              const Text(
                'Tự nguyện, không cam kết giao nhanh hơn.',
                style: N11Text.caption,
              ),
              const SizedBox(height: N11Space.gap2),
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(
                  children: <Widget>[
                    ChoiceChip(
                      key: const Key('checkout-tip-none'),
                      label: const Text('Không tip'),
                      selected: !_tipOn || _tipVnd == 0,
                      onSelected: _locked ? null : (_) => _chooseNoTip(),
                    ),
                    for (final int level in kTipLevelsVnd) ...<Widget>[
                      const SizedBox(width: N11Space.gap2),
                      ChoiceChip(
                        key: Key('checkout-tip-$level'),
                        label: Text('${level ~/ 1000}k'),
                        selected: _tipOn && _tipVnd == level,
                        onSelected: _locked || !canTip
                            ? null
                            : (_) => _chooseTipLevel(level),
                      ),
                    ],
                  ],
                ),
              ),
            ],
          ),
        ),
        if (road != null &&
            roadPoints.isNotEmpty &&
            widget.runtime.mapBuilder != null)
          N11Card(
            key: const Key('checkout-route'),
            child: SizedBox(
              height: 140,
              child: ClipRRect(
                borderRadius: BorderRadius.circular(kRadiusControl),
                child: KeyedSubtree(
                  key: ValueKey<Object>(
                    confirmed?.routeSnapshotId ?? road.geometry ?? '',
                  ),
                  child: widget.runtime.mapBuilder!(
                    context,
                    const <M07MapPin>[],
                    roadPoints,
                  ),
                ),
              ),
            ),
          ),
        GuideAnchor(
          id: 'checkout-summary',
          child: N11Card(
          key: const Key('checkout-summary'),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              const Text('Thanh toán trực tiếp', style: N11Text.h2),
              const SizedBox(height: 2),
              Text(
                distanceLine,
                style: N11Text.caption,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
              ),
              const SizedBox(height: N11Space.gap2),
              KeyValueRows(<(String, String)>[
                ('Tiền món', m10Money(items)),
                (
                  'Phí giao (dự tính)',
                  estimateFee == null
                      ? 'Chưa tính được'
                      : m10Money(estimateFee),
                ),
                if (_tipVnd > 0) ('Tiền cảm ơn', m10Money(_tipVnd)),
                if (_tipVnd > 0 && estimateFee != null)
                  ('Tổng phí giao đề xuất', m10Money(estimateFee + _tipVnd)),
              ]),
              const SizedBox(height: N11Space.gap1),
              if (_previewing || (!_previewFresh && p != null))
                const ReasonNote(
                  'Đang tính lại phí và tổng tiền. Báo giá trước không còn hiệu lực.',
                  key: Key('checkout-repricing'),
                  icon: Icons.sync,
                )
              else if (expectedTotal != null)
                Row(
                  children: <Widget>[
                    const Expanded(
                      child: Text('Tổng dự kiến', style: N11Text.bodyStrong),
                    ),
                    Text(
                      m10Money(expectedTotal),
                      key: const Key('checkout-total'),
                      style: N11Text.bodyStrong,
                    ),
                  ],
                )
              else
                ReasonNote(
                  'Chưa gồm phí giao. ${_quoteReason(confirmed?.feeReason)}',
                  icon: Icons.warning_amber_rounded,
                ),
              if (confirmed?.feeReason == 'ROUTE_UNAVAILABLE' ||
                  confirmed?.feeReason == 'ROUTE_TIMEOUT')
                TextButton(
                  key: const Key('checkout-quote-retry'),
                  onPressed: _locked ? null : _check,
                  child: const Text('Thử tính lại'),
                ),
              if (!_previewFresh && !_previewing)
                TextButton(
                  onPressed: _locked ? null : _check,
                  child: const Text('Tính lại'),
                ),
              if (_previewing)
                const Padding(
                  padding: EdgeInsets.only(top: N11Space.gap2),
                  child: LinearProgressIndicator(),
                ),
              const SizedBox(height: N11Space.gap2),
              Row(
                crossAxisAlignment: CrossAxisAlignment.center,
                children: <Widget>[
                  const Icon(
                    Icons.info_outline,
                    size: 14,
                    color: N11Colors.ink3,
                  ),
                  const SizedBox(width: N11Space.gap1),
                  Expanded(
                    child: FittedBox(
                      fit: BoxFit.scaleDown,
                      alignment: Alignment.centerLeft,
                      child: Text(
                        kDirectPayNote,
                        style: N11Text.captionInk2.copyWith(fontSize: 12),
                        maxLines: 1,
                      ),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
        ),
        if (_attempt == _Attempt.unknown)
          N11Banner(
            key: const Key('checkout-unknown'),
            kind: BannerKind.warn,
            title: 'Chưa biết đơn đã gửi chưa',
            text:
                'Mất kết nối khi gửi. Đơn có thể đã được tạo. Hãy kiểm tra kết quả trước khi gửi lại để không bị đặt hai lần.',
            icon: Icons.cloud_off_outlined,
            trailing: Wrap(
              spacing: N11Space.gap2,
              runSpacing: N11Space.gap2,
              children: <Widget>[
                N11Button(
                  key: const Key('checkout-lookup'),
                  label: 'Kiểm tra kết quả',
                  compact: true,
                  loading: _lookingUp,
                  onPressed: _lookingUp ? null : () => unawaited(_lookup()),
                ),
                N11Button(
                  key: const Key('checkout-resend'),
                  label: 'Gửi lại',
                  kind: ButtonKind.secondary,
                  compact: true,
                  onPressed: _lookingUp ? null : () => unawaited(_send()),
                ),
              ],
            ),
          )
        else if (_failure != null && !_changed)
          N11Banner(
            key: const Key('checkout-failed'),
            kind: BannerKind.error,
            title: 'Chưa gửi được đơn',
            text: m10FailureText(_failure!),
          ),
      ],
      bottom: GuideAnchor(
        id: 'checkout-send',
        enabled: ready && _attempt != _Attempt.sending,
        child: N11Button(
          key: const Key('checkout-send'),
          validate: true,
          label: expectedTotal == null
              ? 'Gửi đơn'
              : 'Gửi đơn · ${m10Money(expectedTotal)}',
          loading: _attempt == _Attempt.sending,
          onPressed: ready ? () => unawaited(_send()) : null,
        ),
      ),
    );
  }

  String _blockerText(String code) => switch (code) {
        'SHOP_NOT_OPEN' =>
          'Quán chưa nhận đơn lúc này. Hãy chọn giờ hẹn hoặc quay lại sau.',
        'SCHEDULE_TOO_SOON' =>
          'Giờ hẹn quá gần. Hãy chọn muộn hơn ít nhất 30 phút.',
        'SCHEDULE_TOO_FAR' => 'Giờ hẹn quá xa. Chỉ hẹn trong 7 ngày tới.',
        'SCHEDULE_OUTSIDE_HOURS' => 'Giờ hẹn nằm ngoài giờ hoạt động của quán.',
        'ADDRESS_NOT_FOUND' =>
          'Địa chỉ giao không còn dùng được. Hãy chọn lại.',
        _ => 'Chưa gửi được đơn.',
      };

  String _quoteReason(String? reason) => switch (reason) {
        'PICKUP_PIN_MISSING' => 'Quán chưa có vị trí lấy hàng trên bản đồ.',
        'DROPOFF_PIN_MISSING' => 'Hãy chọn điểm giao trên bản đồ để ước tính.',
        'ROUTE_TIMEOUT' => 'Dịch vụ tuyến đường hết thời gian chờ.',
        'ROUTE_UNAVAILABLE' => 'Tạm thời không tìm được tuyến đường.',
        'OUT_OF_PRICE_RANGE' =>
          'Tuyến đường ngoài bảng giá; cần thỏa thuận phí.',
        'POLICY_NOT_CONFIGURED' => 'Chưa có bảng giá giao hàng.',
        _ => 'Cần xác định lại phí giao.',
      };
}

class CustomerOrdersTab extends StatefulWidget {
  const CustomerOrdersTab({
    super.key,
    required this.runtime,
    this.deliveries,
    this.market,
    this.mapBuilder,
    this.pinPicker,
    this.feedbackSlot,
  });

  final OrderRuntime runtime;
  final Widget? market;
  final CustomerDeliverySource? deliveries;
  final M07MapBuilder? mapBuilder;
  final M07PinPickerBuilder? pinPicker;
  final M07FeedbackSlot? feedbackSlot;

  @override
  State<CustomerOrdersTab> createState() => _CustomerOrdersTabState();
}

class _CustomerOrdersTabState extends State<CustomerOrdersTab> {
  bool _deliveries = false;
  bool _market = false;

  void _select({bool deliveries = false, bool market = false}) {
    setState(() {
      _deliveries = deliveries;
      _market = market;
    });
  }

  @override
  Widget build(BuildContext context) {
    final bool showMarket = _market && widget.market != null;
    final CustomerDeliverySource? d = widget.deliveries;
    if (d == null) {
      return CustomerOrdersView(runtime: widget.runtime);
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: <Widget>[
        Container(
          padding: const EdgeInsets.all(2),
          decoration: BoxDecoration(
            color: N11Colors.white,
            borderRadius: BorderRadius.circular(kRadiusControl + 5),
            border: Border.all(color: N11Colors.line),
          ),
          child: Row(
            children: <Widget>[
              Expanded(
                child: _CustomerTabSegment(
                  key: const Key('customer-orders-part-orders'),
                  label: 'Đơn món',
                  selected: !_deliveries && !showMarket,
                  onTap: () => _select(),
                ),
              ),
              Expanded(
                child: _CustomerTabSegment(
                  key: const Key('customer-orders-part-deliveries'),
                  label: 'Giao hàng',
                  selected: _deliveries,
                  onTap: () => _select(deliveries: true),
                ),
              ),
              if (widget.market != null)
                Expanded(
                  child: _CustomerTabSegment(
                    key: const Key('customer-orders-part-market'),
                    label: 'Chợ',
                    selected: showMarket,
                    onTap: () => _select(market: true),
                  ),
                ),
            ],
          ),
        ),
        const SizedBox(height: N11Space.gap3),
        if (showMarket)
          widget.market!
        else if (_deliveries)
          CustomerDeliveryHub(
            source: d,
            addresses: widget.runtime.addresses,
            mapBuilder: widget.mapBuilder,
            pinPicker: widget.pinPicker,
            feedbackSlot: widget.feedbackSlot,
          )
        else
          CustomerOrdersView(runtime: widget.runtime),
      ],
    );
  }
}

class _CustomerTabSegment extends StatelessWidget {
  const _CustomerTabSegment({
    super.key,
    required this.label,
    required this.selected,
    required this.onTap,
  });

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
          decoration: BoxDecoration(
            color: selected ? N11Colors.black : Colors.transparent,
            borderRadius: BorderRadius.circular(kRadiusControl),
          ),
          child: Text(
            label,
            textAlign: TextAlign.center,
            style: TextStyle(
              fontSize: 16,
              fontWeight: FontWeight.w700,
              color: selected
                  ? N11Colors.white
                  : (onTap == null ? N11Colors.disabledInk : N11Colors.black),
            ),
          ),
        ),
      ),
    );
  }
}

class CustomerOrdersView extends StatefulWidget {
  const CustomerOrdersView({super.key, required this.runtime});

  final OrderRuntime runtime;

  @override
  State<CustomerOrdersView> createState() => _CustomerOrdersViewState();
}

class _CustomerOrdersViewState extends State<CustomerOrdersView> {
  CustomerScope _scope = CustomerScope.processing;

  @override
  Widget build(BuildContext context) {
    final CustomerOrderSource source = widget.runtime.customer;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: <Widget>[
        if (source.isSample) const M10SampleBanner(),
        Row(
          children: <Widget>[
            for (final (CustomerScope s, String label, int flex)
                in <(CustomerScope, String, int)>[
              (CustomerScope.processing, 'Đang xử lý', 14),
              (CustomerScope.scheduled, 'Đơn hẹn', 10),
              (CustomerScope.history, 'Lịch sử', 10),
            ]) ...<Widget>[
              if (s != CustomerScope.processing)
                const SizedBox(width: N11Space.gap2),
              Expanded(
                flex: flex,
                child: _CustomerScopeChip(
                  key: Key('orders-tab-${s.name}'),
                  label: label,
                  selected: _scope == s,
                  onTap: () => setState(() => _scope = s),
                ),
              ),
            ],
          ],
        ),
        const SizedBox(height: N11Space.gap4),
        M07Loader<List<OrderSummary>>(
          key: ValueKey<CustomerScope>(_scope),
          keyPrefix: 'orders-${_scope.name}',
          load: () => source.list(_scope),
          refreshEvery: const Duration(seconds: 20),
          isEmpty: (List<OrderSummary> v) => v.isEmpty,
          emptyIcon: Icons.receipt_long_outlined,
          emptyTitle: switch (_scope) {
            CustomerScope.processing => 'Chưa có đơn đang xử lý',
            CustomerScope.scheduled => 'Chưa có đơn hẹn',
            CustomerScope.history => 'Chưa có lịch sử đơn',
          },
          emptyText: 'Đơn bạn đặt sẽ hiện ở đây.',
          builder: (
            BuildContext context,
            List<OrderSummary> orders,
            Future<void> Function() reload,
          ) =>
              vstack(<Widget>[
            _SectionTitle(
              key: const Key('orders-section-title'),
              label: switch (_scope) {
                CustomerScope.processing => 'Đang xử lý',
                CustomerScope.scheduled => 'Đơn hẹn',
                CustomerScope.history => 'Lịch sử',
              },
              count: orders.length,
            ),
            const SizedBox(height: N11Space.gap3),
            for (final OrderSummary o in orders)
              Padding(
                padding: const EdgeInsets.only(bottom: N11Space.gap3),
                child: OrderSummaryCard(
                  summary: o,
                  forShop: false,
                  onTap: () async {
                    await Navigator.of(context).push(
                      n11Route(
                        CustomerOrderDetailScreen(
                          runtime: widget.runtime,
                          orderId: o.orderId,
                        ),
                      ),
                    );
                    await reload();
                  },
                ),
              ),
          ]),
        ),
      ],
    );
  }
}

class OrderSummaryCard extends StatelessWidget {
  const OrderSummaryCard({
    super.key,
    required this.summary,
    required this.forShop,
    required this.onTap,
  });

  final OrderSummary summary;
  final bool forShop;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final OrderSummary o = summary;
    if (!forShop) return _CustomerOrderCard(summary: o, onTap: onTap);
    return InkWell(
      key: Key('order-card-${o.orderId}'),
      borderRadius: BorderRadius.circular(kRadiusCard),
      onTap: onTap,
      child: N11Card(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            Text(
              forShop
                  ? (o.fromZalo ? '${o.code} · ${o.recipientName} · Đơn Zalo' : '${o.code} · ${o.recipientName}')
                  : '${o.code} · ${o.shopName}',
              style: N11Text.bodyStrong,
            ),
            const SizedBox(height: 4),
            Align(
              alignment: Alignment.centerLeft,
              child: OrderStatusChip(o.display),
            ),
            const SizedBox(height: 4),
            Text(
              '${o.lineCount} món · ${m10Money(o.itemsVnd)}',
              style: N11Text.caption,
            ),
            if (o.scheduledFor != null)
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Row(
                  children: <Widget>[
                    const N11Chip('Đơn hẹn', kind: ChipKind.dark),
                    const SizedBox(width: N11Space.gap2),
                    Expanded(
                      child: Text(
                        m10When(o.scheduledFor!),
                        key: Key('order-scheduled-${o.orderId}'),
                        style: N11Text.caption,
                      ),
                    ),
                  ],
                ),
              ),
            if (forShop && o.edited)
              const Padding(
                padding: EdgeInsets.only(top: 4),
                child: Text('Đã chỉnh', style: N11Text.caption),
              ),
            if (forShop && o.needsAttention)
              const Padding(
                padding: EdgeInsets.only(top: 4),
                child: N11Chip('Cần xử lý', kind: ChipKind.bad),
              ),
            Text(m10When(o.createdAt), style: N11Text.caption),
          ],
        ),
      ),
    );
  }
}

class _CustomerScopeChip extends StatelessWidget {
  const _CustomerScopeChip({
    super.key,
    required this.label,
    required this.selected,
    required this.onTap,
  });

  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      selected: selected,
      label: label,
      child: InkWell(
        borderRadius: BorderRadius.circular(kRadiusControl),
        onTap: onTap,
        child: Container(
          constraints: const BoxConstraints(minHeight: kTapMin),
          padding: const EdgeInsets.symmetric(
            horizontal: N11Space.gap2,
            vertical: N11Space.gap2,
          ),
          alignment: Alignment.center,
          decoration: BoxDecoration(
            color: selected ? N11Colors.yellowSoft : N11Colors.white,
            borderRadius: BorderRadius.circular(kRadiusControl),
            border: Border.all(
              color: selected ? N11Colors.yellowSoft : N11Colors.line,
            ),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: <Widget>[
              if (selected) ...<Widget>[
                const Icon(Icons.check, size: 18, color: N11Colors.black),
                const SizedBox(width: N11Space.gap1),
              ],
              Flexible(
                child: Text(
                  label,
                  textAlign: TextAlign.center,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 14,
                    fontWeight: selected ? FontWeight.w700 : FontWeight.w500,
                    color: selected ? N11Colors.black : N11Colors.ink2,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _SectionTitle extends StatelessWidget {
  const _SectionTitle({super.key, required this.label, required this.count});

  final String label;
  final int count;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      header: true,
      label: '$label ($count)',
      child: Row(
        children: <Widget>[
          Container(
            width: 4,
            height: 25,
            decoration: BoxDecoration(
              color: N11Colors.yellow,
              borderRadius: BorderRadius.circular(2),
            ),
          ),
          const SizedBox(width: N11Space.gap3),
          Expanded(
            child: Text(
              '$label ($count)',
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: N11Text.h2,
            ),
          ),
        ],
      ),
    );
  }
}

class _CustomerOrderCard extends StatelessWidget {
  const _CustomerOrderCard({required this.summary, required this.onTap});

  final OrderSummary summary;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final OrderSummary o = summary;
    final CustomerOrderProgress? progress = customerProgressOf(o.display);
    final DateTime? when = o.scheduledFor;
    return Material(
      color: Colors.transparent,
      child: InkWell(
        key: Key('order-card-${o.orderId}'),
        borderRadius: BorderRadius.circular(kRadiusCard),
        onTap: onTap,
        child: Container(
          padding: const EdgeInsets.all(N11Space.gap4),
          decoration: BoxDecoration(
            color: N11Colors.white,
            borderRadius: BorderRadius.circular(kRadiusCard),
            border: Border.all(color: N11Colors.line),
            boxShadow: const <BoxShadow>[
              BoxShadow(
                color: Color(0x0F191919),
                offset: Offset(0, 4),
                blurRadius: 8,
              ),
            ],
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: <Widget>[
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: <Widget>[
                        Text(
                          o.code,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: N11Text.h2,
                        ),
                        const SizedBox(height: 2),
                        Text(
                          o.shopName,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: N11Text.caption,
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(width: N11Space.gap2),
                  Flexible(
                    child: Align(
                      alignment: Alignment.topRight,
                      child: OrderStatusChip(o.display),
                    ),
                  ),
                  const SizedBox(width: N11Space.gap1),
                  const Padding(
                    padding: EdgeInsets.only(top: 2),
                    child: Icon(
                      Icons.chevron_right,
                      color: N11Colors.ink2,
                      semanticLabel: 'Mở chi tiết',
                    ),
                  ),
                ],
              ),
              if (progress != null) ...<Widget>[
                const SizedBox(height: N11Space.gap4),
                _ProgressSteps(progress: progress, orderId: o.orderId),
              ],
              const SizedBox(height: N11Space.gap3),
              const Divider(height: 1, thickness: 1, color: N11Colors.line),
              const SizedBox(height: N11Space.gap3),
              IntrinsicHeight(
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: <Widget>[
                    Expanded(
                      child: _InfoCell(
                        icon: Icons.restaurant_outlined,
                        text: '${o.lineCount} món',
                      ),
                    ),
                    const VerticalDivider(
                      width: 1,
                      thickness: 1,
                      color: N11Colors.line,
                    ),
                    Expanded(
                      child: _InfoCell(
                        icon: Icons.account_balance_wallet_outlined,
                        text: m10Money(o.itemsVnd),
                      ),
                    ),
                    const VerticalDivider(
                      width: 1,
                      thickness: 1,
                      color: N11Colors.line,
                    ),
                    Expanded(
                      child: _InfoCell(
                        icon: Icons.schedule_outlined,
                        text: m10When(when ?? o.createdAt),
                        textKey: when == null
                            ? null
                            : Key('order-scheduled-${o.orderId}'),
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _ProgressSteps extends StatelessWidget {
  const _ProgressSteps({required this.progress, required this.orderId});

  final CustomerOrderProgress progress;
  final String orderId;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      key: Key('order-progress-$orderId'),
      label: 'Tiến trình: ${progress.semanticsLabel}',
      excludeSemantics: true,
      child: Column(
        children: <Widget>[
          Row(
            children: <Widget>[
              for (int i = 0; i < 3; i++) ...<Widget>[
                if (i > 0)
                  Expanded(
                    child: Container(
                      height: 2,
                      color: progress.steps[i - 1] == OrderStepState.done
                          ? N11Colors.yellow
                          : N11Colors.lineStrong,
                    ),
                  ),
                _StepDot(state: progress.steps[i]),
              ],
            ],
          ),
          const SizedBox(height: N11Space.gap2),
          Row(
            children: <Widget>[
              for (int i = 0; i < 3; i++)
                Expanded(
                  child: Text(
                    kCustomerProgressLabels[i],
                    textAlign: i == 0
                        ? TextAlign.left
                        : (i == 2 ? TextAlign.right : TextAlign.center),
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 12,
                      fontWeight: progress.steps[i] == OrderStepState.pending
                          ? FontWeight.w500
                          : FontWeight.w700,
                      color: progress.steps[i] == OrderStepState.pending
                          ? N11Colors.ink2
                          : N11Colors.black,
                    ),
                  ),
                ),
            ],
          ),
        ],
      ),
    );
  }
}

class _StepDot extends StatelessWidget {
  const _StepDot({required this.state});

  final OrderStepState state;

  @override
  Widget build(BuildContext context) {
    const double size = 22;
    final Widget child = switch (state) {
      OrderStepState.done => Container(
          width: size,
          height: size,
          decoration: const BoxDecoration(
            color: N11Colors.yellow,
            shape: BoxShape.circle,
          ),
          child: const Icon(Icons.check, size: 15, color: N11Colors.black),
        ),
      OrderStepState.current => Container(
          width: size,
          height: size,
          decoration: const BoxDecoration(
            color: N11Colors.yellow,
            shape: BoxShape.circle,
          ),
        ),
      OrderStepState.waiting => Container(
          width: size,
          height: size,
          decoration: BoxDecoration(
            color: N11Colors.white,
            shape: BoxShape.circle,
            border: Border.all(color: N11Colors.yellow, width: 3),
          ),
        ),
      OrderStepState.stalled => Container(
          width: size,
          height: size,
          alignment: Alignment.center,
          decoration: BoxDecoration(
            color: N11Colors.white,
            shape: BoxShape.circle,
            border: Border.all(color: N11Colors.accentOrange, width: 2),
          ),
          child: const Text(
            '!',
            style: TextStyle(
              fontSize: 13,
              fontWeight: FontWeight.w800,
              color: N11Colors.accentOrange,
            ),
          ),
        ),
      OrderStepState.pending => Container(
          width: size,
          height: size,
          decoration: const BoxDecoration(
            color: N11Colors.lineStrong,
            shape: BoxShape.circle,
          ),
        ),
    };
    return SizedBox(width: size, height: size, child: child);
  }
}

class _InfoCell extends StatelessWidget {
  const _InfoCell({required this.icon, required this.text, this.textKey});

  final IconData icon;
  final String text;
  final Key? textKey;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: N11Space.gap2),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: <Widget>[
          Icon(icon, size: 18, color: N11Colors.ink2),
          const SizedBox(width: N11Space.gap1),
          Expanded(
            child: Text(
              text,
              key: textKey,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(
                fontSize: 13,
                fontWeight: FontWeight.w600,
                color: N11Colors.black,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class CustomerOrderDetailScreen extends StatefulWidget {
  const CustomerOrderDetailScreen({
    super.key,
    required this.runtime,
    required this.orderId,
    this.justSent = false,
    this.mapBuilder,
    this.contactLauncher = const MethodChannelContactLauncher(),
  });

  final ContactLauncher contactLauncher;

  final OrderRuntime runtime;
  final String orderId;
  final bool justSent;
  final M07MapBuilder? mapBuilder;

  @override
  State<CustomerOrderDetailScreen> createState() => _CustomerOrderDetailState();
}

class _CustomerOrderDetailState extends State<CustomerOrderDetailScreen>
    with M07Actions<CustomerOrderDetailScreen> {
  late final M07Fetcher<OrderView> _fetcher = M07Fetcher<OrderView>(
    () => widget.runtime.customer.get(widget.orderId),
    refreshEvery: const Duration(seconds: 10),
  )..addListener(_changed);

  OrderChatController? _chat;

  @override
  void initState() {
    super.initState();
    final OrderChatApi? api = widget.runtime.customer.chat;
    if (api != null) {
      _chat = OrderChatController(
        api: api,
        room: ChatRoomRef(ChatDoor.customerOrder, widget.orderId),
      );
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

  Future<void> _edit(OrderView o) async {
    await Navigator.of(context)
        .push(n11Route(OrderEditScreen(runtime: widget.runtime, order: o)));
    await _fetcher.reload();
  }

  Future<void> _cancel(OrderView o) async {
    final bool unshipped = o.status == 'PREPARING';
    final bool yes = await showConfirmDialog(
      context,
      title: 'Hủy đơn?',
      content: Text(
        unshipped
            ? 'Quán đã xác nhận nhưng quá 40 phút vẫn chưa gọi shipper nên bạn hủy được. Nếu quán vừa gọi shipper thì đơn sẽ không hủy được nữa.'
            : 'Quán chưa xác nhận nên bạn hủy được. Sau khi quán xác nhận, bạn cần liên hệ quán.',
      ),
      confirmLabel: 'Hủy đơn',
    );
    if (!yes) {
      return;
    }
    await act('cancel', (String key) async {
      await widget.runtime.customer.cancel(
        o.orderId,
        expectedVersion: o.version,
        key: key,
      );
      await _fetcher.reload();
    }, onConflict: () async {
      await _fetcher.reload();
      final String? code = actionFailure?.code;
      final OrderView? now = _fetcher.value;
      if (!unshipped ||
          !mounted ||
          now == null ||
          (code != 'ORDER_STATE_CONFLICT' && code != 'VERSION_CONFLICT')) {
        return;
      }
      if (now.ended) {
        setState(() => actionFailure = const M07Failure(
            M07FailureKind.conflict,
            code: 'ORDER_ALREADY_ENDED'));
      } else if (now.delivery != null) {
        setState(() => actionFailure = const M07Failure(
            M07FailureKind.conflict,
            code: 'ORDER_SHIPPER_JUST_CALLED'));
      }
    });
  }

  Future<void> _cancelAfterPickup(OrderView o) async {
    final String? reason = await showReasonDialog(
      context,
      title: 'Hủy đơn khi shipper đã lấy hàng?',
      explanation:
          'Shipper đã lấy món và đang giao. Nếu hủy bây giờ, đơn kết thúc và shipper sẽ gọi quán để trả lại món. Ứng dụng không tự hoàn tiền hay bồi thường.',
      confirmLabel: 'Hủy đơn',
      reasonLabel: 'Lý do hủy',
    );
    if (reason == null || !mounted) {
      return;
    }
    await act('cancel-after-pickup', (String key) async {
      await widget.runtime.customer.cancelAfterPickup(
        o.orderId,
        reason: reason,
        expectedVersion: o.version,
        key: key,
      );
      await _fetcher.reload();
    }, onConflict: _fetcher.reload);
  }

  Future<void> _decideFee(OrderView o, OrderDelivery d, bool accept) async {
    await act('fee-${d.deliveryId}-$accept', (String key) async {
      await widget.runtime.customer.decideFee(
        o.orderId,
        accept: accept,
        deliveryVersion: d.version,
        expectedFeeVnd: d.feeDecision?.offeredVnd,
        deliveryId: d.deliveryId,
        key: key,
      );
      await _fetcher.reload();
    }, onConflict: _fetcher.reload);
  }

  Future<void> _requestAddressChange(OrderView o) async {
    await AddressChangeRequestSheet.show(
      context,
      initialName: o.recipient.name,
      initialPhone: o.recipient.phone,
      initialAddress: o.recipient.addressText,
      initialLat: o.recipient.lat,
      initialLng: o.recipient.lng,
      onSubmit: ({
        required String name,
        required String phone,
        required String address,
        double? lat,
        double? lng,
        String? note,
      }) async {
        await act('address-change-request', (String key) async {
          await widget.runtime.customer.requestAddressChange(
            o.orderId,
            recipientName: name,
            recipientPhone: phone,
            addressText: address,
            lat: lat,
            lng: lng,
            note: note,
            expectedVersion: o.version,
            key: key,
          );
          await _fetcher.reload();
        }, onConflict: _fetcher.reload);
      },
    );
  }

  Future<void> _cancelAddressChange(OrderView o) async {
    final bool yes = await showConfirmDialog(
      context,
      title: 'Hủy yêu cầu đổi địa chỉ?',
      content: const Text(
        'Bạn muốn hủy yêu cầu đổi địa chỉ và tiếp tục giao đến địa chỉ ban đầu?',
      ),
      confirmLabel: 'Hủy yêu cầu',
    );
    if (!yes) return;
    await act('address-change-cancel-${o.addressChange?.changeRequestId}', (String key) async {
      await widget.runtime.customer.cancelAddressChange(
        o.orderId,
        expectedVersion: o.addressChange?.version ?? 1,
        changeRequestId: o.addressChange?.changeRequestId,
        key: key,
      );
      await _fetcher.reload();
    }, onConflict: _fetcher.reload);
  }

  Future<void> _reorder(OrderView o) async {
    final CartController cart = widget.runtime.cart;
    var replace = false;
    if (cart.needsReplace(o.shop.shopId)) {
      final String? choice = await showDecision(
        context,
        title: 'Thay giỏ hàng?',
        text:
            'Giỏ đang có món của ${cart.shopName}. Bạn muốn thay bằng món của đơn này?',
        actions: const <DialogAction>[
          DialogAction('Giữ giỏ cũ', 'keep'),
          DialogAction('Thay giỏ', 'replace', kind: ButtonKind.primary),
        ],
      );
      if (choice != 'replace') {
        return;
      }
      replace = true;
    }
    await act('reorder', (String key) async {
      final ReorderResult r = await widget.runtime.customer.reorder(
        o.orderId,
        replaceCart: replace,
        key: key,
      );
      cart.adopt(r.cart);
      if (!mounted) {
        return;
      }
      if (r.skipped.isNotEmpty) {
        m02Toast(
          context,
          'Món không còn bán, đã bỏ qua: ${r.skipped.join(', ')}',
        );
      }
      if (r.cart != null) {
        await Navigator.of(context)
            .push(n11Route(CartScreen(runtime: widget.runtime)));
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final OrderView? o = _fetcher.value;
    return m07Page(
        'Chi tiết đơn',
        widget.runtime.customer.isSample,
        <Widget>[
          if (widget.justSent)
            const GuideAnchor(
              id: 'order-sent',
              child: N11Banner(
                key: Key('order-sent'),
                kind: BannerKind.success,
                title: 'Đã gửi đơn',
                text:
                    'Đơn đang chờ quán xác nhận. Bạn hủy được cho đến khi quán xác nhận.',
              ),
            ),
          actionBanner(),
          m07Fetched<OrderView>(
            context,
            _fetcher,
            'order',
            (OrderView v) => _body(v),
          ),
        ],
        bottom: o == null ? null : _bottom(o));
  }

  Widget? _bottom(OrderView o) {
    if (o.can['cancel'] ?? false) {
      if (o.can['edit'] ?? false) {
        return OrderActionsBar(
          edit: N11Button(
            key: const Key('order-edit'),
            label: 'Sửa đơn',
            kind: ButtonKind.secondary,
            onPressed: busy ? null : () => unawaited(_edit(o)),
          ),
          destructive: DangerButton(
            key: const Key('order-cancel'),
            label: 'Hủy đơn',
            outlined: false,
            onPressed: busy ? null : () => unawaited(_cancel(o)),
          ),
        );
      }
      return OrderActionsBar(
        destructive: DangerButton(
          key: const Key('order-cancel'),
          label: 'Hủy đơn',
          outlined: false,
          onPressed: busy ? null : () => unawaited(_cancel(o)),
        ),
      );
    }
    if (o.can['cancel_after_pickup'] ?? false) {
      return OrderActionsBar(
        destructive: DangerButton(
          key: const Key('order-cancel-after-pickup'),
          label: 'Hủy đơn (shipper đã lấy hàng)',
          outlined: false,
          onPressed: busy ? null : () => unawaited(_cancelAfterPickup(o)),
        ),
      );
    }
    if (o.ended) {
      return N11Button(
        key: const Key('order-reorder'),
        label: 'Đặt lại',
        loading: busy,
        onPressed: () => unawaited(_reorder(o)),
      );
    }
    return null;
  }

  Widget _body(OrderView o) {
    final OrderDelivery? d = o.delivery;
    final bool shipperHeld = d != null && d.hasShipper && !o.ended;
    final String? shopCall =
        o.ended ? null : (o.shop.contact.phone ?? o.shop.phone);
    return vstack(<Widget>[
      N11Card(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            Text(o.shop.name, style: N11Text.h2),
            const SizedBox(height: 4),
            Align(
              alignment: Alignment.centerLeft,
              child: OrderStatusChip(o.display, endActor: o.endActor),
            ),
            if (o.status == 'PREPARING' && d == null)
              const Padding(
                padding: EdgeInsets.only(top: 6),
                child: Text(
                  'Quán đang chuẩn bị. Đang chờ quán gọi shipper.',
                  key: Key('order-waiting-shipper'),
                  style: N11Text.body,
                ),
              ),
            if (o.status == 'PREPARING' && d == null && (o.can['cancel'] ?? false))
              const Padding(
                padding: EdgeInsets.only(top: 6),
                child: Text(
                  'Quán đã xác nhận quá 40 phút mà chưa gọi shipper. Bạn có thể hủy đơn hoặc gọi quán.',
                  key: Key('order-cancel-unshipped-note'),
                  style: N11Text.body,
                ),
              ),
            if (o.display == DisplayStatus.rejected && (o.endReason ?? '').trim().isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 6),
                child: Text('Lý do: ${o.endReason!.trim()}', key: const Key('order-reject-reason'), style: N11Text.body),
              ),
            if (o.isScheduled)
              Padding(
                padding: const EdgeInsets.only(top: 6),
                child: Row(
                  children: <Widget>[
                    const N11Chip('Đơn hẹn', kind: ChipKind.dark),
                    const SizedBox(width: N11Space.gap2),
                    Expanded(
                      child: Text(
                        'Muốn nhận món lúc ${m10When(o.scheduledFor!)}',
                        key: const Key('order-wanted'),
                        style: N11Text.body,
                      ),
                    ),
                  ],
                ),
              ),
            const Divider(height: N11Space.gap4, color: N11Colors.line),
            Row(
              children: <Widget>[
                Expanded(
                  child: Text(
                    o.money.expectedTotalVnd != null
                        ? 'Tổng dự kiến'
                        : 'Tiền món',
                    style: N11Text.bodyStrong,
                  ),
                ),
                Text(
                  m10Money(o.money.expectedTotalVnd ?? o.money.itemsVnd),
                  key: const Key('order-total'),
                  textAlign: TextAlign.right,
                  style: N11Text.title.copyWith(fontSize: 20),
                ),
              ],
            ),
            if (o.money.expectedTotalVnd == null)
              const Text(
                kNoFeeNote,
                key: Key('order-total-unknown'),
                style: N11Text.caption,
              ),
          ],
        ),
      ),
      if (o.ended &&
          widget.runtime.feedback != null &&
          widget.runtime.picker != null)
        customerOrderFeedbackCard(
          context,
          source: widget.runtime.feedback!,
          picker: widget.runtime.picker!,
          orderId: o.orderId,
          orderCode: o.code,
        ),
      if (o.addressChange != null)
        AddressChangeBanner(
          request: o.addressChange!,
          canCancel: o.can['cancel_address_change'] ?? false,
          onCancel: busy ? null : () => _cancelAddressChange(o),
        ),
      if (d?.feeDecision != null) _feeDecisionCard(o, d!, d.feeDecision!),
      if (o.edited && o.confirmedAt != null)
        N11Banner(
          key: const Key('order-edited'),
          kind: BannerKind.info,
          title: 'Quán đã chỉnh đơn',
          text:
              'Lý do: ${o.changeReason ?? '—'}. Bên dưới là bản đã chốt và số liệu ban đầu.',
        ),
      if (shipperHeld)
        OrderSection(
          id: 'shipper',
          title: 'Shipper',
          summary: '${d.shipperName} · ${d.state.label}',
          initiallyExpanded: true,
          trailing: QuickCall(phone: d.shipperPhone, who: 'shipper'),
          builder: (BuildContext _) => _shipperBody(d),
        )
      else if (d != null)
        _deliveryStatus(o, d),
      if (o.status == 'PREPARING' &&
          !(o.can['cancel'] ?? false) &&
          !(o.can['cancel_after_pickup'] ?? false))
        _cancelHelp(o, shopCall),
      OrderSection(
        id: 'shop',
        title: 'Quán',
        summary: shopCall == null
            ? o.shop.name
            : '${o.shop.name} · ${dialNumberText(shopCall) ?? ''}'.trimRight(),
        trailing: QuickCall(phone: shopCall, who: 'quán'),
        builder: (BuildContext _) => Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            ContactRow(
              name: o.shop.name,
              detail: o.shop.addressText,
              phone: shopCall,
              who: 'quán',
              showCall: false,
            ),
            if (!o.ended &&
                (o.shop.contact.zaloUrl != null ||
                    o.shop.contact.messengerUrl != null))
              _shopChats(o.shop.contact),
          ],
        ),
      ),
      OrderIncidentGuidance(
        role: 'CUSTOMER',
        orderStatus: o.status,
        deliveryState: d?.state.name,
        hasShipper: shipperHeld,
        shopPhone: shopCall,
        shipperPhone: d?.shipperPhone,
        onCallShop:
            shopCall != null ? () => orderPhoneDialer.dial(shopCall) : null,
        onCallShipper: d?.shipperPhone != null
            ? () => orderPhoneDialer.dial(d!.shipperPhone!)
            : null,
        onRequestAddressChange: (o.can['request_address_change'] ?? false) &&
                o.addressChange?.isPending != true
            ? () => _requestAddressChange(o)
            : null,
        canRequestAddressChange: (o.can['request_address_change'] ?? false) &&
            o.addressChange?.isPending != true,
        feePending: d?.feeDecision != null,
        isAfterPickup: d != null &&
            ['delivering', 'completed', 'failed'].contains(d.state.name),
      ),
      OrderSection(
        id: 'items',
        title: 'Món đã đặt',
        summary: orderLinesSummary(o.items, o.money.itemsVnd),
        initiallyExpanded: !o.ended,
        builder: (BuildContext _) =>
            OrderLinesBody(key: const Key('m10-lines'), lines: o.items),
      ),
      OrderSection(
        id: 'money',
        title: 'Tiền món và phí giao',
        summary: orderMoneySummary(o.money),
        initiallyExpanded: true,
        builder: (BuildContext _) => OrderMoneyBody(
          key: const Key('m10-money'),
          money: o.money,
          edited: o.edited,
          rejected: o.display == DisplayStatus.rejected,
        ),
      ),
      OrderSection(
        id: 'recipient',
        title: 'Người nhận',
        summary: '${o.recipient.name} · ${o.recipient.addressText}',
        builder: (BuildContext _) => Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            KeyValueRows(<(String, String)>[
              ('Tên', o.recipient.name),
              ('Số điện thoại', o.recipient.phone),
              ('Địa chỉ', o.recipient.addressText),
            ]),
            if (o.note != null)
              Text('Ghi chú: ${o.note}', style: N11Text.caption),
            if (o.deliveryNote != null)
              Text(
                'Hướng dẫn tìm đường: ${o.deliveryNote}',
                style: N11Text.caption,
              ),
          ],
        ),
      ),
      if (d != null || o.recipient.hasPin)
        OrderSection(
          id: 'map',
          title: 'Bản đồ giao hàng',
          summary: _mapSummary(o, d),
          builder: (BuildContext context) => OrderMapCard(
            framed: false,
            pickupLat: d?.pickupLat,
            pickupLng: d?.pickupLng,
            dropoffLat: d?.dropoffLat ?? o.recipient.lat,
            dropoffLng: d?.dropoffLng ?? o.recipient.lng,
            location: o.ended ? null : d?.location,
            mapBuilder: widget.mapBuilder ?? widget.runtime.mapBuilder,
            ended: o.ended,
            who: 'shipper',
            route: o.route,
            legacyReferenceOnly: o.legacyReferenceOnly,
          ),
        ),
      if (_chat != null) _chatSection(_chat!),
    ]);
  }

  Widget _cancelHelp(OrderView o, String? shopCall) => N11Card(
        key: const Key('order-cancel-help'),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            const Text('Hủy đơn', style: N11Text.label),
            const SizedBox(height: 4),
            const Text(
              'Quán đã xác nhận nên bạn không tự hủy được. Nếu cần hủy, hãy liên hệ quán.',
              style: N11Text.body,
            ),
            const SizedBox(height: N11Space.gap2),
            ContactRow(
              name: o.shop.name,
              phone: shopCall,
              who: 'quán',
              showCall: false,
            ),
          ],
        ),
      );

  Widget _shopChats(ShopContact c) {
    Future<void> open(String url, String what) async {
      var opened = false;
      try {
        opened = await widget.contactLauncher.openUrl(url);
      } on Object {
        opened = false;
      }
      if (opened || !mounted) {
        return;
      }
      await Clipboard.setData(ClipboardData(text: url));
      if (mounted) {
        m02Toast(
          context,
          'Không mở được $what. Đã sao chép liên kết để bạn dán vào ứng dụng khác.',
        );
      }
    }

    return Padding(
      padding: const EdgeInsets.only(top: N11Space.gap2),
      child: Wrap(
        spacing: N11Space.gap2,
        runSpacing: N11Space.gap2,
        children: <Widget>[
          if (c.zaloUrl != null)
            N11Button(
              key: const Key('order-shop-zalo'),
              label: 'Zalo',
              icon: Icons.chat_outlined,
              compact: true,
              kind: ButtonKind.secondary,
              onPressed: () => unawaited(open(c.zaloUrl!, 'Zalo')),
            ),
          if (c.messengerUrl != null)
            N11Button(
              key: const Key('order-shop-messenger'),
              label: 'Messenger',
              icon: Icons.forum_outlined,
              compact: true,
              kind: ButtonKind.secondary,
              onPressed: () => unawaited(open(c.messengerUrl!, 'Messenger')),
            ),
        ],
      ),
    );
  }

  static String _mapSummary(OrderView o, OrderDelivery? d) {
    if (o.ended) {
      return 'Xem bản đồ · Đơn đã kết thúc';
    }
    return d?.location != null
        ? 'Xem bản đồ · Đang theo dõi shipper'
        : 'Xem bản đồ · Chưa có vị trí shipper';
  }

  Widget _shipperBody(OrderDelivery d) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: <Widget>[
          ContactRow(
            name: d.shipperName!,
            detail: d.plate == null ? null : 'Biển số ${d.plate}',
            phone: d.shipperPhone,
            who: 'shipper',
            showCall: false,
          ),
          const SizedBox(height: N11Space.gap2),
          Align(
            alignment: Alignment.centerLeft,
            child: N11Chip(d.state.label, kind: m07StateChip(d.state).kind),
          ),
        ],
      );

  Widget _chatSection(OrderChatController chat) => ListenableBuilder(
        listenable: chat,
        builder: (BuildContext context, Widget? _) => OrderSection(
          id: 'chat',
          title: 'Trao đổi đơn hàng',
          summary: chat.summary,
          initiallyExpanded: true,
          builder: (BuildContext _) => OrderChatPanel(controller: chat),
        ),
      );

  Widget _feeDecisionCard(OrderView o, OrderDelivery d, OrderFeeDecision f) {
    final bool counter = f.state == 'COUNTERED';
    return Container(
      key: const Key('order-fee-decision'),
      margin: const EdgeInsets.only(bottom: N11Space.gap2),
      padding: const EdgeInsets.all(N11Space.gap3),
      decoration: BoxDecoration(
        color: N11Colors.yellowSoft,
        borderRadius: BorderRadius.circular(kRadiusControl),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          Text(
            counter
                ? 'Shipper muốn lấy phí giao ${m10Fee(f.offeredVnd)}'
                : 'Phí giao ${m10Fee(f.offeredVnd)} đang chờ bạn đồng ý',
            style: N11Text.bodyStrong,
          ),
          Text(
            counter
                ? 'Mức hiện tại là ${m10Fee(f.currentVnd)}. Bạn là người trả phí nên bạn quyết định. Nếu từ chối, đơn món vẫn giữ nguyên, phí giữ mức cũ và hệ thống tìm shipper khác.'
                : 'Bạn là người trả phí nên cần bạn đồng ý để shipper nhận đơn.',
            style: N11Text.caption,
          ),
          const SizedBox(height: N11Space.gap2),
          Row(
            children: <Widget>[
              Expanded(
                child: N11Button(
                  key: const Key('fee-accept'),
                  label: 'Đồng ý',
                  compact: true,
                  onPressed:
                      busy ? null : () => unawaited(_decideFee(o, d, true)),
                ),
              ),
              if (f.canDecline) ...<Widget>[
                const SizedBox(width: N11Space.gap2),
                Expanded(
                  child: N11Button(
                    key: const Key('fee-reject'),
                    label: 'Từ chối',
                    compact: true,
                    kind: ButtonKind.secondary,
                    onPressed:
                        busy ? null : () => unawaited(_decideFee(o, d, false)),
                  ),
                ),
              ],
            ],
          ),
        ],
      ),
    );
  }

  Widget _deliveryStatus(OrderView o, OrderDelivery d) {
    return N11Card(
      key: const Key('order-delivery'),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          const Text('Giao hàng', style: N11Text.label),
          const SizedBox(height: 4),
          Align(
            alignment: Alignment.centerLeft,
            child: N11Chip(d.state.label, kind: m07StateChip(d.state).kind),
          ),
          const SizedBox(height: N11Space.gap2),
          if (d.state == DeliveryState.waitingDriver)
            const Text(
              'Đang tìm shipper. Khi có shipper nhận, thông tin sẽ hiện ở đây.',
              style: N11Text.body,
            )
          else if (d.state == DeliveryState.searchStopped)
            const Text(
              'Chưa tìm được shipper — quán đang xử lý.',
              style: N11Text.body,
            )
          else if (d.state == DeliveryState.failed)
            Text(
              'Giao chưa thành công — quán đang xử lý.${d.resultReason == null ? '' : ' Lý do: ${d.resultReason}'}',
              key: const Key('order-failed'),
              style: N11Text.body,
            )
          else
            const SizedBox.shrink(),
          if ((d.state == DeliveryState.failed ||
                  d.state == DeliveryState.cancelledByMerchant) &&
              d.goodsCustody != null)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: ReasonNote(
                d.goodsCustody == 'SHIPPER'
                    ? 'Hàng chưa về quán hoặc chưa rõ. Hệ thống chỉ ghi nhận, không tự hoàn tiền hay bồi thường.'
                    : 'Quán đã xác nhận xử lý hàng.',
              ),
            ),
        ],
      ),
    );
  }
}

class _TimeChoice extends StatelessWidget {
  const _TimeChoice({
    super.key,
    required this.selected,
    required this.label,
    this.onTap,
  });

  final bool selected;
  final String label;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: kTapMin),
        child: Row(
          children: <Widget>[
            Icon(
              selected
                  ? Icons.radio_button_checked
                  : Icons.radio_button_unchecked,
              color: N11Colors.black,
              semanticLabel: selected ? 'Đã chọn' : 'Chưa chọn',
            ),
            const SizedBox(width: N11Space.gap2),
            Expanded(child: Text(label, style: N11Text.body)),
          ],
        ),
      ),
    );
  }
}
