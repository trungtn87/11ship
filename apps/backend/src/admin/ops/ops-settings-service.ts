import { Inject, Injectable } from '@nestjs/common';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { APP_CONFIG, AppConfig } from '../../platform/config/app-config';
import { DEFAULT_OPS_CONFIG, OpsConfig } from '../../platform/config/ops-config';
import { CryptoError } from '../../platform/crypto/crypto-error';
import { Keyring } from '../../platform/crypto/keyring';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { DISCORD_WEBHOOK_HOSTS } from './ops-constants';
import { OpsRepository, OpsConfigRow, SealedWebhook } from './ops-repository';
import { OpsSettings, resolveSettings } from './ops-settings';

const WEBHOOK_LABEL = 'discord-webhook';

export interface OpsEffective {
  readonly row: OpsConfigRow;
  readonly settings: OpsSettings;
  readonly discordEnabled: boolean;
  readonly discordMinSeverity: 'WARNING' | 'CRITICAL';
  readonly webhookConfigured: boolean;
}

export function isValidDiscordWebhook(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length < 40 || raw.length > 220) {
    return false;
  }
  try {
    const url = new URL(raw);
    return (
      url.protocol === 'https:' &&
      DISCORD_WEBHOOK_HOSTS.includes(url.hostname) &&
      url.port === '' &&
      url.username === '' &&
      url.password === '' &&
      url.search === '' &&
      url.hash === '' &&
      /^\/api\/(?:v\d+\/)?webhooks\/\d{5,25}\/[A-Za-z0-9_-]{20,100}$/.test(url.pathname)
    );
  } catch {
    return false;
  }
}

@Injectable()
export class OpsSettingsService {
  readonly #keyring: Keyring | undefined;
  readonly #config: OpsConfig;

  constructor(
    private readonly repo: OpsRepository,
    @Inject(APP_CONFIG) appConfig: AppConfig,
  ) {
    this.#keyring = appConfig.crypto;
    this.#config = appConfig.ops ?? DEFAULT_OPS_CONFIG;
  }

  get config(): OpsConfig {
    return this.#config;
  }

  async load(context: TransactionContext, lock = false): Promise<OpsEffective> {
    const row = await this.repo.readConfig(context, lock);
    return {
      row,
      settings: resolveSettings(row.overrides),
      discordEnabled: row.discordEnabled,
      discordMinSeverity: row.discordMinSeverity,
      webhookConfigured: row.webhook !== null,
    };
  }

  seal(url: string): SealedWebhook {
    if (!isValidDiscordWebhook(url)) {
      throw new AppError('OPS_WEBHOOK_INVALID');
    }
    if (this.#keyring === undefined) {
      throw new AppError('OPS_SECRET_UNAVAILABLE');
    }
    const version = this.#keyring.active();
    const plaintext = Buffer.from(url, 'utf8');
    try {
      const sealed = version.sealOpsSecret(WEBHOOK_LABEL, plaintext);
      return { ...sealed, keyId: version.id };
    } catch (error) {
      throw error instanceof CryptoError ? new TechnicalError('internal', 'Webhook could not be sealed') : error;
    } finally {
      plaintext.fill(0);
    }
  }

  webhookUrl(row: OpsConfigRow): string | undefined {
    if (row.webhook === null || this.#keyring === undefined) {
      return undefined;
    }
    const version = this.#keyring.version(row.webhook.keyId);
    if (version === undefined) {
      return undefined;
    }
    try {
      const url = version.openOpsSecret(WEBHOOK_LABEL, row.webhook).toString('utf8');
      return isValidDiscordWebhook(url) ? url : undefined;
    } catch {
      return undefined;
    }
  }
}
