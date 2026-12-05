import '../address_change/address_change_models.dart';
import '../m10/m10_models.dart' show OrderRoute;
// M07 (delivery flow) data the phone screens draw. Wire contract: docs/current/M07-implementation-20261018.md section 5.
//
// PRIVACY BY TYPE. [OfferView] (what a Shipper sees BEFORE accepting) has no field for a customer phone, a detailed address or a drop-off
// coordinate, so no screen built on it can show one. Money is whole VND; a fee that is not known is `null` (shown "Chưa xác định phí"),
// never 0. A position always carries the time it was recorded; a stale one is never drawn as live.

/// The states of a delivery (docs section 3). `pickedUp` is a milestone: the server moves straight to `delivering`.
enum DeliveryState { waitingDriver, accepted, locationConfirmed, pickedUp, delivering, completed, failed, cancelledByMerchant, cancelledBySystem, searchStopped }

DeliveryState deliveryStateOf(String wire) => switch (wire) {
      'waiting_driver' => DeliveryState.waitingDriver,
      'accepted' => DeliveryState.accepted,
      'location_confirmed' => DeliveryState.locationConfirmed,
      'picked_up' => DeliveryState.pickedUp,
      'delivering' => DeliveryState.delivering,
      'completed' => DeliveryState.completed,
      'failed' => DeliveryState.failed,
      'cancelled_by_system' => DeliveryState.cancelledBySystem,
      'cancelled_by_merchant' => DeliveryState.cancelledByMerchant,
      'search_stopped' => DeliveryState.searchStopped,
      _ => throw FormatException('delivery state $wire'),
    };

extension DeliveryStateText on DeliveryState {
  bool get isActive => switch (this) {
        DeliveryState.waitingDriver || DeliveryState.accepted || DeliveryState.locationConfirmed || DeliveryState.pickedUp || DeliveryState.delivering => true,
        _ => false,
      };

  /// Before the goods are picked up: cancelling is still allowed.
  bool get beforePickup => switch (this) {
        DeliveryState.waitingDriver || DeliveryState.accepted || DeliveryState.locationConfirmed || DeliveryState.searchStopped => true,
        _ => false,
      };

  String get label => switch (this) {
        DeliveryState.waitingDriver => 'Đang tìm shipper',
        DeliveryState.accepted => 'Shipper đã nhận',
        DeliveryState.locationConfirmed => 'Chờ lấy hàng',
        DeliveryState.pickedUp || DeliveryState.delivering => 'Đang giao',
        DeliveryState.completed => 'Giao thành công',
        DeliveryState.failed => 'Giao thất bại',
        DeliveryState.cancelledBySystem => 'Đã hủy yêu cầu giao',
        DeliveryState.cancelledByMerchant => 'Đã hủy yêu cầu giao',
        DeliveryState.searchStopped => 'Đã ngừng tìm',
      };
}

/// Where the latest position stands. `lost` and `stale` are never drawn as live.
enum Freshness { live, stale, lost }

Freshness freshnessOf(String wire) => switch (wire) {
      'LIVE' => Freshness.live,
      'STALE' => Freshness.stale,
      'LOST' => Freshness.lost,
      _ => throw FormatException('freshness $wire'),
    };

// ---- parsing helpers -------------------------------------------------------------------------------------------------

Map<String, Object?> _obj(Object? v) => v is Map<String, Object?> ? v : throw const FormatException('object');
List<Object?> _list(Object? v) => v is List<Object?> ? v : throw const FormatException('list');
String _str(Object? v) => v is String ? v : throw const FormatException('string');
String? _strOrNull(Object? v) => v == null ? null : _str(v);
int _int(Object? v) => v is int ? v : throw const FormatException('int');
int? _intOrNull(Object? v) => v == null ? null : _int(v);
bool _bool(Object? v) => v is bool ? v : throw const FormatException('bool');
double _num(Object? v) => v is num ? v.toDouble() : throw const FormatException('number');
double? _numOrNull(Object? v) => v == null ? null : _num(v);
DateTime _time(Object? v) => DateTime.parse(_str(v));
DateTime? _timeOrNull(Object? v) => v == null ? null : _time(v);

// ---- delivery --------------------------------------------------------------------------------------------------------

/// One band of the fee table in force. The shop picks one for an address with no map point; the amount is that band's own fee and the
/// distance is an estimate the app says so about, never a measured route.
class FeeBand {
  const FeeBand({required this.index, required this.fromM, required this.toM, required this.feeVnd});

