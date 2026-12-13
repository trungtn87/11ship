import { Injectable } from '@nestjs/common';
import { TechnicalError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { ConsentClientApp } from './auth-constants';

export interface CustomerEligibility {
  readonly accountOrigin: string;
  readonly phoneVerified: boolean;
  readonly hasAdminMembership: boolean;
}

interface RawEligibility {
  account_origin: string;
  phone_verified: boolean;
  has_admin_membership: boolean;
}

export interface CustomerProfileRow {
  readonly fullName: string | null;
  readonly version: number;
}

interface RawProfile {
  full_name: string | null;
  version: string;
}

function profileOf(row: RawProfile): CustomerProfileRow {
  const version = Number(row.version);
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new TechnicalError('internal', 'Database returned an unexpected profile version');
  }
  return { fullName: row.full_name, version };
}

export interface ConsentRecord {
  readonly consentId: string;
  readonly userId: string;
  readonly termsVersion: string;
  readonly privacyVersion: string;
  readonly clientApp: ConsentClientApp;
}

@Injectable()
export class CustomerProfileRepository {
  async lockEligibility(context: TransactionContext, userId: string): Promise<CustomerEligibility | undefined> {
    const result = await context.query<RawEligibility>(
      `SELECT u.account_origin,
              (u.phone_verified_at IS NOT NULL) AS phone_verified,
              EXISTS (SELECT 1 FROM app.admin_memberships m WHERE m.user_id = u.user_id) AS has_admin_membership
         FROM app.users u
        WHERE u.user_id = $1::uuid
          FOR UPDATE OF u`,
      [userId],
    );
    const row = result.rows[0];
    if (row === undefined) {
      return undefined;
    }
    return {
      accountOrigin: row.account_origin,
      phoneVerified: row.phone_verified,
      hasAdminMembership: row.has_admin_membership,
    };
  }

  async readEligibility(context: TransactionContext, userId: string): Promise<CustomerEligibility | undefined> {
    const result = await context.query<RawEligibility>(
      `SELECT u.account_origin,
              (u.phone_verified_at IS NOT NULL) AS phone_verified,
              EXISTS (SELECT 1 FROM app.admin_memberships m WHERE m.user_id = u.user_id) AS has_admin_membership
         FROM app.users u
        WHERE u.user_id = $1::uuid`,
      [userId],
    );
    const row = result.rows[0];
    if (row === undefined) {
      return undefined;
    }
    return {
      accountOrigin: row.account_origin,
      phoneVerified: row.phone_verified,
      hasAdminMembership: row.has_admin_membership,
    };
  }

  async insertProfileIfAbsent(context: TransactionContext, userId: string, initialFullName?: string): Promise<boolean> {
    const result = await context.query(
      `INSERT INTO app.customer_profiles (user_id, full_name) VALUES ($1::uuid, $2::varchar)
       ON CONFLICT (user_id) DO NOTHING`,
      [userId, initialFullName ?? null],
    );
    return result.rowCount === 1;
  }

  async findProfile(context: TransactionContext, userId: string): Promise<CustomerProfileRow | undefined> {
    const result = await context.query<{ full_name: string | null; version: string }>(
      `SELECT full_name, version::text AS version FROM app.customer_profiles WHERE user_id = $1::uuid`,
      [userId],
    );
    const row = result.rows[0];
    if (row === undefined) {
      return undefined;
    }
    const version = Number(row.version);
    if (!Number.isSafeInteger(version) || version < 1) {
      throw new TechnicalError('internal', 'Database returned an unexpected profile version');
    }
    return { fullName: row.full_name, version };
  }

  async lockProfile(context: TransactionContext, userId: string): Promise<CustomerProfileRow | undefined> {
    const result = await context.query<RawProfile>(
      `SELECT full_name, version::text AS version
         FROM app.customer_profiles
        WHERE user_id = $1::uuid
          FOR UPDATE`,
      [userId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : profileOf(row);
  }

  async updateFullName(
    context: TransactionContext,
    userId: string,
    fullName: string,
    expectedVersion: number,
  ): Promise<CustomerProfileRow | undefined> {
    const result = await context.query<RawProfile>(
      `UPDATE app.customer_profiles
          SET full_name = $2::varchar,
              version = version + 1,
              updated_at = GREATEST(created_at, clock_timestamp())
        WHERE user_id = $1::uuid
          AND version = $3::bigint
        RETURNING full_name, version::text AS version`,
      [userId, fullName, expectedVersion],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : profileOf(row);
  }

  async insertConsentIfAbsent(context: TransactionContext, input: ConsentRecord): Promise<boolean> {
    const result = await context.query(
      `INSERT INTO app.user_consents (id, user_id, terms_version, privacy_version, accepted_at, client_app)
       VALUES ($1::uuid, $2::uuid, $3, $4, transaction_timestamp(), $5)
       ON CONFLICT (user_id, terms_version, privacy_version) DO NOTHING`,
      [input.consentId, input.userId, input.termsVersion, input.privacyVersion, input.clientApp],
    );
    return result.rowCount === 1;
  }
}
