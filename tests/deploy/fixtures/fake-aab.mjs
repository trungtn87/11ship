import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

export const NETWORK_CONFIG_ENTRY = 'base/res/xml/network_security_config.xml';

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

function xmlNode({ name, attributes = {}, children = [] }) {
  return field(1, Buffer.concat([
    field(3, name),
    ...Object.entries(attributes).map(([key, value]) => field(4, Buffer.concat([field(2, key), field(3, value)]))),
    ...children.map(child => field(5, xmlNode(child))),
  ]));
}

export function networkConfig(sources, { section = 'base-config' } = {}) {
  const anchors = { name: 'trust-anchors', children: sources.map(src => ({ name: 'certificates', attributes: { src } })) };
  const children = [{ name: 'base-config', attributes: { cleartextTrafficPermitted: 'false' }, children: section === 'base-config' ? [anchors] : [] }];
  if (section !== 'base-config') children.push({ name: section, children: [anchors] });
  return xmlNode({ name: 'network-security-config', children });
}

export function writeAab(python, path, entries = { [NETWORK_CONFIG_ENTRY]: networkConfig(['system']) }) {
  const encoded = Object.fromEntries(Object.entries(entries).map(([name, body]) => [name, Buffer.from(body).toString('base64')]));
  const script = [
    'import base64, json, sys, zipfile',
    'with zipfile.ZipFile(sys.argv[1], "w") as bundle:',
    '    bundle.writestr("base/manifest/AndroidManifest.xml", b"")',
    '    for name, body in json.load(sys.stdin).items():',
    '        bundle.writestr(name, base64.b64decode(body))',
  ].join('\n');
  const r = spawnSync(python, ['-c', script, path], { input: JSON.stringify(encoded), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}
