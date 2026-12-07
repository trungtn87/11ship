import { X509Certificate } from 'node:crypto';
import { statSync, readFileSync } from 'node:fs';
import { ClientApp } from '../client-auth/client-auth-constants';
import { ClientDeviceConfig, ClientDeviceSigner, parseRevocationSnapshot, RevocationSnapshot } from '../../platform/config/client-device-config';

export const CLIENT_DEVICE_TRUST = Symbol('CLIENT_DEVICE_TRUST');

export interface ClientDeviceTrust {
  readonly environment: string;
  readonly signers: Readonly<Record<ClientApp, ClientDeviceSigner>>;
  readonly roots: readonly X509Certificate[];
  revocation(): Promise<RevocationSnapshot>;
  nowMs(): number;
}

export function trustFromConfig(config: ClientDeviceConfig): ClientDeviceTrust {
  const roots = config.attestationRoots.map((pem) => new X509Certificate(pem));
  let cached: { mtimeMs: number; snapshot: RevocationSnapshot } | undefined;
  return {
    environment: config.environment,
    signers: config.signers,
    roots,
    nowMs: () => Date.now(),
    revocation: () => {
      const mtimeMs = statSync(config.revocationFile).mtimeMs;
      if (cached === undefined || cached.mtimeMs !== mtimeMs) {
        const snapshot = parseRevocationSnapshot(JSON.parse(readFileSync(config.revocationFile, 'utf8')));
        if (snapshot === undefined) {
          return Promise.reject(new Error('invalid revocation snapshot'));
        }
        cached = { mtimeMs, snapshot };
      }
      return Promise.resolve(cached.snapshot);
    },
  };
}
