import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const ANDROID_NS = 'http://schemas.android.com/apk/res/android';
const MANIFEST_ENTRY = 'base/manifest/AndroidManifest.xml';
const TABLE_ENTRY = 'base/resources.pb';
const PACKAGE_ID = 0x7f;
const XML_TYPE_ID = 1;

function varint(value) {
  const out = [];
  let rest = value;
  while (rest > 0x7f) {
    out.push((rest & 0x7f) | 0x80);
    rest >>>= 7;
  }
  out.push(rest);
  return Buffer.from(out);
}

function field(number, payload) {
  const body = Buffer.from(payload);
  return Buffer.concat([varint((number << 3) | 2), varint(body.length), body]);
}

function numberField(number, value) {
  return Buffer.concat([varint(number << 3), varint(value)]);
}

function message(...parts) {
  return Buffer.concat(parts);
}

function attribute({ namespace = '', name, value, reference }) {
  return message(
    field(1, namespace),
    field(2, name),
    field(3, value),
    ...(reference === undefined ? [] : [field(6, field(1, numberField(2, reference)))]),
  );
}

function xmlNode({ name, attributes = [], children = [] }) {
  return field(1, message(
    field(3, name),
    ...attributes.map(a => field(4, attribute(a))),
    ...children.map(child => field(5, xmlNode(child))),
  ));
}

export function networkConfig(sources, { section = 'base-config' } = {}) {
  const anchors = { name: 'trust-anchors', children: sources.map(src => ({ name: 'certificates', attributes: [{ name: 'src', value: src }] })) };
  const children = [{ name: 'base-config', attributes: [{ name: 'cleartextTrafficPermitted', value: 'false' }], children: section === 'base-config' ? [anchors] : [] }];
  if (section !== 'base-config') children.push({ name: section, children: [anchors] });
  return xmlNode({ name: 'network-security-config', children });
}

const resourceId = index => ((PACKAGE_ID << 24) | (XML_TYPE_ID << 16) | index) >>> 0;

export function fakeBundle({
  resources = { network_security_config: { xml: networkConfig(['system']) } },
  reference = 'network_security_config',
  aliases = {},
} = {}) {
  const names = [...Object.keys(resources), ...Object.keys(aliases)];
  const idOf = name => {
    const index = names.indexOf(name);
    return resourceId(index === -1 ? names.length : index);
  };
  const files = {};
  const entries = names.map((name, index) => {
    const items = name in aliases
      ? [field(1, numberField(2, idOf(aliases[name])))]
      : Object.entries(resources[name]).map(([directory, body]) => {
        const path = `res/${directory}/${name}.xml`;
        if (body !== null) files[`base/${path}`] = body;
        return field(5, field(1, path));
      });
    return field(3, message(
      field(1, numberField(1, index)),
      field(2, name),
      ...items.map(item => field(6, field(2, field(4, item)))),
    ));
  });
  const table = field(2, message(
    field(1, numberField(1, PACKAGE_ID)),
    field(3, message(field(1, numberField(1, XML_TYPE_ID)), field(2, 'xml'), ...entries)),
  ));
  const application = {
    name: 'application',
    attributes: reference === null ? [] : [{ namespace: ANDROID_NS, name: 'networkSecurityConfig', value: `@xml/${reference}`, reference: idOf(reference) }],
  };
  return { [MANIFEST_ENTRY]: xmlNode({ name: 'manifest', children: [application] }), [TABLE_ENTRY]: table, ...files };
}

export function writeAab(python, path, entries = fakeBundle()) {
  const encoded = Object.fromEntries(Object.entries(entries).map(([name, body]) => [name, Buffer.from(body).toString('base64')]));
  const script = [
    'import base64, json, sys, zipfile',
    'with zipfile.ZipFile(sys.argv[1], "w") as bundle:',
    '    for name, body in json.load(sys.stdin).items():',
    '        bundle.writestr(name, base64.b64decode(body))',
  ].join('\n');
  const r = spawnSync(python, ['-c', script, path], { input: JSON.stringify(encoded), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}
