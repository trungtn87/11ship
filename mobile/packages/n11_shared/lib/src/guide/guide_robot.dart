import 'package:flutter/material.dart';

const Color _ink = Color(0xFF191919);
const Color _gold = Color(0xFFFFC400);
const Color _goldDeep = Color(0xFFD98F00);
const Color _arm = Color(0xFF8E949E);
const Color _eye = Color(0xFFFFD23F);

const List<Color> _white = <Color>[
  Color(0xFFFFFFFF),
  Color(0xFFF3F4F6),
  Color(0xFFB4BAC4)
];
const List<Color> _yellow = <Color>[
  Color(0xFFFFE27A),
  Color(0xFFFFC400),
  Color(0xFFD98F00)
];

const double _boxLeft = 8;
const double _boxWidth = 184;
const double _boxHeight = 212;

class GuideRobot extends StatelessWidget {
  const GuideRobot({super.key, this.size = 92});

  final double size;

  @override
  Widget build(BuildContext context) {
    return ExcludeSemantics(
        child: CustomPaint(
            size: Size(size, size * _boxHeight / _boxWidth),
            painter: const GuideRobotPainter()));
  }
}

class GuideRobotPainter extends CustomPainter {
  const GuideRobotPainter();

  Paint _fill(Rect rect, List<Color> colors, double mid) => Paint()
    ..shader = LinearGradient(
        begin: Alignment.topLeft,
        end: Alignment.bottomRight,
        colors: colors,
        stops: <double>[0, mid, 1]).createShader(rect);

  Paint _stroke(Color color, double width) => Paint()
    ..color = color
    ..style = PaintingStyle.stroke
    ..strokeWidth = width
    ..strokeCap = StrokeCap.round
    ..strokeJoin = StrokeJoin.round;

  void _circle(Canvas canvas, Offset c, double r) {
    final Rect rect = Rect.fromCircle(center: c, radius: r);
    canvas.drawOval(rect, _fill(rect, _yellow, 0.45));
  }

  @override
  void paint(Canvas canvas, Size size) {
    canvas.save();
    canvas.scale(size.width / _boxWidth, size.height / _boxHeight);
    canvas.translate(-_boxLeft, 0);

    final Rect flameBox = const Rect.fromLTWH(88, 190, 24, 36);
    canvas.drawPath(
        Path()
          ..moveTo(88, 190)
          ..quadraticBezierTo(100, 226, 112, 190)
          ..close(),
        Paint()
          ..shader = const LinearGradient(
                  begin: Alignment.topCenter,
                  end: Alignment.bottomCenter,
                  colors: <Color>[_gold, Color(0x00FFC400)])
              .createShader(flameBox));
    final Rect base =
        Rect.fromCenter(center: const Offset(100, 188), width: 34, height: 14);
    canvas.drawOval(base, _fill(base, _yellow, 0.45));

    canvas.drawPath(
        Path()
          ..moveTo(66, 146)
          ..quadraticBezierTo(48, 150, 42, 164),
        _stroke(_arm, 9));
    _circle(canvas, const Offset(40, 168), 10.5);

    canvas.drawPath(
        Path()
          ..moveTo(134, 146)
          ..quadraticBezierTo(156, 148, 164, 130),
        _stroke(_arm, 9));
    canvas.drawLine(
        const Offset(168, 122), const Offset(178, 104), _stroke(_goldDeep, 10));
    canvas.drawLine(
        const Offset(168, 122), const Offset(178, 104), _stroke(_gold, 7));
    _circle(canvas, const Offset(166, 126), 10.5);

    final Path torso = Path()
      ..moveTo(62, 136)
      ..quadraticBezierTo(62, 122, 100, 122)
      ..quadraticBezierTo(138, 122, 138, 136)
      ..quadraticBezierTo(138, 184, 100, 184)
      ..quadraticBezierTo(62, 184, 62, 136)
      ..close();
    canvas.drawPath(torso, _fill(torso.getBounds(), _yellow, 0.45));
    canvas.drawCircle(const Offset(100, 158), 14, Paint()..color = _ink);
    final TextPainter mark = TextPainter(
        text: const TextSpan(
            text: '11',
            style: TextStyle(
                color: _gold, fontSize: 16, fontWeight: FontWeight.w800)),
        textDirection: TextDirection.ltr)
      ..layout();
    mark.paint(canvas, Offset(100 - mark.width / 2, 158 - mark.height / 2));

    canvas.drawLine(
        const Offset(100, 40), const Offset(100, 24), _stroke(_arm, 6));
    _circle(canvas, const Offset(100, 17), 10);

    for (final double x in <double>[22, 156]) {
      final RRect ear = RRect.fromRectAndRadius(
          Rect.fromLTWH(x, 66, 22, 38), const Radius.circular(10));
      canvas.drawRRect(ear, _fill(ear.outerRect, _yellow, 0.45));
    }

    final RRect head = RRect.fromRectAndRadius(
        const Rect.fromLTWH(33, 36, 134, 98), const Radius.circular(46));
    canvas.drawRRect(head, _fill(head.outerRect, _white, 0.55));
    canvas.drawOval(
        Rect.fromCenter(center: const Offset(78, 46), width: 52, height: 12),
        Paint()..color = const Color(0xB3FFFFFF));

    final RRect visor = RRect.fromRectAndRadius(
        const Rect.fromLTWH(48, 54, 104, 64), const Radius.circular(30));
    canvas.drawRRect(
        visor,
        Paint()
          ..shader = const LinearGradient(
              begin: Alignment.topCenter,
              end: Alignment.bottomCenter,
              colors: <Color>[
                Color(0xFF3A3D45),
                Color(0xFF191919),
                Color(0xFF0C0C0E)
              ]).createShader(visor.outerRect));
    canvas.drawPath(
        Path()
          ..moveTo(62, 66)
          ..quadraticBezierTo(74, 58, 98, 58),
        _stroke(const Color(0x47FFFFFF), 4));

    canvas.drawPath(
        Path()
          ..moveTo(68, 88)
          ..quadraticBezierTo(76, 75, 84, 88),
        _stroke(_eye, 6.5));
    canvas.drawPath(
        Path()
          ..moveTo(116, 88)
          ..quadraticBezierTo(124, 75, 132, 88),
        _stroke(_eye, 6.5));
    canvas.drawPath(
        Path()
          ..moveTo(90, 99)
          ..quadraticBezierTo(100, 109, 110, 99),
        _stroke(_eye, 5));
    final Paint cheek = Paint()..color = const Color(0x8CFF8A5C);
    canvas.drawOval(
        Rect.fromCenter(center: const Offset(65, 99), width: 12, height: 7),
        cheek);
    canvas.drawOval(
        Rect.fromCenter(center: const Offset(135, 99), width: 12, height: 7),
        cheek);
    canvas.restore();
  }

  @override
  bool shouldRepaint(GuideRobotPainter oldDelegate) => false;
}
