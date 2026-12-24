#!/usr/bin/env python3
"""Capture the signed Ship APK on Android; read-only guest UI, never request SMS.

Run only against a disposable emulator. Authentication/OTP success is covered by
Flutter/controller tests; this smoke does not claim real-device attestation.
"""
import glob
import json
import os
from pathlib import Path
import re
import subprocess
import time
import xml.etree.ElementTree as ET


def _apk(pattern):
    found = sorted(glob.glob(pattern))
    if len(found) != 1:
        raise SystemExit(f"expected one APK matching {pattern}, found {found}")
    return found[0]


PACKAGE = 'vn.eleven.ship'
OUTPUT = Path(os.environ.get('SHIP_UI_OUTPUT', '/tmp/ship-android-ui'))
OUTPUT.mkdir(parents=True, exist_ok=True)


def adb(*args, binary=False):
    return subprocess.check_output(['adb', *args], timeout=25, text=not binary)


def nodes():
    try:
        adb('shell', 'uiautomator', 'dump', '/sdcard/ship-ui.xml')
        raw = adb('exec-out', 'cat', '/sdcard/ship-ui.xml')
        (OUTPUT / 'latest-hierarchy.xml').write_text(raw)
        return list(ET.fromstring(raw).iter('node'))
    except (subprocess.SubprocessError, ET.ParseError):
        return []


def find(label, button=False):
    matches = []
    for node in nodes():
        text = node.get('text', '') + '\n' + node.get('content-desc', '')
        bounds = [int(n) for n in re.findall(r'\d+', node.get('bounds', ''))]
        if label in text and len(bounds) == 4:
            x1, y1, x2, y2 = bounds
            if x2 > x1 and y2 > y1 and not (button and (x2-x1)*(y2-y1) > 390*844*0.25):
                matches.append(((x2-x1)*(y2-y1), ((x1+x2)//2, (y1+y2)//2)))
    return min(matches)[1] if matches else None


def wait(label, scroll=False, button=False):
    for attempt in range(12):
        position = find(label, button)
        if position is not None:
            return position
        if scroll and attempt in (2, 5, 8):
            adb('shell', 'input', 'swipe', '195', '300', '195', '120', '350')
        time.sleep(1)
    raise AssertionError(f'Android UI did not expose: {label}')


def tap(label):
    x, y = wait(label, button=True)
    adb('shell', 'input', 'tap', str(x), str(y))
    time.sleep(1)


def capture(name):
    time.sleep(1)
    (OUTPUT / f'{name}.png').write_bytes(adb('exec-out', 'screencap', '-p', binary=True))


try:
    adb('install', '-r', _apk('11Ship-v*.apk'))
    adb('shell', 'svc', 'wifi', 'disable')
    adb('shell', 'svc', 'data', 'disable')
    adb('shell', 'settings', 'put', 'secure', 'location_mode', '0')
    adb('shell', 'wm', 'density', '160')
    adb('shell', 'wm', 'size', '390x844')
    time.sleep(1)
    adb('logcat', '-c')
    adb('shell', 'monkey', '-p', PACKAGE, '-c', 'android.intent.category.LAUNCHER', '1')
    wait('mình là robot 11Ship')
    capture('00-guide')
    tap('Bỏ qua')
    for _ in range(5):
        if find('mình là robot 11Ship') is None:
            break
        time.sleep(1)
    assert find('mình là robot 11Ship') is None, 'the robot must disappear after Bỏ qua'
    wait('Bản đồ offline Cao Bằng đã hiển thị')
    _, locate_y = wait('Bật định vị ngay')
    assert locate_y < 730, f'the locate button must be on the first screen, got y={locate_y}'
    capture('01-home-offline-no-gps')
    wait('Nhận đơn giao hàng', scroll=True)
    wait('Chưa có trạng thái hoạt động', scroll=True)
    wait('Chờ vị trí để hiện bán kính', scroll=True)
    wait('Bật online', scroll=True)
    hierarchy = nodes()
    labels = [n.get('text', '') + '\n' + n.get('content-desc', '') for n in hierarchy]
    online = [n for n in hierarchy if 'Bật online' in (n.get('text', '') + n.get('content-desc', '')) and n.get('clickable') == 'true']
    assert any('Bật online' in text for text in labels), 'the disabled online control must actually be visible'
    assert not online, 'unknown activity must not expose an online action'
    assert not any('chia sẻ vị trí' in text for text in labels), 'no separate location-sharing control or standing status'
    assert not any('trong M01' in text for text in labels)
    assert not any('Nạp tiền' in text or 'Ví tiền' in text for text in labels), 'Home must not show the wallet or top-up actions'
    assert not any('Đơn có thể nhận' in text for text in labels), 'a guest must not see receivable orders'
    capture('01b-home-activity')
    adb('shell', 'svc', 'wifi', 'enable')
    for tab, title, name in [
        ('Thông báo', 'Đăng nhập để xem thông báo của bạn.', '02-notifications'),
        ('Đơn hàng', 'Chưa có đơn hàng', '03-orders'),
        ('Thu nhập', 'Quy trình & quyền lợi tài xế 11Ship', '04-income'),
        ('Tài khoản', 'Đăng ký làm shipper', '05-account'),
    ]:
        tap(tab)
        wait(title, scroll=tab == 'Thu nhập')
        capture(name)
    tap('Đăng ký làm shipper')
    wait('Đăng ký shipper')
    capture('06-register-step1')
    adb('shell', 'input', 'keyevent', '4')
    tap('Đăng nhập')
    wait('Quên mật khẩu?')
    capture('07-login')
    tap('Quên mật khẩu?')
    wait('Quên mật khẩu')
    capture('08-forgot-password')
    logs = adb('logcat', '-d', '-s', 'flutter:E', 'AndroidRuntime:E')
    (OUTPUT / 'runtime.log').write_text(logs)
    assert 'FATAL EXCEPTION' not in logs and 'A RenderFlex overflowed' not in logs, logs
    (OUTPUT / 'result.json').write_text(json.dumps({
        'package': PACKAGE,
        'sha': os.environ.get('SOURCE_SHA'),
        'platform': 'Android emulator API 30',
        'result': 'guest UI and offline Cao Bang map without network/GPS passed',
        'not_tested': ['real device', 'online operation', 'SMS/OTP success', 'account creation'],
    }, ensure_ascii=False, indent=2))
finally:
    capture('last-screen')
    log = adb('logcat', '-d', '-t', '1500')
    (OUTPUT / 'logcat.txt').write_text(log)
    key = re.compile(r'FATAL|AndroidRuntime|ClassNotFound|NoClassDefFound|UnsatisfiedLink|Error registering plugin|Process: vn\.eleven|ANR in|has died|Force finishing|vn\.eleven\.(ship|m14)', re.I)
    lines = [line for line in log.splitlines() if key.search(line)]
    print('--- logcat (filtered, last 80) ---')
    print('\n'.join(lines[-80:]))
