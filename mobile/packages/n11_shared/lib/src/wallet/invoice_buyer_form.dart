import 'package:flutter/material.dart';

import '../account/account_views.dart';
import '../account/session_guard.dart';
import '../tokens.dart';
import '../widgets/components.dart';
import 'invoice_buyer.dart';
import 'wallet_models.dart';
import 'wallet_source.dart';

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
  InvoiceBuyerField? _scrollTo;
  final Map<InvoiceBuyerField, GlobalKey> _anchors = <InvoiceBuyerField, GlobalKey>{for (final InvoiceBuyerField f in InvoiceBuyerField.values) f: GlobalKey()};

  GlobalKey anchor(InvoiceBuyerField field) => _anchors[field]!;

  InvoiceBuyerField? takeScrollTarget() {
    final InvoiceBuyerField? target = _scrollTo;
    _scrollTo = null;
    return target;
  }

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
    _scrollTo = InvoiceBuyerField.values.cast<InvoiceBuyerField?>().firstWhere((InvoiceBuyerField? f) => result.errors.containsKey(f), orElse: () => null);
    notifyListeners();
    return result;
  }

  void rejected(InvoiceBuyerField field) {
    _errors = <InvoiceBuyerField, String>{..._errors, field: 'Máy chủ báo ô này chưa hợp lệ. Hãy sửa lại.'};
    _scrollTo = field;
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

class TopupSubmitResult {
  const TopupSubmitResult.done()
      : error = null,
        field = null,
        cancelled = false;
  const TopupSubmitResult.failed(this.error, {this.field}) : cancelled = false;
  const TopupSubmitResult.cancelled()
      : error = null,
        field = null,
        cancelled = true;

  final String? error;
  final InvoiceBuyerField? field;
  final bool cancelled;

  bool get isDone => error == null && !cancelled;
}

class InvoiceChoiceSection extends StatelessWidget {
  const InvoiceChoiceSection({super.key, required this.form, this.enabled = true});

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
              text: 'Bạn sẽ nhập thông tin người mua ở bước sau.',
              selected: form.want,
              onTap: enabled ? () => form.setWant(true) : null,
            ),
          ],
        );
      },
    );
  }
}

class InvoiceInfoScreen extends StatefulWidget {
  const InvoiceInfoScreen({super.key, required this.source, required this.form, required this.onNext});

  final WalletSource source;
  final InvoiceBuyerFormController form;
  final void Function(InvoiceBuyer buyer) onNext;

  @override
  State<InvoiceInfoScreen> createState() => _InvoiceInfoScreenState();
}

class _InvoiceInfoScreenState extends State<InvoiceInfoScreen> {
  void _next() {
    final InvoiceBuyerCheck result = widget.form.check();
    final InvoiceBuyer? buyer = result.buyer;
    if (buyer != null) widget.onNext(buyer);
  }

  void _scrollIfAsked() {
    final InvoiceBuyerField? target = widget.form.takeScrollTarget();
    if (target == null) return;
    WidgetsBinding.instance.addPostFrameCallback((Duration _) {
      final BuildContext? anchor = widget.form.anchor(target).currentContext;
      if (anchor != null && anchor.mounted) Scrollable.ensureVisible(anchor, duration: const Duration(milliseconds: 200), alignment: 0.1);
    });
  }

