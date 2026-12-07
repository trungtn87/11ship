import { Injectable } from '@nestjs/common';
import { TechnicalError } from '../../platform/common/app-errors';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { AddressLabel } from './customers-constants';
import { AddressFields } from './customers-validation';

export interface CustomerRow {
  readonly customerId: string;
  readonly userId: string;
  readonly accountPhone: string;
  readonly fullName: string | null;
  readonly createdAt: string;
}

export interface AddressRow {
  readonly id: string;
  readonly customerId: string;
  readonly label: AddressLabel;
  readonly displayName: string | null;
  readonly recipientName: string | null;
  readonly contactPhone: string;
  readonly addressDescription: string;
  readonly latitude: number | null;
  readonly longitude: number | null;
  readonly deliveryNote: string | null;
  readonly isDefault: boolean;
  readonly isPickupDefault: boolean;
  readonly isDeliveryDefault: boolean;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface RawAddress {
  id: string;
  customer_id: string;
  label: AddressLabel;
  display_name: string | null;
  recipient_name: string | null;
  contact_phone: string;
  address_description: string;
  latitude: number | null;
  longitude: number | null;
  delivery_note: string | null;
  is_default: boolean;
  is_pickup_default: boolean;
  is_delivery_default: boolean;
  version: string;
  created_at: string;
  updated_at: string;
}

const ISO = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const ADDRESS_COLUMNS = `id::text AS id, customer_id::text AS customer_id, label, display_name, recipient_name, contact_phone, address_description,
       latitude, longitude, delivery_note, is_default, is_pickup_default, is_delivery_default, version::text AS version,
       to_char(created_at AT TIME ZONE 'UTC', ${ISO}) AS created_at,
       to_char(updated_at AT TIME ZONE 'UTC', ${ISO}) AS updated_at`;

function addressOf(row: RawAddress): AddressRow {
  const version = Number(row.version);
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new TechnicalError('internal', 'Database returned an unexpected address version');
  }
  return {
    id: row.id,
    customerId: row.customer_id,
    label: row.label,
    displayName: row.display_name,
    recipientName: row.recipient_name,
    contactPhone: row.contact_phone,
    addressDescription: row.address_description,
    latitude: row.latitude,
    longitude: row.longitude,
    deliveryNote: row.delivery_note,
    isDefault: row.is_default,
    isPickupDefault: row.is_pickup_default,
    isDeliveryDefault: row.is_delivery_default,
    version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

@Injectable()
export class CustomersRepository {
  async findCustomer(context: TransactionContext, userId: string): Promise<CustomerRow | undefined> {
    const result = await context.query<{
      customer_id: string;
      user_id: string;
      account_phone: string;
      full_name: string | null;
      created_at: string;
    }>(
      `SELECT c.id::text AS customer_id, c.user_id::text AS user_id, u.phone_normalized AS account_phone, p.full_name,
              to_char(c.created_at AT TIME ZONE 'UTC', ${ISO}) AS created_at
         FROM app.customers c
         JOIN app.users u ON u.user_id = c.user_id
         LEFT JOIN app.customer_profiles p ON p.user_id = c.user_id
        WHERE c.user_id = $1::uuid`,
      [userId],
    );
    const row = result.rows[0];
    if (row === undefined) {
      return undefined;
    }
    return { customerId: row.customer_id, userId: row.user_id, accountPhone: row.account_phone, fullName: row.full_name, createdAt: row.created_at };
  }

  async insertCustomerIfAbsent(context: TransactionContext, customerId: string, userId: string): Promise<boolean> {
    const result = await context.query(
      `INSERT INTO app.customers (id, user_id) VALUES ($1::uuid, $2::uuid) ON CONFLICT (user_id) DO NOTHING`,
      [customerId, userId],
    );
    return result.rowCount === 1;
  }

  async lockCustomer(context: TransactionContext, userId: string): Promise<string | undefined> {
    const result = await context.query<{ id: string }>(`SELECT id::text AS id FROM app.customers WHERE user_id = $1::uuid FOR UPDATE`, [userId]);
    return result.rows[0]?.id;
  }

  async findActiveAddressOfUser(context: TransactionContext, userId: string, addressId: string): Promise<AddressRow | undefined> {
    const result = await context.query<RawAddress>(
      `SELECT ${ADDRESS_COLUMNS}
         FROM app.customer_addresses
        WHERE id = $2::uuid AND is_active AND customer_id = (SELECT id FROM app.customers WHERE user_id = $1::uuid)`,
      [userId, addressId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : addressOf(row);
  }

  async lockActiveAddressOfUserShared(context: TransactionContext, userId: string, addressId: string): Promise<AddressRow | undefined> {
    const result = await context.query<RawAddress>(
      `SELECT ${ADDRESS_COLUMNS}
         FROM app.customer_addresses
        WHERE id = $2::uuid AND is_active AND customer_id = (SELECT id FROM app.customers WHERE user_id = $1::uuid)
          FOR SHARE`,
      [userId, addressId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : addressOf(row);
  }

  async listActive(context: TransactionContext, customerId: string): Promise<AddressRow[]> {
    const result = await context.query<RawAddress>(
      `SELECT ${ADDRESS_COLUMNS}
         FROM app.customer_addresses
        WHERE customer_id = $1::uuid AND is_active
        ORDER BY is_delivery_default DESC, is_pickup_default DESC, updated_at DESC, id`,
      [customerId],
    );
    return result.rows.map(addressOf);
  }

  async countActive(context: TransactionContext, customerId: string): Promise<number> {
    const result = await context.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM app.customer_addresses WHERE customer_id = $1::uuid AND is_active`,
      [customerId],
    );
    return Number(result.rows[0]?.n ?? '0');
  }

  async lockActiveAddress(context: TransactionContext, customerId: string, addressId: string): Promise<AddressRow | undefined> {
    const result = await context.query<RawAddress>(
      `SELECT ${ADDRESS_COLUMNS}
         FROM app.customer_addresses
        WHERE id = $1::uuid AND customer_id = $2::uuid AND is_active
          FOR UPDATE`,
      [addressId, customerId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : addressOf(row);
  }

  async insertAddress(
    context: TransactionContext,
    addressId: string,
    customerId: string,
    fields: AddressFields,
    pickupDefault: boolean,
    deliveryDefault: boolean,
  ): Promise<AddressRow> {
    const result = await context.query<RawAddress>(
      `INSERT INTO app.customer_addresses
         (id, customer_id, label, display_name, recipient_name, contact_phone, address_description, latitude, longitude, delivery_note,
          is_default, is_pickup_default, is_delivery_default)
       VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8::float8, $9::float8, $10, $11::boolean, $12::boolean, $11::boolean)
       RETURNING ${ADDRESS_COLUMNS}`,
      [
        addressId,
        customerId,
        fields.label,
        fields.displayName,
        fields.recipientName,
        fields.contactPhone,
        fields.addressDescription,
        fields.latitude,
        fields.longitude,
        fields.deliveryNote,
        deliveryDefault,
        pickupDefault,
      ],
    );
    return addressOf(this.#one(result.rows));
  }

  async updateFields(
    context: TransactionContext,
    customerId: string,
    addressId: string,
    fields: AddressFields,
    expectedVersion: number,
  ): Promise<AddressRow | undefined> {
    const result = await context.query<RawAddress>(
      `UPDATE app.customer_addresses
          SET label = $3, display_name = $4, recipient_name = $5, contact_phone = $6, address_description = $7,
              latitude = $8::float8, longitude = $9::float8, delivery_note = $10,
              version = version + 1,
              updated_at = GREATEST(created_at, clock_timestamp())
        WHERE id = $1::uuid AND customer_id = $2::uuid AND is_active AND version = $11::bigint
        RETURNING ${ADDRESS_COLUMNS}`,
      [
        addressId,
        customerId,
        fields.label,
        fields.displayName,
        fields.recipientName,
        fields.contactPhone,
        fields.addressDescription,
        fields.latitude,
        fields.longitude,
        fields.deliveryNote,
        expectedVersion,
      ],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : addressOf(row);
  }

  async clearDefault(context: TransactionContext, customerId: string, kind: 'pickup' | 'delivery'): Promise<void> {
    const column = kind === 'pickup' ? 'is_pickup_default' : 'is_delivery_default';
    const legacy = kind === 'delivery' ? ', is_default = false' : '';
    await context.query(`UPDATE app.customer_addresses SET ${column} = false${legacy} WHERE customer_id = $1::uuid AND ${column} AND is_active`, [customerId]);
  }

  async markDefault(context: TransactionContext, customerId: string, addressId: string, kind: 'pickup' | 'delivery'): Promise<void> {
    const column = kind === 'pickup' ? 'is_pickup_default' : 'is_delivery_default';
    const legacy = kind === 'delivery' ? ', is_default = true' : '';
    const result = await context.query(
      `UPDATE app.customer_addresses SET ${column} = true${legacy} WHERE id = $1::uuid AND customer_id = $2::uuid AND is_active`,
      [addressId, customerId],
    );
    if (result.rowCount !== 1) {
      throw new TechnicalError('internal', 'Default address was not set');
    }
  }

  async clearAddressDefault(context: TransactionContext, customerId: string, addressId: string, kind: 'pickup' | 'delivery'): Promise<void> {
    const column = kind === 'pickup' ? 'is_pickup_default' : 'is_delivery_default';
    const legacy = kind === 'delivery' ? ', is_default = false' : '';
    await context.query(
      `UPDATE app.customer_addresses SET ${column} = false${legacy} WHERE id = $1::uuid AND customer_id = $2::uuid AND is_active`,
      [addressId, customerId],
    );
  }

  async softDelete(context: TransactionContext, customerId: string, addressId: string): Promise<boolean> {
    const result = await context.query(
      `UPDATE app.customer_addresses
          SET is_active = false, is_default = false, is_pickup_default = false, is_delivery_default = false,
              version = version + 1, updated_at = GREATEST(created_at, clock_timestamp())
        WHERE id = $1::uuid AND customer_id = $2::uuid AND is_active`,
      [addressId, customerId],
    );
    return result.rowCount === 1;
  }

  async newestActiveId(context: TransactionContext, customerId: string): Promise<string | undefined> {
    const result = await context.query<{ id: string }>(
      `SELECT id::text AS id FROM app.customer_addresses
        WHERE customer_id = $1::uuid AND is_active
        ORDER BY updated_at DESC, created_at DESC, id
        LIMIT 1`,
      [customerId],
    );
    return result.rows[0]?.id;
  }

  async findActiveAddress(context: TransactionContext, customerId: string, addressId: string): Promise<AddressRow | undefined> {
    const result = await context.query<RawAddress>(
      `SELECT ${ADDRESS_COLUMNS} FROM app.customer_addresses WHERE id = $1::uuid AND customer_id = $2::uuid AND is_active`,
      [addressId, customerId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : addressOf(row);
  }

  #one(rows: RawAddress[]): RawAddress {
    const row = rows[0];
    if (row === undefined) {
      throw new TechnicalError('internal', 'Database returned no address row');
    }
    return row;
  }
}