  factory FeeBand.fromJson(Object? raw) {
    final Map<String, Object?> m = _obj(raw);
    return FeeBand(index: _int(m['index']), fromM: _int(m['from_m']), toM: _int(m['to_m']), feeVnd: _int(m['fee_vnd']));
  }

  final int index;
  final int fromM;
  final int toM;
  final int feeVnd;

  /// "Dưới 3 km", "3 – 6 km"...
  String get rangeText {
    String km(int m) => m % 1000 == 0 ? '${m ~/ 1000}' : (m / 1000).toStringAsFixed(1).replaceAll('.', ',');
    return fromM == 0 ? 'Dưới ${km(toM)} km' : '${km(fromM)} – ${km(toM)} km';
  }
}

class AgreementSummary {
  const AgreementSummary({required this.state, required this.proposedVnd, this.counterVnd, required this.reasonCode, this.reasonNote, required this.expiresAt});

  factory AgreementSummary.fromJson(Object? raw) {
    final Map<String, Object?> m = _obj(raw);
    return AgreementSummary(
      state: _str(m['state']),
      proposedVnd: _int(m['proposed_vnd']),
      counterVnd: _intOrNull(m['counter_vnd']),
      reasonCode: _str(m['reason_code']),
      reasonNote: _strOrNull(m['reason_note']),
      expiresAt: _time(m['expires_at']),
    );
  }

  /// PROPOSED, COUNTERED, AWAITING_CUSTOMER, ACCEPTED, DECLINED, EXPIRED or LOCKED (M06).
  final String state;
  final int proposedVnd;
  final int? counterVnd;
  final String reasonCode;
  final String? reasonNote;
  final DateTime expiresAt;
}

/// A Shipper's proposal to change a FINAL fee (the fee table's amount or an agreed one), waiting for whoever pays. The fee in force stays [currentVnd] until the payer
/// agrees; until then the goods are not picked up.
class FeeNegotiation {
  const FeeNegotiation({required this.currentVnd, required this.offeredVnd, required this.decider, required this.byMe, this.answerExpiresAt});

  factory FeeNegotiation.fromJson(Object? raw) {
    final Map<String, Object?> m = _obj(raw);
    return FeeNegotiation(
      currentVnd: _int(m['current_vnd']),
      offeredVnd: _int(m['offered_vnd']),
      decider: _str(m['decider']),
      byMe: m['by_me'] == true,
      answerExpiresAt: _timeOrNull(m['answer_expires_at']),
    );
  }

  final int currentVnd;
  final int offeredVnd;

  /// CUSTOMER or SHOP: who answers.
  final String decider;

  /// The reader is the Shipper who proposed it.
  final bool byMe;
  final DateTime? answerExpiresAt;

  String get deciderText => decider == 'CUSTOMER' ? 'khách' : 'quán';
}

class FeeView {
  const FeeView({required this.mode, required this.payer, required this.status, this.amountVnd, this.distanceM, this.agreement, this.decider, this.basis, this.negotiation});

  factory FeeView.fromJson(Object? raw) {
    final Map<String, Object?> m = _obj(raw);
    final String payer = _str(m['payer']);
    if (payer != 'CUSTOMER' && payer != 'SHOP' && payer != 'SENDER' && payer != 'RECIPIENT') {
      throw const FormatException('payer');
    }
    return FeeView(
      mode: _str(m['mode']),
      payer: payer,
      status: _str(m['status']),
      amountVnd: _intOrNull(m['amount_vnd']),
      distanceM: _intOrNull(m['distance_m']),
      agreement: m['agreement'] == null ? null : AgreementSummary.fromJson(m['agreement']),
      decider: _strOrNull(m['decider']),
      basis: _strOrNull(m['basis']),
      negotiation: m['negotiation'] == null ? null : FeeNegotiation.fromJson(m['negotiation']),
    );
  }

  /// A Shipper's proposal about the final fee that waits for the payer (null when none). Null from an older server.
  final FeeNegotiation? negotiation;

  /// Who answers a fee the Shipper proposes: CUSTOMER (an order the customer pays, answered in 11Food) or SHOP (the shop pays, or a DIRECT call
  /// where the shop answers for a customer without an app). Null from an older server.
  final String? decider;

  /// How the amount was found: ROUTE (measured), ESTIMATED_BAND (a band the shop chose for an address with no map point: an estimate) or null.
  final String? basis;

