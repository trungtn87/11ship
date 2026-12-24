import 'package:flutter/material.dart';

import '../tokens.dart';

const Color _robotInk = Color(0xFF191919);

class GuideRobot extends StatelessWidget {
  const GuideRobot({super.key, this.size = 64});

  final double size;

  @override
  Widget build(BuildContext context) {
    return ExcludeSemantics(
        child: CustomPaint(
            size: Size(size, size), painter: const _RobotPainter()));
  }
}

class _RobotPainter extends CustomPainter {
  const _RobotPainter();

  @override
  void paint(Canvas canvas, Size size) {
    final double u = size.width / 64;
    final Paint yellow = Paint()..color = N11Colors.yellow;
    final Paint ink = Paint()..color = _robotInk;
    final Paint outline = Paint()
      ..color = _robotInk
      ..style = PaintingStyle.stroke
      ..strokeWidth = 3 * u
      ..strokeCap = StrokeCap.round;

    canvas.drawLine(Offset(32 * u, 9 * u), Offset(32 * u, 16 * u), outline);
    canvas.drawCircle(Offset(32 * u, 7 * u), 4 * u, ink);

    final RRect body = RRect.fromRectAndRadius(
        Rect.fromLTWH(18 * u, 46 * u, 28 * u, 14 * u), Radius.circular(6 * u));
    canvas.drawRRect(body, yellow);
    canvas.drawRRect(body, outline);

    final RRect head = RRect.fromRectAndRadius(
        Rect.fromLTWH(8 * u, 16 * u, 48 * u, 32 * u), Radius.circular(12 * u));
    canvas.drawRRect(head, yellow);
    canvas.drawRRect(head, outline);

    canvas.drawCircle(Offset(23 * u, 31 * u), 4 * u, ink);
    canvas.drawCircle(Offset(41 * u, 31 * u), 4 * u, ink);
    final Path smile = Path()
      ..moveTo(24 * u, 39 * u)
      ..quadraticBezierTo(32 * u, 45 * u, 40 * u, 39 * u);
    canvas.drawPath(smile, outline..strokeWidth = 2.5 * u);
  }

  @override
  bool shouldRepaint(_RobotPainter oldDelegate) => false;
}
