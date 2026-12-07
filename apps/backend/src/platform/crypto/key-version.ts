import { createCipheriv, createDecipheriv, createHmac, timingSafeEqual } from 'node:crypto';
import { LOGICAL_REQUEST_POLICY, REPLAY_PAYLOAD_POLICY } from '../shared/json/json-policy';
import { JsonValue, validateJson } from '../shared/json/safe-json';
import { CryptoError } from './crypto-error';
import { DerivedSubkeys } from './kdf';
import { buildReplayAad, ReplayAadFields } from './replay-aad';

export type RandomBytesFn = (size: number) => Buffer;

export const IV_BYTES = 12;
export const TAG_BYTES = 16;
const FINGERPRINT_HEX = /^[0-9a-f]{64}$/;

export interface ReplayEnvelope {
  readonly iv: Buffer;
  readonly tag: Buffer;
  readonly ciphertext: Buffer;
}

export function fingerprintsEqual(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') {
    return false;
  }
  if (!FINGERPRINT_HEX.test(a) || !FINGERPRINT_HEX.test(b)) {
    return false;
  }
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

export type AdminCsrfType = 'PREAUTH' | 'SESSION' | 'ACTIVATION';

export interface AdminTotpBinding {
  readonly userId: string;
  readonly factorId: string;
  readonly factorVersion: number;
}

export class KeyVersion {
  readonly id: string;
  readonly #hmacKey: Buffer;
  readonly #encryptionKey: Buffer;
  readonly #adminPasswordBindingKey: Buffer;
  readonly #adminCsrfKey: Buffer;
  readonly #adminTotpKey: Buffer;
  readonly #adminOperationKey: Buffer;
  readonly #adminActivationOtpKey: Buffer;
  readonly #smsPayloadKey: Buffer;
  readonly #opsSecretKey: Buffer;
  readonly #random: RandomBytesFn;

  constructor(id: string, subkeys: DerivedSubkeys, random: RandomBytesFn) {
    this.id = id;
    this.#hmacKey = subkeys.requestHmac;
    this.#encryptionKey = subkeys.replayEncryption;
    this.#adminPasswordBindingKey = subkeys.adminPasswordBinding;
    this.#adminCsrfKey = subkeys.adminCsrf;
    this.#adminTotpKey = subkeys.adminTotpEncryption;
    this.#adminOperationKey = subkeys.adminOperation;
    this.#adminActivationOtpKey = subkeys.adminActivationOtp;
    this.#smsPayloadKey = subkeys.smsPayload;
    this.#opsSecretKey = subkeys.opsSecret;
    this.#random = random;
    Object.freeze(this);
  }

  fingerprint(logicalRequest: unknown): string {
    const { canonical } = validateJson(logicalRequest, LOGICAL_REQUEST_POLICY);
    return createHmac('sha256', this.#hmacKey).update(canonical, 'utf8').digest('hex');
  }

  encryptReplay(fields: ReplayAadFields, payload: unknown): ReplayEnvelope {
    const aad = buildReplayAad(this.id, fields);
    const plaintext = Buffer.from(validateJson(payload, REPLAY_PAYLOAD_POLICY).canonical, 'utf8');

    let iv: Buffer;
    try {
      iv = this.#random(IV_BYTES);
    } catch {
      throw new CryptoError('rng_failure');
    }
    if (!Buffer.isBuffer(iv) || iv.length !== IV_BYTES) {
      throw new CryptoError('rng_failure');
    }

    try {
      const cipher = createCipheriv('aes-256-gcm', this.#encryptionKey, iv, {
        authTagLength: TAG_BYTES,
      });
      cipher.setAAD(aad);
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      const tag = cipher.getAuthTag();
      if (tag.length !== TAG_BYTES) {
        throw new CryptoError('invalid_envelope');
      }
      return { iv: Buffer.from(iv), tag, ciphertext };
    } catch (error) {
      if (error instanceof CryptoError) {
        throw error;
      }
      throw new CryptoError('invalid_input');
    }
  }