  bool get estimated => basis == 'ESTIMATED_BAND';

  /// STANDARD, AGREED or PICKUP_AGREEMENT.
  final String mode;

  /// CUSTOMER or SHOP.
  final String payer;

  /// FINAL, UNKNOWN, PENDING_AGREEMENT or AWAITING_CUSTOMER.
  final String status;

  /// null = not determined: shown "Chưa xác định phí", never 0đ.
  final int? amountVnd;
  final int? distanceM;
  final AgreementSummary? agreement;

  bool get isFinal => status == 'FINAL' && amountVnd != null;
  String get payerText => switch (payer) {
    'SENDER' => 'Người gửi trả ship',
    'RECIPIENT' => 'Người nhận trả ship',
    'SHOP' => 'Quán trả ship',
    _ => 'Khách trả ship',
  };
}

class RecipientView {
  const RecipientView({required this.name, this.phone, this.addressText, this.lat, this.lng});

  factory RecipientView.fromJson(Object? raw) {
    final Map<String, Object?> m = _obj(raw);
    return RecipientView(name: _str(m['name']), phone: _strOrNull(m['phone']), addressText: _strOrNull(m['address_text']), lat: _numOrNull(m['lat']), lng: _numOrNull(m['lng']));
  }

  final String name;
  final String? phone;
  final String? addressText;
  final double? lat;
  final double? lng;

  bool get hasPoint => lat != null && lng != null;
}

class PickupView {
  const PickupView({required this.shopName, this.phone, this.addressText, this.lat, this.lng});

  factory PickupView.fromJson(Object? raw) {
    final Map<String, Object?> m = _obj(raw);
    return PickupView(shopName: _str(m['shop_name']), phone: _strOrNull(m['phone']), addressText: _strOrNull(m['address_text']), lat: _numOrNull(m['lat']), lng: _numOrNull(m['lng']));
  }

  final String shopName;
  final String? phone;
  final String? addressText;
  final double? lat;
  final double? lng;
}

class GoodsView {
  const GoodsView({required this.description, required this.valueVnd, required this.paidVnd, this.codVnd, this.recipientPaysVnd});

  factory GoodsView.fromJson(Object? raw) {
    final Map<String, Object?> m = _obj(raw);
    return GoodsView(
      description: _str(m['description']),
      valueVnd: _int(m['value_vnd']),
      paidVnd: _int(m['paid_vnd']),
      codVnd: _intOrNull(m['cod_vnd']),
      recipientPaysVnd: _intOrNull(m['recipient_pays_vnd']),
    );
  }

  final String description;
  final int valueVnd;
  final int paidVnd;
  final int? codVnd;
  final int? recipientPaysVnd;

  int get unpaidVnd => valueVnd - paidVnd;
}

class SearchView {
  const SearchView({required this.startedAt, required this.expiresAt, required this.serverNow, this.stoppedAt});

  factory SearchView.fromJson(Object? raw) {
    final Map<String, Object?> m = _obj(raw);
    return SearchView(startedAt: _time(m['started_at']), expiresAt: _time(m['expires_at']), serverNow: _time(m['server_now']), stoppedAt: _timeOrNull(m['stopped_at']));
  }

  final DateTime startedAt;
  final DateTime expiresAt;

  /// The server clock when the answer was made: the countdown is drawn from it, never from the phone clock.
  final DateTime serverNow;
  final DateTime? stoppedAt;

  /// Whole minutes the search has been running at [serverNow].
  int get elapsedMinutes => serverNow.difference(startedAt).inMinutes;

  Duration get remaining {
    final Duration left = expiresAt.difference(serverNow);
    return left.isNegative ? Duration.zero : left;
  }
}

class AssignmentView {
  const AssignmentView({required this.assignmentId, required this.shipperName, this.shipperPhone, this.plateNumber, required this.acceptedAt, this.pickedUpAt, required this.destinationConfirmed});

  factory AssignmentView.fromJson(Object? raw) {
    final Map<String, Object?> m = _obj(raw);
    final Map<String, Object?> s = _obj(m['shipper']);
    return AssignmentView(
      assignmentId: _str(m['assignment_id']),
      shipperName: _str(s['name']),
      shipperPhone: _strOrNull(s['phone']),
      plateNumber: _strOrNull(s['plate_number']),
      acceptedAt: _time(m['accepted_at']),
      pickedUpAt: _timeOrNull(m['picked_up_at']),
      destinationConfirmed: _bool(m['destination_confirmed']),
    );
  }

