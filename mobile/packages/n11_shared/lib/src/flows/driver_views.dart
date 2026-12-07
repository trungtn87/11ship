import 'dart:async';

import '../guidance/order_incident_guidance.dart';
import '../wallet/wallet_source.dart';
import '../wallet/wallet_views.dart';
import 'package:flutter/material.dart';

import '../account/account_views.dart';
import '../account/models.dart';
import '../account/otp_input.dart';
import '../account/session_controller.dart';
import '../account/session_guard.dart';
import '../features.dart';
import '../tokens.dart';
import '../widgets/components.dart';
import '../widgets/form_feedback.dart';
import '../widgets/info_hint.dart';
import 'driver_controller.dart';

// M03 on Android. S12: the Shipper profile (create it once, edit it, send it for review, see why it was refused) and its bank account;
// S13: the status of the profile; S14: receiving orders and stopping activity. The server decides which state applies and every
// condition: nothing here grants a delivery right, and nothing here shows the internal classification or any system parameter.

String _failureText(AuthFailure failure) => driverRefusalMessage(failure) ?? failureMessage(failure);

Widget _failureBanner(DriverController c, {String keyName = 'driver-error'}) {
  final AuthFailure? failure = c.failure;
  if (failure == null) {
    return const SizedBox.shrink();
  }
  return N11Banner(
    key: Key(keyName),
    kind: BannerKind.error,
    title: 'Chưa hoàn tất',
    text: _failureText(failure),
    trailing: c.hasPendingWrite && canRetryFailure(failure) ? N11Button(key: const Key('driver-retry'), label: 'Thử lại', compact: true, onPressed: c.busy ? null : c.retryPending) : null,
  );
}

ChipKind _standingKind(DriverProfile profile) {
  if (profile.status == 'ACTIVE') {
    return ChipKind.ok;
  }
  if (profile.submitted || profile.status == 'CLOSING') {
    return ChipKind.warn;
  }
  if (profile.draft || profile.status == 'CLOSED') {
    return ChipKind.neutral;
  }
  return ChipKind.bad;
}

class DriverProfileScreen extends StatefulWidget {
  const DriverProfileScreen({super.key, required this.controller, this.walletSource});

  final DriverController controller;
  final WalletSource? walletSource;

  @override
  State<DriverProfileScreen> createState() => _DriverProfileScreenState();
}

class _DriverProfileScreenState extends State<DriverProfileScreen> {
  late final TextEditingController _name;
  late final TextEditingController _plate;
  String? _editingFor;
  String? _saved;