  decryptReplay(fields: ReplayAadFields, envelope: ReplayEnvelope): JsonValue {
    const { iv, tag, ciphertext } = envelope;
    if (
      !Buffer.isBuffer(iv) ||
      iv.length !== IV_BYTES ||
      !Buffer.isBuffer(tag) ||
      tag.length !== TAG_BYTES ||
      !Buffer.isBuffer(ciphertext) ||
      ciphertext.length > REPLAY_PAYLOAD_POLICY.maxBytes
    ) {
      throw new CryptoError('invalid_envelope');
    }
    const aad = buildReplayAad(this.id, fields);

    let plaintext: Buffer;
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.#encryptionKey, iv, {
        authTagLength: TAG_BYTES,
      });
      decipher.setAAD(aad);
      decipher.setAuthTag(tag);
      const chunk = decipher.update(ciphertext);
      plaintext = Buffer.concat([chunk, decipher.final()]);
    } catch {
      throw new CryptoError('authentication_failed');
    }

    try {
      return JSON.parse(plaintext.toString('utf8')) as JsonValue;
    } catch {
      throw new CryptoError('invalid_envelope');
    }
  }

  adminPasswordBinding(userId: string, passwordHash: string): string {
    if (typeof userId !== 'string' || typeof passwordHash !== 'string') {
      throw new CryptoError('invalid_input');
    }
    return createHmac('sha256', this.#adminPasswordBindingKey)
      .update(JSON.stringify(['admin-password-binding.v1', userId, passwordHash]), 'utf8')
      .digest('hex');
  }

  adminCsrfToken(credentialType: AdminCsrfType, credentialId: string, nonce: Buffer): string {
    if (
      (credentialType !== 'PREAUTH' && credentialType !== 'SESSION' && credentialType !== 'ACTIVATION') ||
      typeof credentialId !== 'string' ||
      !Buffer.isBuffer(nonce) ||
      nonce.length !== 32
    ) {
      throw new CryptoError('invalid_input');
    }
    return createHmac('sha256', this.#adminCsrfKey)
      .update(JSON.stringify(['admin-csrf.v1', credentialType, credentialId, nonce.toString('base64url')]), 'utf8')
      .digest('base64url');
  }

  sealAdminTotpSecret(binding: AdminTotpBinding, secret: Buffer): ReplayEnvelope {
    const aad = this.#adminTotpAad(binding);
    let iv: Buffer;
    try {
      iv = this.#random(IV_BYTES);
    } catch {
      throw new CryptoError('rng_failure');
    }
    if (!Buffer.isBuffer(iv) || iv.length !== IV_BYTES || !Buffer.isBuffer(secret) || secret.length < 1) {
      throw new CryptoError('rng_failure');
    }
    try {
      const cipher = createCipheriv('aes-256-gcm', this.#adminTotpKey, iv, { authTagLength: TAG_BYTES });
      cipher.setAAD(aad);
      const ciphertext = Buffer.concat([cipher.update(secret), cipher.final()]);
      return { iv: Buffer.from(iv), tag: cipher.getAuthTag(), ciphertext };
    } catch {
      throw new CryptoError('invalid_input');
    }
  }

  openAdminTotpSecret(binding: AdminTotpBinding, envelope: ReplayEnvelope): Buffer {
    const { iv, tag, ciphertext } = envelope;
    if (
      !Buffer.isBuffer(iv) ||
      iv.length !== IV_BYTES ||
      !Buffer.isBuffer(tag) ||
      tag.length !== TAG_BYTES ||
      !Buffer.isBuffer(ciphertext) ||
      ciphertext.length < 1 ||
      ciphertext.length > 256
    ) {
      throw new CryptoError('invalid_envelope');
    }
    const aad = this.#adminTotpAad(binding);
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.#adminTotpKey, iv, { authTagLength: TAG_BYTES });
      decipher.setAAD(aad);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch {
      throw new CryptoError('authentication_failed');
    }
  }

  adminOperationFingerprint(action: string, canonicalPayload: unknown): string {
    if (typeof action !== 'string' || action.length === 0) {
      throw new CryptoError('invalid_input');
    }
    let canonical: string;
    try {
      canonical = validateJson(['admin-operation.v1', action, canonicalPayload], LOGICAL_REQUEST_POLICY).canonical;
    } catch {
      throw new CryptoError('invalid_input');
    }
    return createHmac('sha256', this.#adminOperationKey).update(canonical, 'utf8').digest('hex');
  }

  adminActivationOtpDigest(challengeId: string, phoneNormalized: string, otp: string): string {
    if (typeof challengeId !== 'string' || typeof phoneNormalized !== 'string' || typeof otp !== 'string') {
      throw new CryptoError('invalid_input');
    }
    return createHmac('sha256', this.#adminActivationOtpKey)
      .update(JSON.stringify(['11ship.admin-activation.otp.v1', challengeId, phoneNormalized, 'ADMIN_ACTIVATION', otp]), 'utf8')
      .digest('hex');
  }

  sealSmsPayload(jobId: string, plaintext: Buffer): ReplayEnvelope {
    let iv: Buffer;
    try {
      iv = this.#random(IV_BYTES);
    } catch {
      throw new CryptoError('rng_failure');
    }
    if (!Buffer.isBuffer(iv) || iv.length !== IV_BYTES || !Buffer.isBuffer(plaintext) || plaintext.length < 1 || plaintext.length > 512) {
      throw new CryptoError('invalid_input');
    }
    try {
      const cipher = createCipheriv('aes-256-gcm', this.#smsPayloadKey, iv, { authTagLength: TAG_BYTES });
      cipher.setAAD(this.#smsPayloadAad(jobId));
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      return { iv: Buffer.from(iv), tag: cipher.getAuthTag(), ciphertext };
    } catch {
      throw new CryptoError('invalid_input');
    }
  }

  openSmsPayload(jobId: string, envelope: ReplayEnvelope): Buffer {
    const { iv, tag, ciphertext } = envelope;
    if (
      !Buffer.isBuffer(iv) ||
      iv.length !== IV_BYTES ||
      !Buffer.isBuffer(tag) ||
      tag.length !== TAG_BYTES ||
      !Buffer.isBuffer(ciphertext) ||
      ciphertext.length < 1 ||
      ciphertext.length > 512
    ) {
      throw new CryptoError('invalid_envelope');
    }
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.#smsPayloadKey, iv, { authTagLength: TAG_BYTES });
      decipher.setAAD(this.#smsPayloadAad(jobId));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch {
      throw new CryptoError('authentication_failed');
    }
  }

  sealOpsSecret(label: string, plaintext: Buffer): ReplayEnvelope {
    let iv: Buffer;
    try {
      iv = this.#random(IV_BYTES);
    } catch {
      throw new CryptoError('rng_failure');
    }
    if (!Buffer.isBuffer(iv) || iv.length !== IV_BYTES || !Buffer.isBuffer(plaintext) || plaintext.length < 1 || plaintext.length > 512) {
      throw new CryptoError('invalid_input');
    }
    try {
      const cipher = createCipheriv('aes-256-gcm', this.#opsSecretKey, iv, { authTagLength: TAG_BYTES });
      cipher.setAAD(this.#opsSecretAad(label));
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      return { iv: Buffer.from(iv), tag: cipher.getAuthTag(), ciphertext };
    } catch {
      throw new CryptoError('invalid_input');
    }
  }

  openOpsSecret(label: string, envelope: ReplayEnvelope): Buffer {
    const { iv, tag, ciphertext } = envelope;
    if (!Buffer.isBuffer(iv) || iv.length !== IV_BYTES || !Buffer.isBuffer(tag) || tag.length !== TAG_BYTES || !Buffer.isBuffer(ciphertext) || ciphertext.length < 1 || ciphertext.length > 512) {
      throw new CryptoError('invalid_envelope');
    }
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.#opsSecretKey, iv, { authTagLength: TAG_BYTES });
      decipher.setAAD(this.#opsSecretAad(label));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch {
      throw new CryptoError('authentication_failed');
    }
  }

  #opsSecretAad(label: string): Buffer {
    if (typeof label !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(label)) {
      throw new CryptoError('invalid_input');
    }
    return Buffer.from(JSON.stringify(['11ship.ops-secret.v1', this.id, label]), 'utf8');
  }

  #smsPayloadAad(jobId: string): Buffer {
    if (typeof jobId !== 'string' || jobId.length === 0 || jobId.length > 64) {
      throw new CryptoError('invalid_input');
    }
    return Buffer.from(JSON.stringify(['11ship.sms-payload.v1', this.id, jobId]), 'utf8');
  }

  #adminTotpAad(binding: AdminTotpBinding): Buffer {
    if (
      typeof binding.userId !== 'string' ||
      typeof binding.factorId !== 'string' ||
      !Number.isSafeInteger(binding.factorVersion) ||
      binding.factorVersion < 1
    ) {
      throw new CryptoError('invalid_input');
    }
    return Buffer.from(
      JSON.stringify(['admin-totp.v1', this.id, binding.userId, binding.factorId, String(binding.factorVersion)]),
      'utf8',
    );
  }
}