  final String assignmentId;
  final String shipperName;
  final String? shipperPhone;
  final String? plateNumber;
  final DateTime acceptedAt;
  final DateTime? pickedUpAt;
  final bool destinationConfirmed;
}

class LocationView {
  const LocationView({required this.lat, required this.lng, required this.recordedAt, required this.ageSeconds, required this.freshness});

  factory LocationView.fromJson(Object? raw) {
    final Map<String, Object?> m = _obj(raw);
    return LocationView(lat: _num(m['lat']), lng: _num(m['lng']), recordedAt: _time(m['recorded_at']), ageSeconds: _int(m['age_seconds']), freshness: freshnessOf(_str(m['freshness'])));
  }

  final double lat;
  final double lng;
  final DateTime recordedAt;
  final int ageSeconds;
  final Freshness freshness;
}

class ResultView {
  const ResultView({required this.outcome, required this.at, this.reason, this.goodsCondition});

  factory ResultView.fromJson(Object? raw) {
    final Map<String, Object?> m = _obj(raw);
    return ResultView(outcome: _str(m['outcome']), at: _time(m['at']), reason: _strOrNull(m['reason']), goodsCondition: _strOrNull(m['goods_condition']));
  }

  final String outcome;
  final DateTime at;
  final String? reason;
  final String? goodsCondition;
}

/// Who holds the goods after a failed delivery. Responsibility is not tied to the terminal state.
class IncidentView {
  const IncidentView({required this.incidentId, required this.status, required this.custody, required this.reason, required this.openedAt});

  factory IncidentView.fromJson(Object? raw) {
    final Map<String, Object?> m = _obj(raw);
    return IncidentView(incidentId: _str(m['incident_id']), status: _str(m['status']), custody: _str(m['custody']), reason: _str(m['reason']), openedAt: _time(m['opened_at']));
  }

  final String incidentId;

  /// OPEN or CLOSED.
  final String status;

  /// SHIPPER (still with the Shipper or unknown), SHOP (back at the shop) or HANDLED (dealt with, no new delivery).
  final String custody;
  final String reason;
  final DateTime openedAt;

  bool get isOpen => status == 'OPEN';

  String get custodyText => switch (custody) {
        'SHOP' => 'Hàng đã về quán',
        'HANDLED' => 'Đã xử lý, không giao tiếp',
        _ => 'Hàng đang ở shipper hoặc chưa rõ',
      };
}

class TimelineEntry {
  const TimelineEntry({required this.at, required this.type, required this.actor, this.note});

  factory TimelineEntry.fromJson(Object? raw) {
    final Map<String, Object?> m = _obj(raw);
    return TimelineEntry(at: _time(m['at']), type: _str(m['type']), actor: _str(m['actor']), note: _strOrNull(m['note']));
  }

  final DateTime at;
  final String type;
  final String actor;
  final String? note;
}

/// One milestone of "Diễn biến", already put in plain words by the server (no event key, no internal code). The order chat draws the same milestones as lines of its feed.
class StoryEntry {
  const StoryEntry({required this.at, required this.text});

  factory StoryEntry.fromJson(Object? raw) {
    final Map<String, Object?> m = _obj(raw);
    return StoryEntry(at: _time(m['at']), text: _str(m['text']));
  }

  final DateTime at;
  final String text;
}

List<StoryEntry> storyOf(Object? raw) => <StoryEntry>[for (final Object? t in _list(raw ?? <Object?>[])) StoryEntry.fromJson(t)];

/// One delivery as the shop (full) or the assigned Shipper (after accepting) sees it. The server decides which fields are filled;
/// a field the caller may not see is null.
class DeliveryView {
  const DeliveryView({
    required this.deliveryId,
    required this.code,
    required this.source,
    this.orderId,
    this.previousDeliveryId,
    required this.state,
    this.ownOutcome,
    required this.version,
    required this.pickup,
    required this.recipient,
    required this.goods,
    required this.fee,
    required this.search,
    this.note,
    this.dropoffNote,
    this.assignment,
    this.feeProposerName,
    this.location,
    this.result,
    this.incident,
    this.can = const <String>{},
    this.timeline = const <TimelineEntry>[],
    this.story = const <StoryEntry>[],
    this.addressChange,
    this.route,
    this.legacyReferenceOnly = false,
    this.commissionVnd,
  });

