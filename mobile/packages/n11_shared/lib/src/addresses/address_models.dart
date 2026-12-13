import '../account/models.dart';

enum AddressLabel {
  home('HOME', 'Nhà'),
  office('OFFICE', 'Cơ quan'),
  other('OTHER', 'Khác');

  const AddressLabel(this.code, this.text);

  final String code;
  final String text;

  static AddressLabel? parse(Object? code) {
    for (final AddressLabel l in AddressLabel.values) {
      if (l.code == code) {
        return l;
      }
    }
    return null;
  }
}

class DeliveryAddress {
  const DeliveryAddress({
    required this.id,
    required this.label,
    this.displayName,
    required this.recipientName,
    required this.contactPhone,
    required this.addressText,
    required this.deliveryNote,
    this.isPickupDefault = false,
    bool? isDeliveryDefault,
    bool? isDefault,
    required this.version,
    this.latitude,
    this.longitude,
  }) : isDeliveryDefault = isDeliveryDefault ?? isDefault ?? false;

  final String id;
  final AddressLabel label;
  final String? displayName;
  final String? recipientName;

  final String contactPhone;
  final String addressText;
  final String? deliveryNote;
  final bool isPickupDefault;
  final bool isDeliveryDefault;
  bool get isDefault => isDeliveryDefault;
  final int version;
  final double? latitude;
  final double? longitude;

  String get phoneText => formatVnPhone(contactPhone);
}

const int kAddressNoteMaxLength = 200;

String formatVnPhone(String e164) => e164.startsWith('+84') ? '0${e164.substring(3)}' : e164;

class AddressInput {
  const AddressInput({required this.label, this.displayName = '', required this.recipientName, required this.phone, required this.addressText, required this.note, this.pickupDefault = false, bool? deliveryDefault, bool? makeDefault, this.latitude, this.longitude}) : deliveryDefault = deliveryDefault ?? makeDefault ?? false;

  final AddressLabel label;
  final String displayName;
  final String recipientName;
  final String phone;
  final String addressText;
  final String note;
  final bool pickupDefault;
  final bool deliveryDefault;
  final double? latitude;
  final double? longitude;
}

abstract class AddressApi {
  Future<List<DeliveryAddress>> list();

  Future<DeliveryAddress> create(AddressInput input, {required String key});

  Future<DeliveryAddress> update(String id, AddressInput input, {required int expectedVersion, required String key});

  Future<String?> delete(String id, {required String key});

  Future<void> setDefault(String id, {required String key});

  Future<void> setDefaultKind(String id, AddressDefaultKind kind, bool enabled, {required String key}) {
    if (kind == AddressDefaultKind.delivery && enabled) return setDefault(id, key: key);
    throw UnsupportedError('This address API does not support independent defaults');
  }
}

enum AddressDefaultKind { pickup, delivery }

typedef AddressFailure = AuthFailure;