  @override
  Widget build(BuildContext context) {
    final InvoiceBuyerFormController form = widget.form;
    return guardForWalletSource(
      widget.source,
      N11FormScaffold(
        title: 'Thông tin hóa đơn',
        session: null,
        children: <Widget>[
          ListenableBuilder(
            listenable: form,
            builder: (BuildContext context, Widget? child) {
              _scrollIfAsked();
              return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: _fields(form));
            },
          ),
          N11Button(key: const Key('invoice-next'), label: 'Tiếp tục', onPressed: _next),
        ],
      ),
    );
  }

  List<Widget> _fields(InvoiceBuyerFormController form) {
    final bool personal = form.type == InvoiceBuyerType.personal;
    final Map<InvoiceBuyerField, String> errors = form.errors;
    FieldTone tone(InvoiceBuyerField field) => errors.containsKey(field) ? FieldTone.error : FieldTone.normal;
    Widget anchored(InvoiceBuyerField field, Widget child) => KeyedSubtree(key: form.anchor(field), child: child);
    return <Widget>[
      const N11FieldLabel('Người mua là'),
      const SizedBox(height: N11Space.labelGap),
      N11ChoiceCard(key: const Key('invoice-type-personal'), title: 'Cá nhân', selected: personal, onTap: () => form.setType(InvoiceBuyerType.personal)),
      const SizedBox(height: N11Space.gap2),
      N11ChoiceCard(key: const Key('invoice-type-company'), title: 'Doanh nghiệp', selected: !personal, onTap: () => form.setType(InvoiceBuyerType.company)),
      const SizedBox(height: N11Space.gap3),
      anchored(
        InvoiceBuyerField.name,
        N11Field(
          fieldKey: const Key('invoice-name'),
          label: personal ? 'Họ và tên' : 'Tên đơn vị',
          controller: form.name,
          maxLength: kInvoiceNameMax,
          textInputAction: TextInputAction.next,
          tone: tone(InvoiceBuyerField.name),
          hint: errors[InvoiceBuyerField.name],
          onChanged: () => form.touched(InvoiceBuyerField.name),
        ),
      ),
      const SizedBox(height: N11Space.gap3),
      anchored(
        InvoiceBuyerField.identity,
        N11Field(
          key: ValueKey<InvoiceBuyerType>(form.type),
          fieldKey: const Key('invoice-identity'),
          label: personal ? 'Số định danh cá nhân (12 số)' : 'Mã số thuế',
          controller: form.identity,
          maxLength: 14,
          keyboard: personal ? TextInputType.number : TextInputType.phone,
          textInputAction: TextInputAction.next,
          tone: tone(InvoiceBuyerField.identity),
          hint: errors[InvoiceBuyerField.identity] ?? (personal ? null : '10 số, 12 số hoặc dạng 10 số-3 số.'),
          onChanged: () => form.touched(InvoiceBuyerField.identity),
        ),
      ),
      const SizedBox(height: N11Space.gap3),
      anchored(
        InvoiceBuyerField.address,
        N11Field(
          fieldKey: const Key('invoice-address'),
          label: 'Địa chỉ',
          controller: form.address,
          maxLength: kInvoiceAddressMax,
          textInputAction: TextInputAction.next,
          tone: tone(InvoiceBuyerField.address),
          hint: errors[InvoiceBuyerField.address],
          onChanged: () => form.touched(InvoiceBuyerField.address),
        ),
      ),
      const SizedBox(height: N11Space.gap3),
      anchored(
        InvoiceBuyerField.email,
        N11Field(
          fieldKey: const Key('invoice-email'),
          label: 'Email nhận hóa đơn',
          optionalLabel: true,
          controller: form.email,
          maxLength: kInvoiceEmailMax,
          keyboard: TextInputType.emailAddress,
          textInputAction: TextInputAction.done,
          tone: tone(InvoiceBuyerField.email),
          hint: errors[InvoiceBuyerField.email],
          onChanged: () => form.touched(InvoiceBuyerField.email),
        ),
      ),
      const SizedBox(height: N11Space.gap4),
    ];
  }
}

class InvoiceConfirmScreen extends StatefulWidget {
  const InvoiceConfirmScreen({super.key, required this.source, required this.amount, required this.buyer, required this.submit});

  final WalletSource source;
  final int amount;
  final InvoiceBuyer buyer;
  final Future<TopupSubmitResult> Function() submit;

  @override
  State<InvoiceConfirmScreen> createState() => _InvoiceConfirmScreenState();
}

class _InvoiceConfirmScreenState extends State<InvoiceConfirmScreen> {
  bool _busy = false;
  String? _error;

  Future<void> _confirm() async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    final TopupSubmitResult result = await widget.submit();
    if (!mounted || result.isDone) return;
    if (result.field != null) {
      Navigator.of(context).pop();
      return;
    }
    setState(() {
      _busy = false;
      _error = result.error;
    });
  }

  @override
  Widget build(BuildContext context) {
    final InvoiceBuyer buyer = widget.buyer;
    final bool personal = buyer.type == InvoiceBuyerType.personal;
    return PopScope(
      canPop: !_busy,
      child: guardForWalletSource(
        widget.source,
        N11FormScaffold(
          title: 'Kiểm tra và xác nhận',
          session: null,
          children: <Widget>[
            N11Card(
              child: Column(
                key: const Key('invoice-review'),
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: <Widget>[
                  _ReviewRow('Số tiền nạp', formatWalletVnd(widget.amount), valueKey: const Key('review-amount')),
                  _ReviewRow('Người mua', personal ? 'Cá nhân' : 'Doanh nghiệp', valueKey: const Key('review-type')),
                  _ReviewRow(personal ? 'Họ và tên' : 'Tên đơn vị', buyer.name, valueKey: const Key('review-name')),
                  _ReviewRow(personal ? 'Số định danh cá nhân' : 'Mã số thuế', buyer.identity, valueKey: const Key('review-identity')),
                  _ReviewRow('Địa chỉ', buyer.address, valueKey: const Key('review-address')),
                  _ReviewRow('Email', buyer.email ?? 'Không có', valueKey: const Key('review-email')),
                ],
              ),
            ),
            const ReasonNote('Kiểm tra kỹ: thông tin in lên hóa đơn không tự sửa được sau khi xuất.', key: Key('invoice-note'), icon: Icons.info_outline),
            if (_error != null) N11Banner(key: const Key('topup-create-error'), kind: BannerKind.error, title: 'Chưa tạo được', text: _error),
            N11Button(key: const Key('invoice-confirm'), label: 'Xác nhận và tạo yêu cầu nạp', loading: _busy, onPressed: _busy ? null : _confirm),
            N11Button(key: const Key('invoice-edit'), label: 'Sửa thông tin', kind: ButtonKind.secondary, onPressed: _busy ? null : () => Navigator.of(context).pop()),
          ],
        ),
      ),
    );
  }
}

class _ReviewRow extends StatelessWidget {
  const _ReviewRow(this.label, this.value, {required this.valueKey});

  final String label;
  final String value;
  final Key valueKey;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          Text(label, style: N11Text.caption),
          Text(value, key: valueKey, style: N11Text.bodyStrong),
        ],
      ),
    );
  }
}
