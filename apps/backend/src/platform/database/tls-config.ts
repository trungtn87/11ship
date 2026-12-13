import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';

export type TlsEnvSource = Readonly<Record<string, string | undefined>>;

export interface DatabaseTls {
  readonly ca: string;
  readonly rejectUnauthorized: true;
}

export type DatabaseTlsResult =
  | { ok: true; tls: DatabaseTls | undefined }
  | { ok: false; invalid: readonly string[] };

export interface ResolveDatabaseTlsInput {
  readonly env: TlsEnvSource;
  readonly required: boolean;
  readonly databaseUrl: string | undefined;
  readonly readFile?: (path: string) => string;
}

export const DB_SSL_CA = 'DB_SSL_CA';
export const DB_SSL_CA_FILE = 'DB_SSL_CA_FILE';

const MAX_CA_BYTES = 64 * 1024;
const MAX_CA_CERTIFICATES = 10;
const MAX_PATH_LENGTH = 4096;
const CERTIFICATE_BLOCK = /-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+?-----END CERTIFICATE-----/g;

function defaultReadFile(path: string): string {
  return readFileSync(path, { encoding: 'utf8' });
}

function normalizeInlinePem(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.includes('\n') ? trimmed : trimmed.replace(/\\n/g, '\n');
}

export function parseCaBundle(
  pem: string,
): { ca: string; certificateCount: number } | undefined {
  if (pem.length === 0 || pem.length > MAX_CA_BYTES || pem.includes('\0')) {
    return undefined;
  }
  const text = pem.replace(/\r\n?/g, '\n');
  if (/PRIVATE KEY/.test(text)) {
    return undefined;
  }
  const blocks = text.match(CERTIFICATE_BLOCK) ?? [];
  if (blocks.length === 0 || blocks.length > MAX_CA_CERTIFICATES) {
    return undefined;
  }
  if (text.replace(CERTIFICATE_BLOCK, '').trim() !== '') {
    return undefined;
  }
  const normalized: string[] = [];
  for (const block of blocks) {
    try {
      new X509Certificate(block);
    } catch {
      return undefined;
    }
    normalized.push(block.trim());
  }
  return { ca: `${normalized.join('\n')}\n`, certificateCount: normalized.length };
}

export function databaseUrlHasQuery(databaseUrl: string): boolean {
  try {
    const url = new URL(databaseUrl);
    return url.search.length > 0;
  } catch {
    return true;
  }
}

function loadCaText(
  env: TlsEnvSource,
  readFile: (path: string) => string,
): { ok: true; text: string; source: 'env' | 'file' } | { ok: false; invalid: readonly string[] } | undefined {
  const inline = env[DB_SSL_CA];
  const file = env[DB_SSL_CA_FILE];
  if (inline === undefined && file === undefined) {
    return undefined;
  }
  if (inline !== undefined && file !== undefined) {
    return { ok: false, invalid: [DB_SSL_CA, DB_SSL_CA_FILE] };
  }
  if (inline !== undefined) {
    return { ok: true, text: normalizeInlinePem(inline), source: 'env' };
  }
  const path = file as string;
  if (path.length === 0 || path.length > MAX_PATH_LENGTH || path.includes('\0')) {
    return { ok: false, invalid: [DB_SSL_CA_FILE] };
  }
  try {
    return { ok: true, text: readFile(path), source: 'file' };
  } catch {
    return { ok: false, invalid: [DB_SSL_CA_FILE] };
  }
}

export function resolveDatabaseTls(input: ResolveDatabaseTlsInput): DatabaseTlsResult {
  const { env, required, databaseUrl } = input;
  const readFile = input.readFile ?? defaultReadFile;
  const invalid: string[] = [];

  if (required && env.NODE_TLS_REJECT_UNAUTHORIZED?.trim() === '0') {
    invalid.push('NODE_TLS_REJECT_UNAUTHORIZED');
  }

  const loaded = loadCaText(env, readFile);
  if (loaded === undefined) {
    if (required) {
      invalid.push(DB_SSL_CA, DB_SSL_CA_FILE);
    }
    return invalid.length > 0 ? { ok: false, invalid } : { ok: true, tls: undefined };
  }
  if (!loaded.ok) {
    return { ok: false, invalid: [...invalid, ...loaded.invalid] };
  }

  const parsed = parseCaBundle(loaded.text);
  if (parsed === undefined) {
    invalid.push(loaded.source === 'env' ? DB_SSL_CA : DB_SSL_CA_FILE);
  }
  if (databaseUrl !== undefined && databaseUrlHasQuery(databaseUrl)) {
    invalid.push('DATABASE_URL');
  }
  if (invalid.length > 0 || parsed === undefined) {
    return { ok: false, invalid };
  }
  return {
    ok: true,
    tls: { ca: parsed.ca, rejectUnauthorized: true },
  };
}