  @override
  void initState() {
    super.initState();
    _name = TextEditingController(text: widget.controller.fullName);
    _plate = TextEditingController(text: widget.controller.plateNumber);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      widget.controller.clearFailure();
      widget.controller.load();
    });
    widget.controller.session.addListener(_leaveWhenSignedOut);
  }

  @override
  void dispose() {
    widget.controller.session.removeListener(_leaveWhenSignedOut);
    widget.controller.fullName = _name.text;
    widget.controller.plateNumber = _plate.text;
    _name.dispose();
    _plate.dispose();
    super.dispose();
  }

  void _leaveWhenSignedOut() {
    if (widget.controller.session.status != SessionStatus.signedIn && mounted) {
      Navigator.of(context).popUntil((Route<dynamic> route) => route.isFirst);
    }
  }

  /// The edit form starts from what the server holds, once per version (typing is never overwritten by a re-draw).
  void _seed(DriverProfile profile) {
    final String marker = '${profile.driverId}:${profile.version}';
    if (_editingFor != marker) {
      _editingFor = marker;
      _name.text = profile.fullName;
      _plate.text = profile.plateNumber ?? '';
    }
  }

  Future<void> _save(DriverController c) async {
    final bool ok = await c.saveProfile(fullName: _name.text, plateNumber: _plate.text);
    if (ok && mounted) {
      setState(() => _saved = 'Đã lưu thông tin hồ sơ.');
    }
  }


  @override
  Widget build(BuildContext context) {
    final DriverController c = widget.controller;
    return ListenableBuilder(
      listenable: c,
      builder: (BuildContext context, Widget? child) {
        final DriverProfile? profile = c.profile;
        final bool loading = c.loadState == DriverLoad.loading || c.loadState == DriverLoad.idle;
        return N11FormScaffold(
          title: 'Hồ sơ shipper',
          session: null,
          children: <Widget>[
            _failureBanner(c),
            if (loading && profile == null) const N11Banner(key: Key('driver-loading'), kind: BannerKind.info, title: 'Đang đọc hồ sơ shipper từ máy chủ…'),
            if (c.loadState == DriverLoad.failed) N11Button(key: const Key('driver-reload'), label: 'Tải lại', kind: ButtonKind.secondary, onPressed: c.load),
            if (c.loadState == DriverLoad.ready && profile == null) ..._form(c),
            if (profile != null) ..._status(context, c, profile),
          ],
        );
      },
    );
  }

  List<Widget> _form(DriverController c) {
    final bool busy = c.busy;
    return <Widget>[
      const N11Heading('Thông tin shipper', sub: 'Dùng tài khoản 11Ship hiện tại, không cần đăng ký lại. Điền họ tên để tạo hồ sơ. Tài khoản ngân hàng chỉ cần khai báo khi bạn dừng hoạt động để nhận lại số dư.'),
      N11Field(requiredInput: true, fieldKey: const Key('driver-name'), label: 'Họ và tên', controller: _name, maxLength: 120, enabled: !busy, onChanged: () { c.fullName = _name.text; setState(() {}); }),
      N11Field(fieldKey: const Key('driver-plate'), label: 'Biển số xe', optionalLabel: true, placeholder: '59X1-123.45', controller: _plate, maxLength: 32, enabled: !busy, onChanged: () { c.plateNumber = _plate.text; setState(() {}); }),
      N11Button(
        key: const Key('driver-submit'), validate: true,
        label: busy ? 'Đang tạo…' : 'Tạo hồ sơ',
        loading: busy,
        onPressed: busy ? null : c.submit,
      ),
    ];
  }

  List<Widget> _status(BuildContext context, DriverController c, DriverProfile profile) {
    _seed(profile);
    final bool busy = c.busy;
    return <Widget>[
      N11AvatarCard(
        name: profile.fullName,
        phone: profile.phone ?? profile.shipperCode,
        nameKey: const Key('driver-status-name'),
        chips: <Widget>[
          const N11Chip('Shipper', kind: ChipKind.dark),
          N11Chip(driverStandingLabel(profile), key: const Key('driver-status-chip'), kind: _standingKind(profile)),
          N11Chip(driverReceivingLabel(profile), kind: profile.acceptingDeliveries && (profile.presence?.canReceiveOrders ?? true) ? ChipKind.ok : ChipKind.soon),
        ],
      ),
      if (_saved != null) N11Banner(key: const Key('driver-saved'), kind: BannerKind.success, title: _saved!),
      if (profile.status == 'SUSPENDED') N11Banner(key: const Key('driver-suspended'), kind: BannerKind.error, title: 'Tài khoản đang bị tạm khóa', text: '${profile.suspensionReason == null ? '' : 'Lý do: ${profile.suspensionReason}. '}Đơn đã nhận và số dư ví của bạn không bị ảnh hưởng. Bạn vẫn gửi được yêu cầu dừng hoạt động để nhận lại số dư mà không cần mở khóa.'),
      if (profile.status == 'CLOSING')
        N11Banner(
          key: const Key('driver-closing'),
          kind: BannerKind.warn,
          title: profile.closure?.fromSuspended == true ? 'Đang đóng để hoàn tiền' : 'Đang xin ngừng hoạt động',
          text: profile.closure?.fromSuspended == true ? 'Tài khoản vẫn bị khóa nhận đơn. Đơn đang giao vẫn cần hoàn tất; số dư sẽ được hoàn sau khi Admin xác minh ngân hàng.' : 'Bạn đã ngừng nhận đơn mới. Đơn đang giao vẫn cần hoàn tất.',
        ),
      if (profile.canEditProfile) ...<Widget>[
        N11Field(requiredInput: true, fieldKey: const Key('driver-edit-name'), label: 'Họ và tên', controller: _name, maxLength: 120, enabled: !busy, hint: profile.status == 'ACTIVE' ? 'Chỉ sửa khi nhập sai. Đổi tên sẽ phải xác minh lại ngân hàng; yêu cầu rút đã lập vẫn giữ người nhận cũ.' : null, onChanged: () => setState(() => _saved = null)),
        N11Field(fieldKey: const Key('driver-edit-plate'), label: 'Biển số xe', optionalLabel: true, placeholder: '59X1-123.45', controller: _plate, maxLength: 32, enabled: !busy, onChanged: () => setState(() => _saved = null)),
        N11Button(
          key: const Key('driver-save-profile'), validate: true,
          label: 'Lưu thông tin',
          kind: ButtonKind.secondary,
          loading: busy,
          onPressed: busy || (_name.text.trim() == profile.fullName && _plate.text.trim() == (profile.plateNumber ?? '')) ? null : () => _save(c),
        ),
      ] else
        N11InfoCard(
          title: 'Thông tin cơ bản',
          rows: <(String, String)>[
            ('Họ tên', profile.fullName),
            if (profile.phone != null) ('Số điện thoại', profile.phone!),
            ('Mã shipper', profile.shipperCode),
            if (profile.plateNumber != null) ('Biển số', profile.plateNumber!),
          ],
        ),
      N11List(
        children: <Widget>[
          if (profile.status == 'CLOSING') N11ListItem(
            key: const Key('driver-bank-entry'),
            icon: Icons.account_balance_outlined,
            title: 'Tài khoản ngân hàng',
            sub: profile.bank == null ? 'Chưa khai báo' : '${profile.bank!.bankName} · ${bankStateLabel(profile.bank!.verificationState)}',
            onTap: () => Navigator.of(context).push(n11Route(DriverBankScreen(controller: c))),
          ),
          if (profile.status == 'ACTIVE' || profile.status == 'SUSPENDED' || profile.status == 'CLOSING')
            N11ListItem(
              key: const Key('driver-activity-entry'),
              icon: Icons.two_wheeler_outlined,
              title: 'Nhận đơn và ngừng hoạt động',
              sub: profile.acceptingDeliveries ? driverReceivingLabel(profile) : 'Đang tắt nhận đơn',
              onTap: () => Navigator.of(context).push(n11Route(guardForWalletSource(widget.walletSource, DriverActivityScreen(controller: c, walletSource: widget.walletSource)))),
            ),
        ],
      ),
      N11Button(key: const Key('driver-refresh'), label: 'Tải lại', kind: ButtonKind.secondary, onPressed: busy ? null : c.load),
    ];
  }
}

