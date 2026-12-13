import 'package:flutter/widgets.dart';

import '../wallet/wallet_http.dart';
import '../wallet/wallet_source.dart';
import 'session_controller.dart';

class SessionGuard extends StatefulWidget {
  const SessionGuard({super.key, required this.session, required this.epoch, required this.child});

  final SessionController session;
  final int epoch;
  final Widget child;

  @override
  State<SessionGuard> createState() => _SessionGuardState();
}

class _SessionGuardState extends State<SessionGuard> {
  bool _leaving = false;

  bool get _valid => widget.session.status == SessionStatus.signedIn && widget.session.sessionEpoch == widget.epoch;

  @override
  void initState() {
    super.initState();
    widget.session.addListener(_changed);
    if (!_valid) {
      _leave();
    }
  }

  @override
  void dispose() {
    widget.session.removeListener(_changed);
    super.dispose();
  }

  void _changed() {
    if (!_valid && !_leaving) {
      _leave();
      if (mounted) {
        setState(() {});
      }
    }
  }

  void _leave() {
    _leaving = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) {
        Navigator.of(context).popUntil((Route<dynamic> route) => route.isFirst);
      }
    });
  }

  @override
  Widget build(BuildContext context) => _valid ? widget.child : const SizedBox.shrink();
}

Widget guardForWalletSource(WalletSource? source, Widget child) =>
    source is HttpTopupSource ? SessionGuard(session: source.session, epoch: source.epoch, child: child) : child;
