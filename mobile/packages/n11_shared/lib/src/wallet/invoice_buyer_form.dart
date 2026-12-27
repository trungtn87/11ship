import 'package:flutter/material.dart';

import '../tokens.dart';
import '../widgets/components.dart';
import 'invoice_buyer.dart';

class InvoiceBuyerFormController extends ChangeNotifier {
  InvoiceBuyerFormController();

  final TextEditingController name = TextEditingController();
  final TextEditingController identity = TextEditingController();
  final TextEditingController address = TextEditingController();
  final TextEditingController email = TextEditingController();

  InvoicePrompt _prompt = InvoicePrompt.off;
  bool _want = false;
  bool _filled = false;
  InvoiceBuyerType _type = InvoiceBuyerType.personal;
  Map<InvoiceBuyerField, String> _errors = <InvoiceBuyerField, String>{};

  bool get available => _prompt.enabled;
  bool get want => _available && _want;
  bool get _available => _prompt.enabled;
  InvoiceBuyerType get type => _type;
  Map<InvoiceBuyerField, String> get errors => _errors;

  void configure(InvoicePrompt prompt) {
    _prompt = prompt;
    if (!prompt.enabled) _want = false;
    notifyListeners();
  }

  void setWant(bool value) {
    if (_want == value) return;
    _want = value;
    if (value && !_filled) {
      _filled = true;
      final InvoiceBuyer? last = _prompt.last;
      if (last != null) {
        _type = last.type;
        name.text = last.name;
        identity.text = last.identity;
        address.text = last.address;
        email.text = last.email ?? '';
      }
    }
    _errors = <InvoiceBuyerField, String>{};
    notifyListeners();
  }

  void setType(InvoiceBuyerType value) {
    if (_type == value) return;
    _type = value;
    identity.clear();
    _errors = Map<InvoiceBuyerField, String>.of(_errors)..remove(InvoiceBuyerField.identity);
    notifyListeners();
  }

  void touched(InvoiceBuyerField field) {
    if (!_errors.containsKey(field)) return;
    _errors = Map<InvoiceBuyerField, String>.of(_errors)..remove(field);
    notifyListeners();
  }

  InvoiceBuyerCheck check() {
    final InvoiceBuyerCheck result = checkInvoiceBuyer(type: _type, name: name.text, identity: identity.text, address: address.text, email: email.text);
    _errors = result.errors;
    notifyListeners();
    return result;
  }

  void rejected(InvoiceBuyerField field) {
    _errors = <InvoiceBuyerField, String>{..._errors, field: 'Máy chủ báo ô này chưa hợp lệ. Hãy sửa lại.'};
    notifyListeners();
  }

  @override
  void dispose() {
    name.dispose();
    identity.dispose();
    address.dispose();
    email.dispose();
    super.dispose();
  }
}

class InvoiceBuyerSection extends StatelessWidget {
  const InvoiceBuyerSection({super.key, required this.form, this.enabled = true});

  final InvoiceBuyerFormController form;
  final bool enabled;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: form,
      builder: (BuildContext context, Widget? child) {
        if (!form.available) return const SizedBox.shrink();
        return Column(
          key: const Key('invoice-section'),
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: <Widget>[
            const SizedBox(height: N11Space.gap3),
            const Text('Bạn có muốn lấy hóa đơn không?', style: N11Text.section),
            const SizedBox(height: N11Space.gap2),
            N11ChoiceCard(
              key: const Key('invoice-none'),
              title: 'Không lấy',
              text: 'Hóa đơn vẫn được xuất cho người tiêu dùng, không ghi tên bạn.',
              selected: !form.want,
              onTap: enabled ? () => form.setWant(false) : null,
            ),
            const SizedBox(height: N11Space.gap2),
            N11ChoiceCard(
              key: const Key('invoice-want'),
              title: 'Lấy hóa đơn',
              text: 'Điền thông tin người mua để in lên hóa đơn.',
              selected: form.want,
              onTap: enabled ? () => form.setWant(true) : null,
            ),
            if (form.want) ..._fields(),
          ],
        );
      },
    );
  }

  List<Widget> _fields() {
    final bool personal = form.type == InvoiceBuyerType.personal;
    final Map<InvoiceBuyerField, String> errors = form.errors;
    FieldTone tone(InvoiceBuyerField field) => errors.containsKey(field) ? FieldTone.error : FieldTone.normal;
    return <Widget>[
      const SizedBox(height: N11Space.gap3),
      const N11FieldLabel('Người mua là'),
      const SizedBox(height: N11Space.labelGap),
      N11ChoiceCard(
        key: const Key('invoice-type-personal'),
        title: 'Cá nhân',
        selected: personal,
        onTap: enabled ? () => form.setType(InvoiceBuyerType.personal) : null,
      ),
      const SizedBox(height: N11Space.gap2),
      N11ChoiceCard(
        key: const Key('invoice-type-company'),
        title: 'Doanh nghiệp',
        selected: !personal,
        onTap: enabled ? () => form.setType(InvoiceBuyerType.company) : null,
      ),
      const SizedBox(height: N11Space.gap3),
      N11Field(
        fieldKey: const Key('invoice-name'),
        label: personal ? 'Họ và tên' : 'Tên đơn vị',
        controller: form.name,
        maxLength: kInvoiceNameMax,
        enabled: enabled,
        textInputAction: TextInputAction.next,
        tone: tone(InvoiceBuyerField.name),
        hint: errors[InvoiceBuyerField.name],
        onChanged: () => form.touched(InvoiceBuyerField.name),
      ),
      const SizedBox(height: N11Space.gap3),
      N11Field(
        key: ValueKey<InvoiceBuyerType>(form.type),
        fieldKey: const Key('invoice-identity'),
        label: personal ? 'Số định danh cá nhân (12 số)' : 'Mã số thuế',
        controller: form.identity,
        maxLength: 14,
        keyboard: personal ? TextInputType.number : TextInputType.phone,
        enabled: enabled,
        textInputAction: TextInputAction.next,
        tone: tone(InvoiceBuyerField.identity),
        hint: errors[InvoiceBuyerField.identity] ?? (personal ? null : '10 số, 12 số hoặc dạng 10 số-3 số.'),
        onChanged: () => form.touched(InvoiceBuyerField.identity),
      ),
      const SizedBox(height: N11Space.gap3),
      N11Field(
        fieldKey: const Key('invoice-address'),
        label: 'Địa chỉ',
        controller: form.address,
        maxLength: kInvoiceAddressMax,
        enabled: enabled,
        textInputAction: TextInputAction.next,
        tone: tone(InvoiceBuyerField.address),
        hint: errors[InvoiceBuyerField.address],
        onChanged: () => form.touched(InvoiceBuyerField.address),
      ),
      const SizedBox(height: N11Space.gap3),
      N11Field(
        fieldKey: const Key('invoice-email'),
        label: 'Email nhận hóa đơn',
        optionalLabel: true,
        controller: form.email,
        maxLength: kInvoiceEmailMax,
        keyboard: TextInputType.emailAddress,
        enabled: enabled,
        textInputAction: TextInputAction.done,
        tone: tone(InvoiceBuyerField.email),
        hint: errors[InvoiceBuyerField.email],
        onChanged: () => form.touched(InvoiceBuyerField.email),
      ),
      const SizedBox(height: N11Space.gap2),
      const ReasonNote('Kiểm tra kỹ: thông tin in lên hóa đơn không tự sửa được sau khi xuất.', key: Key('invoice-note'), icon: Icons.info_outline),
    ];
  }
}
