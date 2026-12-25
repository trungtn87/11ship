#!/usr/bin/env python3
"""Capture the signed 11Food APK home on Android without sending SMS.

The disposable emulator uses a Cao Bằng location and the real app/API. The
script never injects shops, dishes, prices or ratings.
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


PACKAGE = 'vn.eleven.food'
OUTPUT = Path(os.environ.get('FOOD_UI_OUTPUT', '/tmp/food-android-ui'))
OUTPUT.mkdir(parents=True, exist_ok=True)


def adb(*args, binary=False):
    return subprocess.check_output(['adb', *args], timeout=25, text=not binary)


def nodes():
    try:
        adb('shell', 'uiautomator', 'dump', '/sdcard/food-ui.xml')
        raw = adb('exec-out', 'cat', '/sdcard/food-ui.xml')
        (OUTPUT / 'latest-hierarchy.xml').write_text(raw)
        return list(ET.fromstring(raw).iter('node'))
    except (subprocess.SubprocessError, ET.ParseError):
        return []


def wait(*labels, attempts=30):
    for _ in range(attempts):
        for node in nodes():
            text = node.get('text', '') + '\n' + node.get('content-desc', '')
            bounds = [int(n) for n in re.findall(r'\d+', node.get('bounds', ''))]
            visible = len(bounds) == 4 and bounds[2] > bounds[0] and bounds[3] > bounds[1]
            found = next((label for label in labels if label in text), None)
            if visible and found:
                return found
        time.sleep(1)
    raise AssertionError(f'Android UI did not expose: {" or ".join(labels)}')


def tap_label(label):
    for node in nodes():
        text = node.get('text', '') + '\n' + node.get('content-desc', '')
        bounds = [int(n) for n in re.findall(r'\d+', node.get('bounds', ''))]
        if label in text and len(bounds) == 4 and bounds[2] > bounds[0] and bounds[3] > bounds[1]:
            adb('shell', 'input', 'tap', str((bounds[0] + bounds[2]) // 2), str((bounds[1] + bounds[3]) // 2))
            time.sleep(1)
            return True
    return False


def capture(name):
    time.sleep(1)
    (OUTPUT / f'{name}.png').write_bytes(adb('exec-out', 'screencap', '-p', binary=True))


try:
    adb('install', '-r', _apk('11Food-v*.apk'))
    adb('shell', 'wm', 'density', '160')
    adb('shell', 'wm', 'size', '390x844')
    adb('shell', 'svc', 'wifi', 'enable')
    adb('shell', 'svc', 'data', 'enable')
    adb('logcat', '-c')
    adb('shell', 'monkey', '-p', PACKAGE, '-c', 'android.intent.category.LAUNCHER', '1')
    wait('Tìm quán hoặc món')
    try:
        wait('mình là robot 11Food', attempts=4)
        capture('00-food-guide')
        assert tap_label('Bỏ qua'), 'the robot must offer Bỏ qua'
        time.sleep(1)
    except AssertionError as error:
        if 'Bỏ qua' in str(error):
            raise
    home_content = wait('Gần bạn', 'Chưa có quán đang phục vụ')
    capture('01-food-home-v5-390x844')
    logs = adb('logcat', '-d', '-s', 'flutter:E', 'AndroidRuntime:E')
    (OUTPUT / 'runtime.log').write_text(logs)
    assert 'FATAL EXCEPTION' not in logs and 'A RenderFlex overflowed' not in logs, logs
    (OUTPUT / 'result.json').write_text(json.dumps({
        'package': PACKAGE,
        'sha': os.environ.get('SOURCE_SHA'),
        'platform': 'Android emulator API 30',
        'viewport': '390x844 at 160 dpi',
        'result': 'real 11Food discovery home rendered with the live API and no emulator location grant',
        'home_content': home_content,
        'not_tested': ['runtime location permission', 'real device', 'SMS/OTP success', 'placing an order'],
    }, ensure_ascii=False, indent=2))
finally:
    capture('last-screen')
    log = adb('logcat', '-d', '-t', '1500')
    (OUTPUT / 'logcat.txt').write_text(log)
    key = re.compile(r'FATAL|AndroidRuntime|ClassNotFound|NoClassDefFound|UnsatisfiedLink|Error registering plugin|Process: vn\.eleven|ANR in|has died|Force finishing|vn\.eleven\.food', re.I)
    lines = [line for line in log.splitlines() if key.search(line)]
    print('--- logcat (filtered, last 80) ---')
    print('\n'.join(lines[-80:]))
