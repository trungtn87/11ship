#!/usr/bin/env python3
import re
import sys
import xml.etree.ElementTree as ET
import zipfile

import play_versioncode_gate as play_gate

ANDROID = '{http://schemas.android.com/apk/res/android}'
MIN_TARGET_SDK = 36

APPS = {
    'food': {
        'package': 'vn.eleven.food',
        'allowed': {
            'android.permission.INTERNET', 'vn.eleven.n11.permission.PEER_ENDORSEMENT',
            'android.permission.ACCESS_COARSE_LOCATION',
            'android.permission.POST_NOTIFICATIONS', 'android.permission.WAKE_LOCK',
            'android.permission.ACCESS_NETWORK_STATE', 'com.google.android.c2dm.permission.RECEIVE',
        },
        'forbidden_services': ('ShipLocationService', 'RecorderService'),
        'may_have_fgs_location': False,
    },
    'ship': {
        'package': 'vn.eleven.ship',
        'allowed': {
            'android.permission.INTERNET', 'vn.eleven.n11.permission.PEER_ENDORSEMENT',
            'android.permission.ACCESS_NETWORK_STATE', 'android.permission.ACCESS_FINE_LOCATION',
            'android.permission.ACCESS_COARSE_LOCATION', 'android.permission.FOREGROUND_SERVICE',
            'android.permission.FOREGROUND_SERVICE_LOCATION', 'android.permission.POST_NOTIFICATIONS',
            'android.permission.WAKE_LOCK', 'com.google.android.c2dm.permission.RECEIVE',
        },
        'forbidden_services': ('RecorderService',),
        'may_have_fgs_location': True,
    },
}
NEVER = {'android.permission.REQUEST_INSTALL_PACKAGES', 'android.permission.ACCESS_BACKGROUND_LOCATION'}
BUNDLE_MANIFEST = 'base/manifest/AndroidManifest.xml'
RESOURCE_TABLE = 'base/resources.pb'


def fail(title, message):
    print(f'::error title={title}::{message}')
    sys.exit(1)

LOCATION_FGS_BIT = 0x8


def has_location_fgs(value):
    if not value:
        return False
    for token in value.split('|'):
        token = token.strip()
        if token == 'location':
            return True
        if token.startswith(('0x', '0X')) and re.fullmatch(r'[0-9a-fA-F]+', token[2:] or ''):
            if int(token[2:], 16) & LOCATION_FGS_BIT:
                return True
        elif re.fullmatch(r'[0-9]+', token) and int(token, 10) & LOCATION_FGS_BIT:
            return True
    return False


def read_varint(data, pos):
    value = shift = 0
    while True:
        byte = data[pos]
        pos += 1
        value |= (byte & 0x7F) << shift
        if byte < 0x80:
            return value, pos
        shift += 7


def proto_fields(data):
    pos = 0
    while pos < len(data):
        key, pos = read_varint(data, pos)
        number, wire = key >> 3, key & 7
        if wire == 0:
            value, pos = read_varint(data, pos)
            yield number, value
            continue
        if wire == 2:
            size, pos = read_varint(data, pos)
        elif wire in (1, 5):
            size = 8 if wire == 1 else 4
        else:
            raise ValueError(f'unsupported protobuf wire type {wire}')
        if pos + size > len(data):
            raise ValueError('truncated protobuf field')
        if wire == 2:
            yield number, data[pos:pos + size]
        pos += size


def repeated(data, wanted):
    return [value for number, value in proto_fields(data) if number == wanted]


def first(data, wanted, default=b''):
    return next(iter(repeated(data, wanted)), default)


def proto_elements(node):
    element = first(node, 1, None)
    if element is None:
        return
    attributes = {(first(a, 1).decode('utf-8'), first(a, 2).decode('utf-8')): a for a in repeated(element, 4)}
    yield first(element, 3).decode('utf-8'), attributes
    for child in repeated(element, 5):
        yield from proto_elements(child)


def resource_entries(table):
    entries = {}
    for package in repeated(table, 2):
        package_id = first(first(package, 1), 1, 0)
        for resource_type in repeated(package, 3):
            type_id = first(first(resource_type, 1), 1, 0)
            for entry in repeated(resource_type, 3):
                entry_id = first(first(entry, 1), 1, 0)
                entries[(package_id << 24) | (type_id << 16) | entry_id] = entry
    return entries


def resource_files(entries, resource_id, seen=frozenset()):
    if resource_id in seen or resource_id not in entries:
        raise ValueError(f'resource 0x{resource_id:08x} cannot be resolved in {RESOURCE_TABLE}')
    variants = repeated(entries[resource_id], 6)
    if not variants:
        raise ValueError(f'resource 0x{resource_id:08x} has no value')
    for variant in variants:
        item = first(first(variant, 2), 4)
        path = first(first(item, 5), 1)
        alias = first(item, 1, None)
        if path:
            yield path.decode('utf-8')
        elif alias is not None:
            yield from resource_files(entries, first(alias, 2, 0), seen | {resource_id})
        else:
            raise ValueError(f'resource 0x{resource_id:08x} is neither a file nor a reference')


