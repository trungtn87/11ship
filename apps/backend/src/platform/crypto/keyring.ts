import { randomBytes } from 'node:crypto';
import { CryptoError } from './crypto-error';
import { deriveSubkeys, MASTER_KEY_BYTES } from './kdf';
import { KeyVersion, RandomBytesFn } from './key-version';

export const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const MAX_KEYRING_SIZE = 16;
const MASTER_BASE64 = /^[A-Za-z0-9+/]{43}=$/;

export interface KeyringEntry {
  readonly id: string;
  readonly master: Buffer;
}

export interface KeyringOptions {
  readonly randomBytes?: RandomBytesFn;
}

export class Keyring {
  readonly activeKeyId: string;
  readonly #versions: ReadonlyMap<string, KeyVersion>;

  constructor(entries: readonly KeyringEntry[], activeKeyId: string, options: KeyringOptions = {}) {
    if (entries.length < 1 || entries.length > MAX_KEYRING_SIZE) {
      throw new CryptoError('invalid_keyring');
    }
    const random = options.randomBytes ?? randomBytes;
    const versions = new Map<string, KeyVersion>();
    for (const entry of entries) {
      if (typeof entry.id !== 'string' || !KEY_ID_PATTERN.test(entry.id)) {
        throw new CryptoError('invalid_key_id');
      }
      if (versions.has(entry.id)) {
        throw new CryptoError('duplicate_key_id');
      }
      if (!Buffer.isBuffer(entry.master) || entry.master.length !== MASTER_KEY_BYTES) {
        throw new CryptoError('invalid_key_material');
      }
      versions.set(entry.id, new KeyVersion(entry.id, deriveSubkeys(entry.master), random));
    }
    if (!versions.has(activeKeyId)) {
      throw new CryptoError('unknown_active_key');
    }
    this.activeKeyId = activeKeyId;
    this.#versions = versions;
    Object.freeze(this);
  }

  active(): KeyVersion {
    const version = this.#versions.get(this.activeKeyId);
    if (version === undefined) {
      throw new CryptoError('unknown_active_key');
    }
    return version;
  }

  version(keyId: string): KeyVersion | undefined {
    return this.#versions.get(keyId);
  }

  has(keyId: string): boolean {
    return this.#versions.has(keyId);
  }

  keyIds(): readonly string[] {
    return [...this.#versions.keys()].sort();
  }
}

export type KeyringConfigIssue = 'CRYPTO_KEYRING' | 'CRYPTO_ACTIVE_KEY_ID';

export type KeyringConfigResult =
  | { readonly ok: true; readonly keyring: Keyring }
  | { readonly ok: false; readonly invalid: readonly KeyringConfigIssue[] };

export function parseKeyringConfig(
  rawKeyring: string,
  activeKeyId: string,
  options: KeyringOptions = {},
): KeyringConfigResult {
  const entries: KeyringEntry[] = [];
  for (const item of rawKeyring.split(',')) {
    const separator = item.indexOf(':');
    if (separator < 1) {
      return { ok: false, invalid: ['CRYPTO_KEYRING'] };
    }
    const id = item.slice(0, separator);
    const encoded = item.slice(separator + 1);
    if (!MASTER_BASE64.test(encoded)) {
      return { ok: false, invalid: ['CRYPTO_KEYRING'] };
    }
    const master = Buffer.from(encoded, 'base64');
    if (master.length !== MASTER_KEY_BYTES || master.toString('base64') !== encoded) {
      return { ok: false, invalid: ['CRYPTO_KEYRING'] };
    }
    entries.push({ id, master });
  }

  try {
    return { ok: true, keyring: new Keyring(entries, activeKeyId, options) };
  } catch (error) {
    if (error instanceof CryptoError && error.reason === 'unknown_active_key') {
      return { ok: false, invalid: ['CRYPTO_ACTIVE_KEY_ID'] };
    }
    return { ok: false, invalid: ['CRYPTO_KEYRING'] };
  }
}