  factory DeliveryView.fromJson(Object? raw) {
    final Map<String, Object?> m = _obj(raw);
    final Map<String, Object?> can = _obj(m['can'] ?? <String, Object?>{});
    final Object? assignment = m['assignment'];
    // Older customer responses used a placeholder assignment for the fee proposer.
    final bool proposalOnly = m['source'] == 'CUSTOMER' && assignment is Map && assignment['assignment_id'] == null;
    return DeliveryView(
      deliveryId: _str(m['delivery_id']),
      code: _str(m['display_code'] ?? m['code']),
      source: _str(m['source']),
      orderId: _strOrNull(m['order_id']),
      previousDeliveryId: _strOrNull(m['previous_delivery_id']),
      state: deliveryStateOf(_str(m['state'])),
      ownOutcome: _strOrNull(m['own_outcome']),
      version: _int(m['version']),
      pickup: PickupView.fromJson(m['pickup']),
      recipient: RecipientView.fromJson(m['recipient']),
      goods: GoodsView.fromJson(<String, Object?>{
        ..._obj(m['goods']),
        if (m.containsKey('cod_vnd')) 'cod_vnd': m['cod_vnd'],
        if (m.containsKey('recipient_pays_vnd')) 'recipient_pays_vnd': m['recipient_pays_vnd'],
      }),
      fee: FeeView.fromJson(m['fee']),
      search: SearchView.fromJson(m['search']),
      note: _strOrNull(m['note']),
      dropoffNote: _strOrNull(m['dropoff_note']),
      assignment: assignment == null || proposalOnly ? null : AssignmentView.fromJson(assignment),
      feeProposerName: (assignment == null || proposalOnly) && m['shipper'] != null ? _strOrNull(_obj(m['shipper'])['name']) : null,
      location: m['location'] == null ? null : LocationView.fromJson(m['location']),
      result: m['result'] == null ? null : ResultView.fromJson(m['result']),
      incident: m['incident'] == null ? null : IncidentView.fromJson(m['incident']),
      route: OrderRoute.fromJson(m['route']),
      legacyReferenceOnly: m['legacy_reference_only'] == true,
      // Optional (additive contract): missing from an older server = null, never an error.
      commissionVnd: _intOrNull(m['commission_vnd']),
      can: <String>{for (final MapEntry<String, Object?> e in can.entries) if (_bool(e.value)) e.key},
      timeline: <TimelineEntry>[for (final Object? t in _list(m['timeline'] ?? <Object?>[])) TimelineEntry.fromJson(t)],
      story: storyOf(m['story']),
      addressChange: m['address_change_request'] != null ? AddressChangeView.fromJson(m['address_change_request']) : null,
    );
  }

  final String deliveryId;
  final String code;

  /// DIRECT (the shop called a Shipper for an outside order) or ORDER (from a confirmed M10 order).
  final String source;
  final String? orderId;
  final String? previousDeliveryId;
  final DeliveryState state;

  /// Only in the Shipper's own history, when the delivery ended without this Shipper finishing it: `released` (they gave it back), `released_by_admin`
  /// or `cancelled_by_shop`. The delivery's own state is then what happened to the delivery, not to this Shipper.
  final String? ownOutcome;
  final int version;
  final PickupView pickup;
  final RecipientView recipient;
  final GoodsView goods;
  final FeeView fee;
  final SearchView search;
  final String? note;
  final String? dropoffNote;
  final AssignmentView? assignment;
  final String? feeProposerName;
  final LocationView? location;
  final ResultView? result;
  final IncidentView? incident;

  /// Actions the server allows now (`cancel`, `recall`, `resolve_custody`, `release`, `confirm_destination`, `pickup`, `complete`, `fail`...).
  final Set<String> can;
  final List<TimelineEntry> timeline;

  /// The milestones for the screen (plain words); [timeline] is the raw log and is never drawn.
  final List<StoryEntry> story;
  final AddressChangeView? addressChange;

  /// The stored road (P6-3): its geometry is sent only while this Shipper holds the delivery. Null = no route (a DIRECT call or none sent).
  final OrderRoute? route;

  /// A delivery created before route snapshots: no road; its stored distance and fee stay as they were.
  final bool legacyReferenceOnly;

  /// The commission this Shipper's assignment locked when they accepted THIS delivery (VND). 0 = a free-commission delivery. Null from an older server.
  final int? commissionVnd;

