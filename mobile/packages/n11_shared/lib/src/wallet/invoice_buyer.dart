import 'dart:convert';

import 'package:crypto/crypto.dart';

enum InvoiceBuyerType { personal, company }

enum InvoiceBuyerField { name, identity, address, email }

const int kInvoiceNameMax = 100;
const int kInvoiceAddressMax = 200;
const int kInvoiceEmailMax = 100;

final RegExp _nationalId = RegExp(r'^[0-9]{12}$');
final RegExp _taxCode = RegExp(r'^([0-9]{10}|[0-9]{12}|[0-9]{10}-[0-9]{3})$');
final RegExp _emailLocal = RegExp(r'^[^\s@.]+(\.[^\s@.]+)*$');
final RegExp _emailLabel = RegExp(r'^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?$');
final RegExp _control = RegExp('[\u0000-\u001f\u007f-\u009f\u2028\u2029]');

class InvoiceBuyer {
  const InvoiceBuyer({required this.type, required this.name, required this.identity, required this.address, this.email});

  final InvoiceBuyerType type;
  final String name;
  final String identity;
  final String address;
  final String? email;

  Map<String, Object?> toJson() => <String, Object?>{
        'type': type == InvoiceBuyerType.personal ? 'personal' : 'company',
        'name': name,
        type == InvoiceBuyerType.personal ? 'national_id' : 'tax_code': identity,
        'address': address,
        if (email != null) 'email': email,
      };

  String get fingerprint => sha256.convert(utf8.encode(jsonEncode(toJson()))).toString().substring(0, 24);

  static InvoiceBuyer? tryParse(Object? raw) {
    if (raw is! Map<String, Object?>) return null;
    final Object? type = raw['type'];
    if (type != 'personal' && type != 'company') return null;
    final bool personal = type == 'personal';
    final Object? name = raw['name'];
    final Object? identity = raw[personal ? 'national_id' : 'tax_code'];
    final Object? address = raw['address'];
    final Object? email = raw['email'];
    if (name is! String || identity is! String || address is! String || (email != null && email is! String)) return null;
    final InvoiceBuyerCheck check = checkInvoiceBuyer(
      type: personal ? InvoiceBuyerType.personal : InvoiceBuyerType.company,
      name: name,
      identity: identity,
      address: address,
      email: email as String? ?? '',
    );
    return check.buyer;
  }
}

class InvoiceBuyerCheck {
  const InvoiceBuyerCheck(this.buyer, this.errors);

  final InvoiceBuyer? buyer;
  final Map<InvoiceBuyerField, String> errors;
}

String _tidy(String value) => value.trim().replaceAll(RegExp(r'[ \t]+'), ' ');

bool _emailOk(String value) {
  final List<String> parts = value.split('@');
  if (parts.length != 2 || !_emailLocal.hasMatch(parts[0])) return false;
  final List<String> labels = parts[1].split('.');
  return labels.length >= 2 && labels.every(_emailLabel.hasMatch) && labels.last.length >= 2;
}

InvoiceBuyerCheck checkInvoiceBuyer({
  required InvoiceBuyerType type,
  required String name,
  required String identity,
  required String address,
  required String email,
}) {
  final Map<InvoiceBuyerField, String> errors = <InvoiceBuyerField, String>{};
  final String cleanName = _tidy(name);
  final String cleanAddress = _tidy(address);
  final String cleanIdentity = identity.trim();
  final String cleanEmail = email.trim();
  final bool personal = type == InvoiceBuyerType.personal;
  if (cleanName.isEmpty) {
    errors[InvoiceBuyerField.name] = personal ? 'Nhập họ tên người mua.' : 'Nhập tên đơn vị.';
  } else if (_control.hasMatch(cleanName)) {
    errors[InvoiceBuyerField.name] = 'Tên có ký tự không hợp lệ.';
  } else if (cleanName.runes.length > kInvoiceNameMax) {
    errors[InvoiceBuyerField.name] = 'Tên tối đa $kInvoiceNameMax ký tự.';
  }
  if (cleanIdentity.isEmpty) {
    errors[InvoiceBuyerField.identity] = personal ? 'Nhập số định danh cá nhân (12 số).' : 'Nhập mã số thuế.';
  } else if (!(personal ? _nationalId : _taxCode).hasMatch(cleanIdentity)) {
    errors[InvoiceBuyerField.identity] = personal ? 'Số định danh cá nhân gồm đúng 12 số.' : 'Mã số thuế gồm 10 số, 12 số hoặc dạng 10 số-3 số.';
  }
  if (cleanAddress.isEmpty) {
    errors[InvoiceBuyerField.address] = 'Nhập địa chỉ.';
  } else if (_control.hasMatch(cleanAddress)) {
    errors[InvoiceBuyerField.address] = 'Địa chỉ có ký tự không hợp lệ.';
  } else if (cleanAddress.runes.length > kInvoiceAddressMax) {
    errors[InvoiceBuyerField.address] = 'Địa chỉ tối đa $kInvoiceAddressMax ký tự.';
  }
  if (cleanEmail.isNotEmpty) {
    if (_control.hasMatch(cleanEmail) || cleanEmail.runes.length > kInvoiceEmailMax || !_emailOk(cleanEmail)) {
      errors[InvoiceBuyerField.email] = 'Email chưa đúng. Có thể để trống.';
    }
  }
  if (errors.isNotEmpty) return InvoiceBuyerCheck(null, errors);
  return InvoiceBuyerCheck(InvoiceBuyer(type: type, name: cleanName, identity: cleanIdentity, address: cleanAddress, email: cleanEmail.isEmpty ? null : cleanEmail), errors);
}

InvoiceBuyerField? invoiceFieldFromServer(String? field) => switch (field) {
      'invoice_buyer.name' => InvoiceBuyerField.name,
      'invoice_buyer.national_id' || 'invoice_buyer.tax_code' => InvoiceBuyerField.identity,
      'invoice_buyer.address' => InvoiceBuyerField.address,
      'invoice_buyer.email' => InvoiceBuyerField.email,
      _ => null,
    };

class InvoicePrompt {
  const InvoicePrompt({this.enabled = false, this.last});

  final bool enabled;
  final InvoiceBuyer? last;

  static const InvoicePrompt off = InvoicePrompt();

  factory InvoicePrompt.fromWallet(Map<String, Object?> data) {
    if (data['invoice_prompt_enabled'] != true) return off;
    return InvoicePrompt(enabled: true, last: InvoiceBuyer.tryParse(data['last_invoice_buyer']));
  }
}
