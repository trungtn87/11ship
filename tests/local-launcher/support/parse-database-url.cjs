'use strict';

const { createRequire } = require('node:module');
const path = require('node:path');

const repo = process.env.T_REPO || path.resolve(__dirname, '..', '..', '..');
function loadParser() {
  const bases = [path.join(repo, 'package.json'), path.join(repo, 'apps', 'backend', 'package.json')];
  for (const base of bases) {
    const fromBase = createRequire(base);
    try {
      return fromBase('pg-connection-string').parse;
    } catch {
    }
    try {
      return createRequire(fromBase.resolve('pg'))('pg-connection-string').parse;
    } catch {
    }
  }
  return null;
}

const parse = loadParser();
if (typeof parse !== 'function') {
  process.stdout.write('MISSING');
  process.exit(0);
}

const c = parse(process.env.T_URL ?? '');
const ok =
  c.password === process.env.T_PASSWORD &&
  c.user === 'ship11_test' &&
  c.database === 'ship11_test' &&
  c.host === '127.0.0.1' &&
  String(c.port) === '5433';
process.stdout.write(ok ? 'OK' : 'MISMATCH');