def check_network_config(bundle_path):
    try:
        with zipfile.ZipFile(bundle_path) as bundle:
            references = [attributes[(ANDROID[1:-1], 'networkSecurityConfig')]
                          for tag, attributes in proto_elements(bundle.read(BUNDLE_MANIFEST))
                          if tag == 'application' and (ANDROID[1:-1], 'networkSecurityConfig') in attributes]
            if len(references) != 1:
                fail('network security config', 'the bundle manifest does not set android:networkSecurityConfig')
            resource_id = first(first(first(references[0], 6), 1), 2, 0)
            files = list(resource_files(resource_entries(bundle.read(RESOURCE_TABLE)), resource_id))
            configs = {path: list(proto_elements(bundle.read('base/' + path))) for path in files}
    except (OSError, KeyError, zipfile.BadZipFile, ValueError, IndexError, TypeError, AttributeError) as error:
        fail('network security config', f'cannot read it from the bundle: {error}')
    for path, elements in configs.items():
        if not elements or elements[0][0] != 'network-security-config':
            fail('network security config', f'{path} is not a compiled network security config')
        for tag, attributes in elements:
            if tag != 'certificates':
                continue
            source = first(attributes.get(('', 'src'), b''), 3).decode('utf-8')
            if source != 'system':
                fail('network security config', f'{path} trusts certificates src={source!r}; '
                                                'a release bundle may trust only the system store')


def main(argv):
    if len(argv) != 6:
        print('usage: check-aab-release.py <food|ship> <manifest.xml> <versionName> <versionCode> <bundle.aab>', file=sys.stderr)
        return 2
    app_name, manifest_path, want_name, want_code, bundle_path = argv[1:]
    if app_name not in APPS:
        print('app must be food or ship', file=sys.stderr)
        return 2
    spec = APPS[app_name]
    root = ET.parse(manifest_path).getroot()
    if root.tag != 'manifest':
        fail('aab manifest', 'the dump is not a manifest')

    package = root.get('package')
    if package != spec['package']:
        fail('applicationId', f"expected {spec['package']}, the bundle says {package!r}")
    if root.get(ANDROID + 'versionName') != want_name or root.get(ANDROID + 'versionCode') != want_code:
        fail('version mismatch', f"bundle {root.get(ANDROID + 'versionName')}/{root.get(ANDROID + 'versionCode')} "
                                 f'but pubspec says {want_name}/{want_code}')

    if not want_code.isdigit():
        fail('version mismatch', f'pubspec versionCode must be a positive integer, got {want_code!r}')
    try:
        submitted = play_gate.check_gate(app_name, int(want_code), play_gate.load_record())
    except play_gate.GateError as error:
        fail('play versionCode gate', str(error))

    target = root.find('uses-sdk')
    target_sdk = target.get(ANDROID + 'targetSdkVersion') if target is not None else None
    if target_sdk is None or not target_sdk.isdigit() or int(target_sdk) < MIN_TARGET_SDK:
        fail('targetSdk', f'targetSdkVersion must be >= {MIN_TARGET_SDK}, the bundle says {target_sdk!r}')

    permissions = set()
    for element in root:
        if element.tag.startswith('uses-permission'):
            name = element.get(ANDROID + 'name')
            if name:
                permissions.add(name)
    never = sorted(permissions & NEVER)
    if never:
        fail('forbidden permission', f'{app_name} must not request: ' + ', '.join(never))
    own_receiver = spec['package'] + '.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION'
    allowed = spec['allowed'] | {own_receiver}
    unexpected = sorted(permissions - allowed)
    if unexpected:
        fail('unexpected permission', f'{app_name} permissions outside the allowlist: ' + ', '.join(unexpected))
    required = {
        'android.permission.INTERNET',
        'vn.eleven.n11.permission.PEER_ENDORSEMENT',
        'android.permission.ACCESS_COARSE_LOCATION',
    }
    if spec['may_have_fgs_location']:
        required.add('android.permission.ACCESS_FINE_LOCATION')
    for need in sorted(required):
        if need not in permissions:
            fail('missing permission', f'{app_name} must declare {need}')
    fgs = {'android.permission.FOREGROUND_SERVICE', 'android.permission.FOREGROUND_SERVICE_LOCATION'}
    if spec['may_have_fgs_location']:
        missing = sorted(fgs - permissions)
        if missing:
            fail('missing permission', 'ship must declare ' + ' and '.join(missing) + ' (location foreground service)')
    else:
        present = sorted(fgs & permissions)
        if present:
            fail('forbidden permission', f'{app_name} must not declare ' + ', '.join(present))

    services = {}
    for service in root.iter('service'):
        services[service.get(ANDROID + 'name', '')] = service.get(ANDROID + 'foregroundServiceType')
    for name, fg_type in services.items():
        if any(marker in name for marker in spec['forbidden_services']):
            fail('forbidden service', f'{app_name} must not declare the GPS service {name}')
        if has_location_fgs(fg_type) and not spec['may_have_fgs_location']:
            fail('foreground service type', f'{app_name} must not declare a location foreground service ({name}, foregroundServiceType={fg_type!r})')
        if has_location_fgs(fg_type) and not name.endswith('.ShipLocationService'):
            fail('foreground service type', f'{app_name} has an unexpected location foreground service ({name})')
    if spec['may_have_fgs_location']:
        ship_service = [s for s in services if s.endswith('ShipLocationService')]
        if not ship_service:
            fail('service missing', 'ship must declare ShipLocationService')
        actual = services[ship_service[0]]
        if not has_location_fgs(actual):
            fail('foreground service type', f'ShipLocationService must declare foregroundServiceType with location (name "location" or flag 0x8); the bundle says foregroundServiceType={actual!r}')

    check_network_config(bundle_path)

    print(f'aab ok ({app_name}): {package} {want_name}+{want_code}, targetSdk {target_sdk}, '
          f'permissions {", ".join(sorted(permissions))}')
    print(f'play versionCode gate ok ({app_name}): {want_code} > highest submitted {submitted}')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
