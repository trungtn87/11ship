#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function createLocalCertificate(directory, days = 30) {
  mkdirSync(directory, { recursive: true });
  const key = join(directory, 'key.pem');
  const cert = join(directory, 'cert.pem');
  execFileSync(
    'openssl',
    [
      'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
      '-keyout', key, '-out', cert, '-days', String(days),
      '-subj', '/CN=localhost',
      '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
      '-addext', 'extendedKeyUsage=serverAuth',
    ],
    { stdio: 'pipe' },
  );
  chmodSync(key, 0o600);
  return { key, cert };
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const directory = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..', '.local', 'admin-web-tls');
  const days = process.argv[3] === undefined ? 30 : Number(process.argv[3]);
  const { cert } = createLocalCertificate(directory, days);
  console.log(`certificate written to ${cert} (self-signed, localhost + 127.0.0.1, ${String(days)} days)`);
}
