import 'package:flutter/material.dart';

import '../tokens.dart';

/// Icon ⓘ đặt cạnh nhãn trường hoặc tiêu đề để xem phần giải thích khi cần (issue #388).
///
/// Chạm mở hộp giải thích có nút "Đã hiểu"; đóng được bằng nút, Back hoặc chạm ra ngoài.
/// Vùng chạm 44dp, không làm tăng chiều cao dòng đáng kể, icon có nhãn cho TalkBack.
class InfoHint extends StatelessWidget {
  const InfoHint({super.key, required this.title, required this.message, this.buttonKey, this.tapSize = 44});

  /// Tiêu đề hộp giải thích, thường là nhãn của trường/công tắc tương ứng.
  final String title;

  /// Nội dung giải thích đầy đủ.
  final String message;

  /// Key của nút ⓘ, khi một trang có nhiều icon (mặc định `info-hint-button`).
  final Key? buttonKey;

  /// Cạnh tối thiểu của vùng chạm (mặc định 44dp; màn đơn của quán dùng kTapMin).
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