/// The bank account of the Shipper: bank, number and holder. The holder must be the Shipper's name; a change needs a new check.
class DriverBankScreen extends StatefulWidget {
  const DriverBankScreen({super.key, required this.controller});

  final DriverController controller;

  @override
  State<DriverBankScreen> createState() => _DriverBankScreenState();
}

class _DriverBankScreenState extends State<DriverBankScreen> {
  late final TextEditingController _number;
  late final TextEditingController _holder;
  String? _bankCode;
  bool _seeded = false;
  String? _saved;
  // The code of the bank details on screen: requested for exactly these details, typed once, then spent by the save.
  final TextEditingController _otp = TextEditingController();
  BankOtpChallenge? _challenge;
  bool _codeReady = false;
  bool _gaveUp = false;
  Timer? _poll;

  @override
  void initState() {
    super.initState();
    _number = TextEditingController();
    _holder = TextEditingController();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      widget.controller.clearFailure();
      widget.controller.loadBanks();
    });
  }

  @override
  void dispose() {
    _number.dispose();
    _holder.dispose();
    _otp.dispose();
    _poll?.cancel();
    super.dispose();
  }

  void _seed(DriverProfile profile) {
    if (_seeded) {
      return;
    }
    _seeded = true;
    final DriverBank? bank = profile.bank;
    _bankCode = bank?.bankCode;
    _number.text = bank?.accountNumber ?? '';
    _holder.text = bank?.accountHolder ?? profile.fullName;
  }

  bool get _complete => _bankCode != null && bankNumberError(_number.text) == null && _holder.text.trim().isNotEmpty;

  /// Any edit of the bank details drops the code: the next one is for the details on screen then.
  void _dropCode() {
    _poll?.cancel();
    _poll = null;
    _challenge = null;
    _codeReady = false;
    _gaveUp = false;
    _otp.clear();
  }

  /// Step 1: asks the server for a code to the account's own phone. The button stays off until the SMS has left the phone.
  Future<void> _requestCode(DriverController c) async {
    if (!_complete) return;
    final BankOtpChallenge? challenge = await c.requestBankOtp(bankCode: _bankCode!, accountNumber: _number.text, accountHolder: _holder.text);
    if (challenge == null || !mounted) return;
    setState(() {
      _dropCode();
      _challenge = challenge;
      _codeReady = !challenge.queued;
      _saved = null;
    });
    if (challenge.queued) _watchDelivery(c, challenge.verificationId);
  }

  /// Polls the delivery state every 3 seconds (30 tries at most); the code field opens once the SMS was sent or may have been.
  void _watchDelivery(DriverController c, String verificationId) {
    int tries = 0;
    _poll?.cancel();
    _poll = Timer.periodic(const Duration(seconds: 3), (Timer timer) async {
      tries++;
      final String? state = await c.bankOtpDelivery(verificationId);
      if (!mounted || _challenge?.verificationId != verificationId) {
        timer.cancel();
        return;
      }
      if (state == 'SENT' || state == 'UNCERTAIN') {
        timer.cancel();
        setState(() => _codeReady = true);
      } else if (state == 'FAILED' || state == 'EXPIRED' || state == 'CLOSED' || tries >= 30) {
        timer.cancel();
        setState(() {
          _challenge = null;
          _codeReady = false;
          _gaveUp = true;
        });
      }
    });
  }

  /// Step 2 and 3: checks the typed code once, then saves the account with its proof. The proof is spent by the save, so a code is used once.
  Future<void> _confirm(DriverController c) async {
    final BankOtpChallenge? challenge = _challenge;
    if (challenge == null || !_codeReady || !_complete || _otp.text.length != 6) return;
    final String? token = await c.verifyBankOtp(verificationId: challenge.verificationId, otp: _otp.text);
    if (token == null || !mounted) {
      return;
    }
    final bool ok = await c.saveBank(bankCode: _bankCode!, accountNumber: _number.text, accountHolder: _holder.text, verificationToken: token);
    if (!mounted) return;
    final bool verified = c.profile?.bank?.verified ?? false;
    setState(() {
      // A code is one use: after the save, or after a refusal, the next one is requested again.
      _dropCode();
      if (ok) {
        _saved = verified ? 'Đã xác minh tài khoản ngân hàng.' : 'Đã lưu. Chờ Admin xác minh (tên chủ TK khác họ tên hồ sơ).';
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final DriverController c = widget.controller;
    return ListenableBuilder(
      listenable: c,
      builder: (BuildContext context, Widget? child) {
        final DriverProfile? profile = c.profile;
        if (profile == null) {
          return N11FormScaffold(title: 'Tài khoản ngân hàng', session: null, children: <Widget>[_failureBanner(c), const N11Banner(kind: BannerKind.info, title: 'Chưa có hồ sơ shipper')]);
        }
        _seed(profile);
        final DriverBank? bank = profile.bank;
        final bool busy = c.busy;
        final bool known = c.banks.any((BankOption o) => o.code == _bankCode);
        return N11FormScaffold(
          title: 'Tài khoản ngân hàng',
          session: null,
          children: <Widget>[
            _failureBanner(c),
            if (_saved != null) N11Banner(key: const Key('driver-bank-saved'), kind: BannerKind.success, title: _saved!),
            if (bank != null)
              N11InfoCard(
                title: 'Trạng thái xác minh',
                chip: N11Chip(bankStateLabel(bank.verificationState), key: const Key('driver-bank-state'), kind: bank.verified ? ChipKind.ok : (bank.verificationState == 'REJECTED' ? ChipKind.bad : ChipKind.warn)),
                text: bank.verificationState == 'REJECTED' ? 'Lý do: ${bank.rejectionReason ?? 'Không rõ'}. Hãy sửa thông tin và lưu lại.' : (bank.verified ? 'Ngân hàng đã được xác minh.' : 'Chờ Admin xác minh (tên chủ TK khác họ tên hồ sơ).'),
              ),
            const N11Heading('Thông tin nhận tiền', sub: 'Tên chủ tài khoản nên trùng họ tên shipper; nếu khác, Admin sẽ xác minh thủ công. Đổi ngân hàng hoặc số tài khoản sẽ phải xác minh lại và tạm tắt nhận đơn.'),
            FormField<String>(
              autovalidateMode: AutovalidateMode.onUserInteraction,
              validator: (_) => known ? null : 'Chọn ngân hàng nhận tiền.',
              builder: (FormFieldState<String> field) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: <Widget>[Container(
              padding: const EdgeInsets.symmetric(horizontal: N11Space.gap3),
              decoration: BoxDecoration(color: N11Colors.white, border: Border.all(color: N11Colors.line), borderRadius: BorderRadius.circular(14)),
              child: DropdownButton<String>(
                key: const Key('driver-bank-code'),
                isExpanded: true,
                underline: const SizedBox.shrink(),
                hint: Text(c.banks.isEmpty ? 'Đang tải danh sách ngân hàng…' : 'Chọn ngân hàng', style: N11Text.body),
                value: known ? _bankCode : null,
                items: <DropdownMenuItem<String>>[for (final BankOption o in c.banks) DropdownMenuItem<String>(value: o.code, child: Text(o.name, style: N11Text.body))],
                onChanged: busy ? null : (String? value) => setState(() {
                  _bankCode = value;
                  field.didChange(value);
                  _saved = null;
                  _dropCode();
                }),
              ),
            ), if (field.errorText != null) Text(field.errorText!, style: const TextStyle(color: N11Colors.error))]),
            ),
            N11Field(validator: bankNumberError, fieldKey: const Key('driver-bank-number'), label: 'Số tài khoản', controller: _number, keyboard: TextInputType.number, maxLength: 24, enabled: !busy, onChanged: () => setState(() {
              _saved = null;
              _dropCode();
            })),
            N11Field(requiredInput: true, fieldKey: const Key('driver-bank-holder'), label: 'Tên chủ tài khoản', controller: _holder, maxLength: 120, hint: 'Họ tên hồ sơ: ${profile.fullName}', enabled: !busy, onChanged: () => setState(() {
              _saved = null;
              _dropCode();
            })),
            if (_challenge == null)
              N11Button(key: const Key('driver-bank-save'), validate: true, label: busy ? 'Đang gửi mã…' : 'Nhận mã xác nhận', loading: busy, onPressed: busy ? null : () => _requestCode(c))
            else ...<Widget>[
              N11Banner(
                key: const Key('driver-bank-code-sent'),
                kind: _gaveUp ? BannerKind.warn : BannerKind.info,
                title: 'Mã xác nhận',
                text: _gaveUp
                    ? 'Chưa gửi được mã tới số điện thoại đăng ký của bạn. Hãy bấm "Gửi lại mã".'
                    : (_codeReady ? 'Nhập mã 6 số vừa gửi tới số điện thoại đăng ký của bạn. Mã dùng một lần.' : 'Đang gửi mã tới số điện thoại đăng ký của bạn…'),
              ),
              RegistrationOtpInput(controller: _otp, enabled: _codeReady && !busy, onChanged: () => setState(() {})),
              N11Button(key: const Key('driver-bank-confirm'), label: busy ? 'Đang lưu…' : 'Xác nhận và lưu tài khoản', loading: busy, onPressed: busy || !_codeReady || _otp.text.length != 6 ? null : () => _confirm(c)),
              N11Button(key: const Key('driver-bank-resend'), label: 'Gửi lại mã', kind: ButtonKind.secondary, onPressed: busy ? null : () => _requestCode(c)),
            ],
          ],
        );
      },
    );
  }
}

/// Receiving orders (on/off, with what is missing) and the request to stop working.
class DriverActivityScreen extends StatefulWidget {
  const DriverActivityScreen({super.key, required this.controller, this.walletSource});

  final DriverController controller;
  final WalletSource? walletSource;

  @override
  State<DriverActivityScreen> createState() => _DriverActivityScreenState();
}

class _DriverActivityScreenState extends State<DriverActivityScreen> {
  final TextEditingController _note = TextEditingController();

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      widget.controller.clearFailure();
      widget.controller.load();
    });
  }

  @override
  void dispose() {
    _note.dispose();
    super.dispose();
  }

  Future<void> _confirmClosure(BuildContext context, DriverController c) async {
    final bool? yes = await showDialog<bool>(
      context: context,
      builder: (BuildContext context) => AlertDialog(
        title: const Text('Ngừng hoạt động?'),
        content: const Text('Bạn sẽ ngừng nhận đơn mới ngay. Các đơn đang giao vẫn phải hoàn tất. Số dư ví của bạn không bị mất. Bạn có thể hủy yêu cầu khi chưa được xử lý.'),
        actions: <Widget>[
          TextButton(key: const Key('driver-closure-cancel'), onPressed: () => Navigator.of(context).pop(false), child: const Text('Không')),
          TextButton(key: const Key('driver-closure-confirm'), onPressed: () => Navigator.of(context).pop(true), child: const Text('Gửi yêu cầu')),
        ],
      ),
    );
    if (yes == true) {
      await c.requestClosure(_note.text);
    }
  }

  @override
  Widget build(BuildContext context) {
    final DriverController c = widget.controller;
    return ListenableBuilder(
      listenable: c,
      builder: (BuildContext context, Widget? child) {
        final DriverProfile? profile = c.profile;
        if (profile == null) {
          return N11FormScaffold(title: 'Nhận đơn', session: null, children: <Widget>[_failureBanner(c), const N11Banner(kind: BannerKind.info, title: 'Chưa có hồ sơ shipper')]);
        }
        final DriverReadiness r = profile.readiness;
        final bool busy = c.busy;
        final bool active = profile.status == 'ACTIVE';
        final bool suspended = profile.status == 'SUSPENDED';
        final wallet = featureStatus(FeatureId.wallet, context);
        // Turning off is always possible; turning on only when the server says every condition holds.
        final bool canToggle = !busy && (profile.acceptingDeliveries || (active && r.canAccept));
        return N11FormScaffold(
          title: 'Nhận đơn',
          session: null,
          children: <Widget>[
            _failureBanner(c),
            N11Card(
              child: Row(
                children: <Widget>[
                  Expanded(
                    child: Row(
                      children: <Widget>[
                        const Text('Nhận đơn', style: N11Text.bodyStrong),
                        InfoHint(
                          title: 'Nhận đơn',
                          message: 'Tắt nhận đơn không hủy các đơn bạn đã nhận. Bật nhận đơn sẽ chia sẻ vị trí của bạn; đang có đơn thì vị trí vẫn được chia sẻ đến khi giao xong.',
                        ),
                      ],
                    ),
                  ),
                  Switch(key: const Key('driver-accepting-switch'), value: profile.acceptingDeliveries, onChanged: canToggle ? (bool value) => c.setAccepting(value) : null),
                ],
              ),
            ),
            N11CheckList(
              items: <N11CheckItem>[
                N11CheckItem('Tài khoản hợp lệ', active || profile.status == 'CLOSING' || profile.status == 'SUSPENDED' ? CheckState.done : CheckState.missing),
                N11CheckItem('Ví đủ điều kiện nhận đơn', r.walletReady ? CheckState.done : CheckState.missing),
              ],
            ),
            if (!r.canAccept && !profile.acceptingDeliveries)
              N11Banner(
                key: const Key('driver-blocks'),
                kind: BannerKind.warn,
                title: 'Chưa bật được nhận đơn',
                text: r.blocks.map(driverBlockLabel).join('\n'),
              ),
            const SizedBox(height: N11Space.gap2),
            N11Link(
              'Hướng dẫn xử lý khi không thể bật online, rút tiền hoặc đóng hoạt động',
              onPressed: () => ShipperOperationalGuidanceSheet.show(context),
            ),
            const SizedBox(height: N11Space.gap3),
            Row(
              children: <Widget>[
                const Expanded(child: N11Heading('Dừng hoạt động / Rút tiền')),
                InfoHint(title: 'Dừng hoạt động / Rút tiền', message: 'Chỉ rút tiền khi dừng hoạt động, và rút toàn bộ số dư. Đơn đang giao phải hoàn tất, số dư ví không bị mất.'),
              ],
            ),
            if (profile.status == 'CLOSING') ...<Widget>[
              N11Banner(key: const Key('driver-closure-pending'), kind: BannerKind.warn, title: 'Đã gửi yêu cầu ngừng hoạt động', text: (profile.closure?.fromSuspended == true ? 'Tài khoản vẫn bị khóa; hủy yêu cầu sẽ quay lại trạng thái khóa. ' : '') + (profile.closure?.note == null ? 'Bạn đã ngừng nhận đơn mới.' : 'Ghi chú: ${profile.closure!.note}')),
              N11Button(key: const Key('closure-bank'), label: profile.bank == null ? 'Nhập ngân hàng nhận hoàn tiền' : 'Thông tin ngân hàng nhận hoàn tiền', kind: ButtonKind.secondary, onPressed: busy ? null : () => Navigator.of(context).push(n11Route(DriverBankScreen(controller: c)))),
              if (!(profile.bank?.verified ?? false))
                Align(
                  alignment: Alignment.centerRight,
                  child: InfoHint(title: 'Hoàn tiền', message: 'Hoàn tất đơn và giao dịch đang chờ. Ngân hàng chính chủ cần được Admin xác minh trước khi yêu cầu hoàn tiền.'),
                ),
              if (widget.walletSource != null && (profile.bank?.verified ?? false))
                N11Button(
                  key: const Key('closure-withdraw'),
                  label: wallet.wired ? 'Rút toàn bộ số dư ví' : 'Rút toàn bộ số dư ví · ${wallet.reason}',
                  onPressed: busy || !wallet.wired ? null : () => Navigator.of(context).push(n11Route(
                    guardForWalletSource(widget.walletSource, WalletRouteGuard(child: WithdrawScreen(source: widget.walletSource!, closing: true))),
                  )),
                ),
              N11Button(key: const Key('closure-refresh'), label: 'Cập nhật trạng thái', kind: ButtonKind.secondary, onPressed: busy ? null : c.load),
              N11Button(key: const Key('driver-closure-undo'), label: 'Hủy yêu cầu ngừng hoạt động', kind: ButtonKind.secondary, loading: busy, onPressed: busy || !(profile.closure?.canCancel ?? false) ? null : c.cancelClosure),
            ] else if (active || suspended) ...<Widget>[
              if (suspended)
                Align(
                  alignment: Alignment.centerRight,
                  child: InfoHint(
                    buttonKey: const Key('driver-closure-suspended-note'),
                    title: 'Tài khoản đang bị khóa',
                    message: 'Tài khoản đang bị khóa. Bạn vẫn gửi được yêu cầu dừng hoạt động để nhận lại số dư; việc này không mở khóa nhận đơn.',
                  ),
                ),
              N11Field(fieldKey: const Key('driver-closure-note'), label: 'Ghi chú', optionalLabel: true, controller: _note, maxLength: 500, enabled: !busy),
              N11Button(key: const Key('driver-closure-request'), validate: true, label: 'Gửi yêu cầu ngừng hoạt động', kind: ButtonKind.secondary, loading: busy, onPressed: busy ? null : () => _confirmClosure(context, c)),
            ] else
              Align(
                alignment: Alignment.centerRight,
                child: InfoHint(title: 'Yêu cầu ngừng hoạt động', message: 'Chỉ gửi được yêu cầu ngừng hoạt động khi hồ sơ đang hoạt động hoặc đang bị khóa.'),
              ),
          ],
        );
      },
    );
  }
}
