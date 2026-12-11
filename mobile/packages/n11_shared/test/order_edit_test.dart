import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:n11_shared/n11_shared.dart';

Future<void> settle(WidgetTester tester) async {
  for (int i = 0; i < 8; i++) {
    await tester.pump(const Duration(milliseconds: 30));
  }
}

Future<void> mount(WidgetTester tester, Widget screen) async {
  tester.view.physicalSize = const Size(1080, 9000);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MaterialApp(theme: buildN11Theme(), home: screen));
  await settle(tester);
}

Future<void> tap(WidgetTester tester, Finder finder) async {
  await tester.ensureVisible(finder);
  await tester.tap(finder);
  await settle(tester);
}

Finder key(String value) => find.byKey(Key(value));

OrderRuntime runtimeOf(SampleOrderStore store) => OrderRuntime(customer: SampleCustomerOrders(store), shop: SampleShopOrders(store), cart: CartController(source: SampleCustomerOrders(store)));

void main() {
  testWidgets('"Sửa đơn" sits beside "Hủy đơn" only while the shop has not confirmed', (WidgetTester tester) async {
    final SampleOrderStore store = SampleOrderStore();
    final OrderRuntime runtime = runtimeOf(store);
    await mount(tester, CustomerOrderDetailScreen(runtime: runtime, orderId: store.seed()));
    expect(key('order-edit'), findsOneWidget);
    expect(key('order-cancel'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
    await mount(tester, CustomerOrderDetailScreen(runtime: runtime, orderId: store.seed(status: 'PREPARING')));
    expect(key('order-edit'), findsNothing);
  });

  testWidgets('the editor changes a quantity, the money is checked first, saving replaces the content once; closing it unsaved changes nothing', (WidgetTester tester) async {
    final SampleOrderStore store = SampleOrderStore();
    final OrderRuntime runtime = runtimeOf(store);
    final String id = store.seed();
    final OrderView before = await runtime.customer.get(id);
    final String itemId = before.items.first.itemId;
    await mount(tester, CustomerOrderDetailScreen(runtime: runtime, orderId: id));

    await tap(tester, key('order-edit'));
    expect(key('order-edit-save'), findsOneWidget);
    expect(tester.widget<N11Button>(key('order-edit-save')).onPressed, isNull, reason: 'the money must be checked first');
    tester.state<NavigatorState>(find.byType(Navigator).first).pop();
    await settle(tester);
    await settle(tester);
    await tester.pump(const Duration(seconds: 1));
    expect((await runtime.customer.get(id)).customerEditCount, 0);

    await tap(tester, key('order-edit'));
    await tap(tester, key('order-edit-plus-$itemId'));
    expect(tester.widget<N11Button>(key('order-edit-save')).onPressed, isNull);
    await tap(tester, key('order-edit-review'));
    expect(key('order-edit-compare'), findsOneWidget);
    expect(tester.widget<N11Button>(key('order-edit-save')).onPressed, isNotNull);
    await tap(tester, key('order-edit-plus-$itemId'));
    expect(tester.widget<N11Button>(key('order-edit-save')).onPressed, isNull);
    await tap(tester, key('order-edit-review'));
    await tap(tester, key('order-edit-save'));
    await tester.pump(const Duration(seconds: 1));

    final OrderView after = await runtime.customer.get(id);
    expect(after.customerEditCount, 1);
    expect(after.version, before.version + 1);
    expect(after.items.first.quantity, before.items.first.quantity + 2);
    expect(find.byKey(const Key('order-edit-save')), findsNothing, reason: 'back on the order');
  });

  testWidgets('the shop confirmed while the customer was editing: nothing is written and the customer is told to contact the shop', (WidgetTester tester) async {
    final SampleOrderStore store = SampleOrderStore();
    final OrderRuntime runtime = runtimeOf(store);
    final String id = store.seed();
    final OrderView before = await runtime.customer.get(id);
    await mount(tester, CustomerOrderDetailScreen(runtime: runtime, orderId: id));
    await tap(tester, key('order-edit'));
    await tap(tester, key('order-edit-plus-${before.items.first.itemId}'));
    await tap(tester, key('order-edit-review'));
    await runtime.shop.confirm(id, expectedVersion: before.version, key: 'k-confirm');
    await tap(tester, key('order-edit-save'));
    expect(key('order-edit-locked'), findsOneWidget);
    expect(find.textContaining('liên hệ quán'), findsWidgets);
    expect(tester.widget<N11Button>(key('order-edit-save')).onPressed, isNull);
    expect((await runtime.customer.get(id)).customerEditCount, 0);
  });

  testWidgets('two lines of one dish with different notes open without a duplicate-key error and each row edits on its own', (WidgetTester tester) async {
    final SampleOrderStore store = SampleOrderStore();
    final OrderRuntime runtime = runtimeOf(store);
    final String id = store.seed();
    final OrderView before = await runtime.customer.get(id);
    final SampleDish dish = kSampleDishes[0];
    final SampleDish other = kSampleDishes[2];
    final CheckoutDraft draft = CheckoutDraft(
      shopId: before.shop.shopId,
      shopName: before.shop.name,
      lines: <DraftLine>[
        DraftLine(itemId: dish.id, name: dish.name, quantity: 2, priceVnd: 45000),
        DraftLine(itemId: dish.id, name: dish.name, quantity: 1, priceVnd: 45000, note: 'Ít cay'),
        DraftLine(itemId: other.id, name: other.name, quantity: 1, priceVnd: 5000, note: 'Ít đá'),
      ],
      note: before.note,
      deliveryNote: before.deliveryNote,
      recipientName: before.recipient.name,
      recipientPhone: before.recipient.phone,
      address: DraftAddress.typed(before.recipient.addressText, lat: before.recipient.lat, lng: before.recipient.lng),
      scheduledFor: null,
      tipVnd: before.money.fee.tipVnd,
    );
    final CheckoutPreview preview = await runtime.customer.preview(draft);
    await runtime.customer.editOrder(id, draft, preview: preview, expectedVersion: before.version, key: 'k-dup-lines');

    await mount(tester, CustomerOrderDetailScreen(runtime: runtime, orderId: id));
    await tap(tester, key('order-edit'));
    expect(tester.takeException(), isNull);
    expect(key('order-edit-line-${dish.id}'), findsOneWidget);
    expect(key('order-edit-line-${dish.id}|Ít cay'), findsOneWidget);
    expect(tester.widget<Text>(key('order-edit-qty-${dish.id}|Ít cay')).data, '1');
    await tap(tester, key('order-edit-plus-${dish.id}|Ít cay'));
    expect(tester.widget<Text>(key('order-edit-qty-${dish.id}|Ít cay')).data, '2');
    expect(tester.widget<Text>(key('order-edit-qty-${dish.id}')).data, '2');
  });

  testWidgets('"Thêm món" lists the shop\'s dishes and an added dish joins the draft; an empty order cannot be priced', (WidgetTester tester) async {
    final SampleOrderStore store = SampleOrderStore();
    final OrderRuntime runtime = runtimeOf(store);
    final String id = store.seed();
    final OrderView before = await runtime.customer.get(id);
    await mount(tester, CustomerOrderDetailScreen(runtime: runtime, orderId: id));
    await tap(tester, key('order-edit'));
    await tap(tester, key('order-edit-add'));
    final SampleDish extra = kSampleDishes.firstWhere((SampleDish d) => before.items.every((OrderLine l) => l.itemId != d.id));
    await tap(tester, key('order-edit-add-${extra.id}'));
    expect(key('order-edit-line-${extra.id}'), findsOneWidget);
    for (final OrderLine l in before.items) {
      final String rowId = l.note == null ? l.itemId : '${l.itemId}|${l.note}';
      await tap(tester, key('order-edit-remove-$rowId'));
    }
    await tap(tester, key('order-edit-remove-${extra.id}'));
    await tap(tester, key('order-edit-review'));
    expect(key('order-edit-message'), findsOneWidget);
    expect(find.textContaining('Hủy đơn'), findsWidgets);
  });

  testWidgets('#514 add dish handles an offline read, and locks a double tap until the picker closes', (WidgetTester tester) async {
    final SampleOrderStore store = SampleOrderStore();
    final _DelayedMenuCustomer customer = _DelayedMenuCustomer(store);
    final OrderRuntime runtime = OrderRuntime(customer: customer, shop: SampleShopOrders(store), cart: CartController(source: customer));
    final OrderView order = await customer.get(store.seed());
    await mount(tester, OrderEditScreen(runtime: runtime, order: order));
    final Finder add = key('order-edit-add');
    await tester.ensureVisible(add);
    await tester.tap(add);
    await tester.tap(add);
    await settle(tester);
    expect(customer.reads, 1);
    expect(tester.widget<N11Button>(add).onPressed, isNull);

    customer.pending.completeError(const M07Failure(M07FailureKind.offline));
    await settle(tester);
    expect(tester.takeException(), isNull);
    expect(key('order-edit-menu-failed'), findsOneWidget);
    customer.pending = Completer<void>();
    await tap(tester, key('m07-retry'));
    expect(customer.reads, 2);
    customer.pending.complete();
    await tester.pumpAndSettle();
    expect(key('order-edit-menu'), findsOneWidget);
    expect(tester.widget<N11Button>(add).onPressed, isNull);

    tester.state<NavigatorState>(find.byType(Navigator).first).pop();
    await tester.pumpAndSettle();
    expect(key('order-edit-menu'), findsNothing);
    expect(tester.widget<N11Button>(add).onPressed, isNotNull);
  });

  testWidgets('#582 a scheduled order can be edited while the shop is closed: the preview carries the scheduled time and saving keeps it', (WidgetTester tester) async {
    final SampleOrderStore store = SampleOrderStore();
    final _ClosedShopCustomer customer = _ClosedShopCustomer(store);
    final OrderRuntime runtime = OrderRuntime(customer: customer, shop: SampleShopOrders(store), cart: CartController(source: customer));
    final String id = store.seed(scheduledFor: DateTime.now().add(const Duration(days: 1)));
    final OrderView before = await customer.get(id);
    await mount(tester, CustomerOrderDetailScreen(runtime: runtime, orderId: id));
    await tap(tester, key('order-edit'));
    await tap(tester, key('order-edit-plus-${before.items.first.itemId}'));
    await tap(tester, key('order-edit-review'));
    expect(customer.previewed.single, before.scheduledFor);
    expect(key('order-edit-message'), findsNothing);
    await tap(tester, key('order-edit-save'));
    await tester.pump(const Duration(seconds: 1));

    final OrderView after = await customer.get(id);
    expect(after.customerEditCount, 1);
    expect(after.scheduledFor, before.scheduledFor);
  });

  for (final String blocker in <String>['SCHEDULE_TOO_SOON', 'SCHEDULE_OUTSIDE_HOURS']) {
    testWidgets('#582 $blocker does not block an edit, because editing cannot change the scheduled time', (WidgetTester tester) async {
      final SampleOrderStore store = SampleOrderStore();
      final _ClosedShopCustomer customer = _ClosedShopCustomer(store, scheduledBlockers: <String>[blocker]);
      final OrderRuntime runtime = OrderRuntime(customer: customer, shop: SampleShopOrders(store), cart: CartController(source: customer));
      final String id = store.seed(scheduledFor: DateTime.now().add(const Duration(minutes: 10)));
      await mount(tester, CustomerOrderDetailScreen(runtime: runtime, orderId: id));
      await tap(tester, key('order-edit'));
      await tap(tester, key('order-edit-review'));
      expect(key('order-edit-message'), findsNothing);
      await tap(tester, key('order-edit-save'));
      await tester.pump(const Duration(seconds: 1));
      expect((await customer.get(id)).customerEditCount, 1);
    });
  }

  testWidgets('#582 a scheduled order still cannot be saved when the shop itself is unavailable', (WidgetTester tester) async {
    final SampleOrderStore store = SampleOrderStore();
    final _ClosedShopCustomer customer = _ClosedShopCustomer(store, scheduledBlockers: <String>['SHOP_NOT_OPEN']);
    final OrderRuntime runtime = OrderRuntime(customer: customer, shop: SampleShopOrders(store), cart: CartController(source: customer));
    final OrderView order = await customer.get(store.seed(scheduledFor: DateTime.now().add(const Duration(days: 1))));
    await mount(tester, OrderEditScreen(runtime: runtime, order: order));
    await tap(tester, key('order-edit-review'));
    expect(key('order-edit-message'), findsOneWidget);
    expect(tester.widget<N11Button>(key('order-edit-save')).onPressed, isNull);
  });

  testWidgets('#582 a schedule blocker does not hide a dish that is no longer sold', (WidgetTester tester) async {
    final SampleOrderStore store = SampleOrderStore();
    final _ClosedShopCustomer customer = _ClosedShopCustomer(store, scheduledBlockers: <String>['SCHEDULE_TOO_SOON'], dishGone: true);
    final OrderRuntime runtime = OrderRuntime(customer: customer, shop: SampleShopOrders(store), cart: CartController(source: customer));
    final OrderView order = await customer.get(store.seed(scheduledFor: DateTime.now().add(const Duration(minutes: 10))));
    await mount(tester, OrderEditScreen(runtime: runtime, order: order));
    await tap(tester, key('order-edit-review'));
    expect(key('order-edit-message'), findsOneWidget);
    expect(tester.widget<N11Button>(key('order-edit-save')).onPressed, isNull);
  });

  testWidgets('the shop sees "Khách vừa cập nhật đơn hàng" on the newest version only after the customer edited', (WidgetTester tester) async {
    final SampleOrderStore store = SampleOrderStore();
    final OrderRuntime runtime = runtimeOf(store);
    final String id = store.seed();
    await mount(tester, ShopOrderDetailScreen(runtime: runtime, orderId: id));
    expect(key('order-customer-edited'), findsNothing);
    await tester.pumpWidget(const SizedBox());
    final OrderView before = await runtime.customer.get(id);
    final OrderLine first = before.items.first;
    final CheckoutPreview preview = CheckoutPreview.fromJson(<String, Object?>{'ok': true, 'blockers': <Object?>[], 'lines': <Object?>[], 'items_total_vnd': 1, 'expected_total_vnd': null, 'fee': <String, Object?>{'status': 'UNAVAILABLE', 'distance_m': null, 'fee_vnd': null, 'reason': null, 'policy_version': null, 'snapshot': 's'}});
    await runtime.customer.editOrder(id, CheckoutDraft(shopId: before.shop.shopId, shopName: before.shop.name, lines: <DraftLine>[DraftLine(itemId: first.itemId, name: first.name, quantity: first.quantity + 1, priceVnd: first.unitPriceVnd)], note: null, recipientName: 'An', recipientPhone: '0912345678', address: DraftAddress.typed('Hà Nội'), scheduledFor: null), preview: preview, expectedVersion: before.version, key: 'k');
    await mount(tester, ShopOrderDetailScreen(runtime: runtime, orderId: id));
    expect(key('order-customer-edited'), findsOneWidget);
    expect(find.textContaining('Khách vừa cập nhật đơn hàng'), findsWidgets);
  });

  testWidgets('regression: an order with a 20.000đ tip keeps the tip and the proposed fee when only the note is edited', (WidgetTester tester) async {
    final SampleOrderStore store = SampleOrderStore();
    final OrderRuntime runtime = runtimeOf(store);
    final String id = store.seed(tipVnd: 20000);
    final OrderView before = await runtime.customer.get(id);
    expect(before.money.fee.tipVnd, 20000);
    expect(before.money.fee.estimateVnd, 30000);
    await mount(tester, CustomerOrderDetailScreen(runtime: runtime, orderId: id));
    await tap(tester, key('order-edit'));
    await tester.enterText(key('order-edit-note'), 'Ít cay');
    await settle(tester);
    await tap(tester, key('order-edit-review'));
    expect(key('order-edit-tip'), findsOneWidget);
    await tap(tester, key('order-edit-save'));
    await tester.pump(const Duration(seconds: 1));

    final OrderView after = await runtime.customer.get(id);
    expect(after.note, 'Ít cay');
    expect(after.version, before.version + 1);
    expect(after.money.fee.tipVnd, 20000, reason: 'the tip the customer chose must survive a note-only edit');
    expect(after.money.fee.estimateVnd, before.money.fee.estimateVnd, reason: 'the proposed fee must not change after saving');
    expect(after.money.fee.customerProposed, isTrue);
  });

  testWidgets('a rejected order shows the reason of the shop and no remaining-amount row; the paid amount stays as history', (WidgetTester tester) async {
    final SampleOrderStore store = SampleOrderStore();
    final OrderRuntime runtime = runtimeOf(store);
    final String id = store.seed();
    final OrderView before = await runtime.customer.get(id);
    await runtime.shop.reject(id, reason: 'Hết nguyên liệu', expectedVersion: before.version, key: 'k-reject');
    await mount(tester, CustomerOrderDetailScreen(runtime: runtime, orderId: id));
    expect(find.text('Lý do: Hết nguyên liệu'), findsOneWidget);
    expect(key('order-reject-reason'), findsOneWidget);
    expect(key('m10-items-remaining'), findsNothing);
    expect(find.text('Đã thanh toán tiền món'), findsWidgets);
  });

  testWidgets('the customer and the shop editors show each dish note beside its quantity', (WidgetTester tester) async {
    final SampleOrderStore store = SampleOrderStore();
    final OrderRuntime runtime = runtimeOf(store);
    final String id = store.seed();
    final OrderView before = await runtime.customer.get(id);
    final OrderLine first = before.items.first;
    final CheckoutPreview preview = CheckoutPreview.fromJson(<String, Object?>{'ok': true, 'blockers': <Object?>[], 'lines': <Object?>[], 'items_total_vnd': 1, 'expected_total_vnd': null, 'fee': <String, Object?>{'status': 'UNAVAILABLE', 'distance_m': null, 'fee_vnd': null, 'reason': null, 'policy_version': null, 'snapshot': 's'}});
    await runtime.customer.editOrder(id, CheckoutDraft(shopId: before.shop.shopId, shopName: before.shop.name, lines: <DraftLine>[DraftLine(itemId: first.itemId, name: first.name, quantity: first.quantity, priceVnd: first.unitPriceVnd, note: 'Không hành')], note: null, recipientName: 'An', recipientPhone: '0912345678', address: DraftAddress.typed('Hà Nội'), scheduledFor: null), preview: preview, expectedVersion: before.version, key: 'k-note');
    final OrderView edited = await runtime.customer.get(id);
    final String lineId = edited.items.first.lineId;

    await mount(tester, OrderEditScreen(runtime: runtime, order: edited));
    expect(find.textContaining('Ghi chú: Không hành'), findsOneWidget);
    tester.state<NavigatorState>(find.byType(Navigator).first).pop();
    await tester.pumpWidget(const SizedBox());

    await mount(tester, ShopOrderDetailScreen(runtime: runtime, orderId: id));
    await tap(tester, key('order-edit'));
    expect(key('edit-note-$lineId'), findsOneWidget);
    expect(find.text('Ghi chú: Không hành'), findsWidgets);
  });
}

class _DelayedMenuCustomer extends SampleCustomerOrders {
  _DelayedMenuCustomer(super.store);

  int reads = 0;
  Completer<void> pending = Completer<void>();

  @override
  Future<List<EditDish>> editMenu(String id) async {
    reads++;
    await pending.future;
    return super.editMenu(id);
  }
}

class _ClosedShopCustomer extends SampleCustomerOrders {
  _ClosedShopCustomer(super.store, {this.scheduledBlockers = const <String>[], this.dishGone = false});

  final List<String> scheduledBlockers;
  final bool dishGone;
  final List<DateTime?> previewed = <DateTime?>[];

  @override
  Future<CheckoutPreview> preview(CheckoutDraft draft) async {
    previewed.add(draft.scheduledFor);
    final CheckoutPreview open = await super.preview(draft);
    final List<String> blockers = draft.scheduledFor == null ? <String>['SHOP_NOT_OPEN'] : scheduledBlockers;
    final List<PreviewLine> lines = <PreviewLine>[
      for (final PreviewLine l in open.lines)
        PreviewLine(itemId: l.itemId, name: l.name, note: l.note, quantity: l.quantity, priceVnd: dishGone ? null : l.priceVnd, issue: dishGone ? 'ITEM_UNAVAILABLE' : l.issue),
    ];
    return CheckoutPreview(ok: blockers.isEmpty && !dishGone, blockers: blockers, lines: lines, itemsVnd: open.itemsVnd, feeEstimateVnd: open.feeEstimateVnd, feeDistanceM: open.feeDistanceM, expectedTotalVnd: open.expectedTotalVnd, tipVnd: open.tipVnd, feeStatus: open.feeStatus, feeReason: open.feeReason, quoteSnapshot: open.quoteSnapshot);
  }
}