  bool allows(String action) => can.contains(action);

  /// A copy with some parts replaced (used by the sample source and by tests). `clear*` drop an optional part.
  DeliveryView copyWith({
    DeliveryState? state,
    int? version,
    RecipientView? recipient,
    FeeView? fee,
    SearchView? search,
    AssignmentView? assignment,
    bool clearAssignment = false,
    LocationView? location,
    bool clearLocation = false,
    ResultView? result,
    IncidentView? incident,
    Set<String>? can,
    List<TimelineEntry>? timeline,
    List<StoryEntry>? story,
    AddressChangeView? addressChange,
    bool clearAddressChange = false,
  }) =>
      DeliveryView(
        deliveryId: deliveryId,
        code: code,
        source: source,
        orderId: orderId,
        previousDeliveryId: previousDeliveryId,
        state: state ?? this.state,
        ownOutcome: ownOutcome,
        version: version ?? this.version,
        pickup: pickup,
        recipient: recipient ?? this.recipient,
        goods: goods,
        fee: fee ?? this.fee,
        search: search ?? this.search,
        note: note,
        dropoffNote: dropoffNote,
        assignment: clearAssignment ? null : (assignment ?? this.assignment),
        feeProposerName: feeProposerName,
        location: clearLocation ? null : (location ?? this.location),
        result: result ?? this.result,
        incident: incident ?? this.incident,
        can: can ?? this.can,
        timeline: timeline ?? this.timeline,
        story: story ?? this.story,
        addressChange: clearAddressChange ? null : (addressChange ?? this.addressChange),
        route: route,
        legacyReferenceOnly: legacyReferenceOnly,
        commissionVnd: commissionVnd,
      );

  /// The fee was never settled and the server lets the Shipper enter the agreed amount (`can.confirm_fee`). A missing map point never blocks anything:
  /// a delivery is made to the described address.
  bool get needsFee => allows('confirm_fee') || allows('confirm_destination');
}

/// What a Shipper sees BEFORE accepting.
class OfferView {
  const OfferView({
    required this.deliveryId,
    required this.code,
    required this.shopName,
    this.shopAreaText,
    this.distanceToShopM,
    this.routeDistanceM,
    this.dropoffAreaText,
    required this.destinationKnown,
    required this.goodsValueVnd,
    required this.unpaidVnd,
    this.codVnd,
    this.recipientPaysVnd,
    this.feeVnd,
    required this.feeStatus,
    required this.feePayer,
    required this.expiresAt,
    required this.serverNow,
    required this.eligible,
    this.reasons = const <String>[],
    this.agreement,
    this.source,
    this.feeDecider,
    this.feeCounterAllowed,
    this.negotiation,
  });

  factory OfferView.fromJson(Object? raw) {
    final Map<String, Object?> m = _obj(raw);
    final Map<String, Object?> shop = _obj(m['shop']);
    return OfferView(
      deliveryId: _str(m['delivery_id']),
      code: _str(m['display_code'] ?? m['code']),
      shopName: _str(shop['name']),
      shopAreaText: _strOrNull(shop['area_text']),
      distanceToShopM: _intOrNull(m['distance_to_shop_m']),
      routeDistanceM: _intOrNull(m['route_distance_m']),
      dropoffAreaText: _strOrNull(m['dropoff_area_text']),
      destinationKnown: _bool(m['destination_known']),
      goodsValueVnd: _int(m['goods_value_vnd']),
      unpaidVnd: _int(m['unpaid_vnd']),
      codVnd: _intOrNull(m['cod_vnd']),
      recipientPaysVnd: _intOrNull(m['recipient_pays_vnd']),
      feeVnd: _intOrNull(m['fee_vnd']),
      feeStatus: _str(m['fee_status']),
      feePayer: _str(m['fee_payer']),
      expiresAt: _time(m['search_expires_at']),
      serverNow: _time(m['server_now']),
      eligible: _bool(m['eligible']),
      reasons: <String>[for (final Object? r in _list(m['reasons'] ?? <Object?>[])) _str(r)],
      agreement: m['agreement'] == null ? null : AgreementSummary.fromJson(m['agreement']),
      source: _strOrNull(m['source']),
      feeDecider: _strOrNull(m['fee_decider']),
      feeCounterAllowed: m['fee_counter_allowed'] is bool ? m['fee_counter_allowed'] as bool : null,
      negotiation: m['negotiation'] == null ? null : FeeNegotiation.fromJson(m['negotiation']),
    );
  }

