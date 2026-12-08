import 'package:flutter/material.dart';

import '../tokens.dart';

class InfoHint extends StatelessWidget {
  const InfoHint({super.key, required this.title, required this.message, this.buttonKey, this.tapSize = 44});

  final String title;

  final String message;

  final Key? buttonKey;

  final double tapSize;

  void _open(BuildContext context) {
    showDialog<void>(
      context: context,
      builder: (BuildContext dialogContext) => AlertDialog(
        key: const Key('info-hint-dialog'),
        title: Text(title, style: N11Text.h2),
        content: Text(message, style: N11Text.body),
        actions: <Widget>[TextButton(onPressed: () => Navigator.of(dialogContext).pop(), child: const Text('Đã hiểu'))],
      ),
    );
  }

  @override
  Widget build(BuildContext context) => IconButton(
    key: buttonKey ?? const Key('info-hint-button'),
    tooltip: 'Xem giải thích: $title',
    icon: const Icon(Icons.info_outline, color: N11Colors.ink2),
    iconSize: 20,
    padding: EdgeInsets.all((tapSize - 20) / 2),
    constraints: BoxConstraints(minWidth: tapSize, minHeight: tapSize),
    onPressed: () => _open(context),
  );
}