  /// The server's word on whether this Shipper may propose another fee now (a table fee, an agreed fee still open, or one that is theirs). Null from an older
  /// server: then only an agreed proposal still PROPOSED can be countered, as before.
  final bool? feeCounterAllowed;

  /// This Shipper's own proposal, waiting for the payer (null when none).
  final FeeNegotiation? negotiation;

  bool get canCounter => feeCounterAllowed ?? agreement?.state == 'PROPOSED';

  /// ORDER (from the customer's order) or DIRECT (called by the shop). Null from an older server.
  final String? source;

  /// Who answers a fee counter-offer: CUSTOMER or SHOP. Null from an older server.
  final String? feeDecider;

  /// Who is asked about the fee the Shipper proposes, in words.
  String get deciderText => feeDecider == 'CUSTOMER' ? 'khách' : 'quán';

  final String deliveryId;
  final String code;
  final String shopName;
  final String? shopAreaText;
  final int? distanceToShopM;
  /// Shop → drop-off route length in metres. Null when the server has no route yet, or an older server that does not send it: the card then hides the line.
  final int? routeDistanceM;
  final String? dropoffAreaText;
  final bool destinationKnown;
  final int goodsValueVnd;
  final int unpaidVnd;
  final int? codVnd;
  final int? recipientPaysVnd;
  final int? feeVnd;
  final String feeStatus;
  final String feePayer;
  final DateTime expiresAt;
  final DateTime serverNow;
  final bool eligible;
  final List<String> reasons;
  final AgreementSummary? agreement;

  Duration get remaining {
    final Duration left = expiresAt.difference(serverNow);
    return left.isNegative ? Duration.zero : left;
  }
}

// ---- inputs ----------------------------------------------------------------------------------------------------------

/// Where the goods are after a delivery ended unsuccessfully. Closed list (the shop settles them).
const List<(String, String)> kGoodsConditions = <(String, String)>[
  ('WITH_SHIPPER', 'Hàng còn ở shipper'),
  ('RETURNED_TO_SHOP', 'Đã trả về quán'),
  ('HANDED_TO_RECIPIENT', 'Đã đưa người nhận / người khác'),
  ('LOST_OR_DAMAGED', 'Hàng mất hoặc hỏng'),
];

class NewDeliveryInput {
  const NewDeliveryInput({
    required this.recipientName,
    required this.recipientPhone,
    required this.addressText,
    this.lat,
    this.lng,
    required this.goodsDescription,
    required this.goodsValueVnd,
    required this.paidVnd,
    required this.feePayer,
    this.note,
    this.agreedReasonCode,
    this.agreedReasonNote,
    this.agreedAmountVnd,
    this.feeBand,
  });

  final String recipientName;
  final String recipientPhone;
  final String addressText;
  final double? lat;
  final double? lng;
  final String goodsDescription;
  final int goodsValueVnd;
  final int paidVnd;

  /// CUSTOMER or SHOP.
  final String feePayer;
  final String? note;

  /// Set only when the shop chose "Thỏa thuận" (M06 AGREED): the reason code, an optional note and the proposed amount.
  final String? agreedReasonCode;
  final String? agreedReasonNote;
  final int? agreedAmountVnd;

  /// 0..2: the band of the fee table the shop chose for an address with no map point (an ESTIMATE the app says so about). Not sent with a map point or an agreed fee.
  final int? feeBand;

  bool get agreed => agreedAmountVnd != null;

  Map<String, Object?> toJson() => <String, Object?>{
        'recipient_name': recipientName,
        'recipient_phone': recipientPhone,
        'dropoff_address_text': addressText,
        if (lat != null && lng != null) 'dropoff_lat': lat,
        if (lat != null && lng != null) 'dropoff_lng': lng,
        'goods_description': goodsDescription,
        'goods_value_vnd': goodsValueVnd,
        'paid_vnd': paidVnd,
        'fee_payer': feePayer,
        if (note != null && note!.isNotEmpty) 'note': note,
        if (feeBand != null && !agreed && lat == null) 'fee_band': feeBand,
        if (agreed) 'agreed_fee': <String, Object?>{'reason_code': agreedReasonCode, if (agreedReasonNote != null && agreedReasonNote!.isNotEmpty) 'reason_note': agreedReasonNote, 'amount_vnd': agreedAmountVnd},
      };
}
