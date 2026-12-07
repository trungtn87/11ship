import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AuditWriter } from '../../platform/audit/audit-writer';
import { CUSTOMER_ROLE } from '../auth/auth-constants';
import { AuthPrincipal } from '../auth/auth-principal';
import { UserRepository } from '../auth/user-repository';
import { ClientActor, ClientSessionAuthority } from '../client-auth/client-session-authority';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { IdempotencyExecutor, JsonObject } from '../../platform/idempotency/idempotency-executor';
import { isCanonicalUuid } from '../../platform/shared/identifiers';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { TransactionManager } from '../../platform/transaction/transaction-manager';
import {
  ADDRESS_MAX_VERSION,
  CUSTOMER_ADDRESS_CREATE_OPERATION_ID,
  CUSTOMER_ADDRESS_DEFAULT_OPERATION_ID,
  CUSTOMER_ADDRESS_DEFAULTS_OPERATION_ID,
  CUSTOMER_ADDRESS_DELETE_OPERATION_ID,
  CUSTOMER_ADDRESS_RESOURCE_TYPE,
  CUSTOMER_ADDRESS_SCOPE_TYPE,
  CUSTOMER_ADDRESS_UPDATE_OPERATION_ID,
  CUSTOMER_CREATE_AUDIT_ACTION,
  CUSTOMER_RESOURCE_TYPE,
} from './customers-constants';
import { AddressRow, CustomerRow, CustomersRepository } from './customers-repository';
import { AddressCreateInput, AddressDefaultKind, AddressFields, AddressUpdateInput } from './customers-validation';

export type CustomerView = {
  customer_id: string;
  user_id: string;
  full_name: string | null;
  phone: string;
  created_at: string;
};

export type AddressView = {
  id: string;
  label: string;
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
  version: number;
  created_at: string;
  updated_at: string;
};

export type AddressListView = { addresses: AddressView[] };
export type AddressDeletedView = { id: string; deleted: true; default_address_id: null; pickup_default_address_id: null; delivery_default_address_id: null };

export interface AddressOutcome<T> {
  readonly status: number;
  readonly payload: T;
}

type Key = string | readonly string[] | undefined;

@Injectable()
export class CustomersService {
  constructor(
    private readonly transactions: TransactionManager,
    private readonly executor: IdempotencyExecutor,
    private readonly authority: ClientSessionAuthority,
    private readonly users: UserRepository,
    private readonly customers: CustomersRepository,
    private readonly audit: AuditWriter,
  ) {}

  async readCustomer(principal: AuthPrincipal, requestId: string): Promise<CustomerView> {
    const existing = await this.transactions.withTransaction(async (context) => {
      const actor = await this.authority.lock(context, principal, 'share');
      await this.#requireCustomerRole(context, actor.userId);
      return this.customers.findCustomer(context, actor.userId);
    });
    if (existing !== undefined) {
      return customerView(existing);
    }
    const created = await this.transactions.withTransaction(async (context) => {
      const actor = await this.authority.lock(context, principal, 'update');
      await this.#requireCustomerRole(context, actor.userId);
      await this.#ensureCustomer(context, actor, requestId);
      const row = await this.customers.findCustomer(context, actor.userId);
      if (row === undefined) {
        throw new TechnicalError('internal', 'Customer row is missing after creation');
      }
      return row;
    });
    return customerView(created);
  }

  async listAddresses(principal: AuthPrincipal): Promise<AddressListView> {
    return this.transactions.withTransaction(async (context) => {
      const actor = await this.authority.lock(context, principal, 'share');
      await this.#requireCustomerRole(context, actor.userId);
      const customer = await this.customers.findCustomer(context, actor.userId);
      if (customer === undefined) {
        return { addresses: [] };
      }
      const rows = await this.customers.listActive(context, customer.customerId);
      return { addresses: rows.map(addressView) };
    });
  }

  findAddressForOrder(context: TransactionContext, userId: string, addressId: string): Promise<AddressRow | undefined> {
    return this.customers.findActiveAddressOfUser(context, userId, addressId);
  }

  lockAddressForOrder(context: TransactionContext, userId: string, addressId: string): Promise<AddressRow | undefined> {
    return this.customers.lockActiveAddressOfUserShared(context, userId, addressId);
  }

  async createAddress(
    principal: AuthPrincipal,
    input: AddressCreateInput,
    idempotencyKey: Key,
    requestId: string,
  ): Promise<AddressOutcome<AddressView>> {
    const outcome = await this.executor.execute(
      {
        scopeType: CUSTOMER_ADDRESS_SCOPE_TYPE,
        scopeId: principal.userId,
        operationId: CUSTOMER_ADDRESS_CREATE_OPERATION_ID,
        idempotencyKey,
        logicalRequest: {
          label: input.label,
          display_name: input.displayName,
          recipient_name: input.recipientName,
          contact_phone: input.contactPhone,
          address_description: input.addressDescription,
          latitude: input.latitude,
          longitude: input.longitude,
          delivery_note: input.deliveryNote,
          is_pickup_default: input.pickupDefault,
          is_delivery_default: input.deliveryDefault,
        },
        replay: this.#replayPolicy(principal),
      },
      async (context) => {
        const actor = await this.authority.lock(context, principal, 'update');
        await this.#requireCustomerRole(context, actor.userId);
        const customerId = await this.#ensureCustomer(context, actor, requestId);
        if (input.pickupDefault) await this.customers.clearDefault(context, customerId, 'pickup');
        if (input.deliveryDefault) await this.customers.clearDefault(context, customerId, 'delivery');
        const created = await this.customers.insertAddress(context, randomUUID(), customerId, input, input.pickupDefault, input.deliveryDefault);
        await this.#audit(context, requestId, actor.userId, CUSTOMER_ADDRESS_CREATE_OPERATION_ID, created, {
          customer_id: customerId,
          is_pickup_default: created.isPickupDefault,
          is_delivery_default: created.isDeliveryDefault,
        });
        return { status: 201, replayGuard: { user_id: actor.userId }, payload: addressView(created) };
      },
    );
    return { status: outcome.status, payload: outcome.payload as AddressView };
  }

  async updateAddress(
    principal: AuthPrincipal,
    addressId: string,
    input: AddressUpdateInput,
    idempotencyKey: Key,
    requestId: string,
  ): Promise<AddressOutcome<AddressView>> {
    const outcome = await this.executor.execute(
      {
        scopeType: CUSTOMER_ADDRESS_SCOPE_TYPE,
        scopeId: principal.userId,
        operationId: CUSTOMER_ADDRESS_UPDATE_OPERATION_ID,
        idempotencyKey,
        logicalRequest: logicalPatch(addressId, input),
        replay: this.#replayPolicy(principal),
      },
      async (context) => {
        const actor = await this.authority.lock(context, principal, 'update');
        await this.#requireCustomerRole(context, actor.userId);
        const customerId = await this.#lockCustomerId(context, actor.userId);
        const current = await this.customers.lockActiveAddress(context, customerId, addressId);
        if (current === undefined) {
          throw new AppError('CUSTOMER_ADDRESS_NOT_FOUND');
        }
        if (current.version !== input.expectedVersion || current.version >= ADDRESS_MAX_VERSION) {
          throw new AppError('VERSION_CONFLICT');
        }
        const patch = input.patch;
        const merged: AddressFields = {
          label: patch.label ?? current.label,
          displayName: patch.displayName !== undefined ? patch.displayName : current.displayName,
          recipientName: patch.recipientName !== undefined ? patch.recipientName : current.recipientName,
          contactPhone: patch.contactPhone ?? current.contactPhone,
          addressDescription: patch.addressDescription ?? current.addressDescription,
          latitude: patch.position !== undefined ? (patch.position === null ? null : patch.position.latitude) : current.latitude,
          longitude: patch.position !== undefined ? (patch.position === null ? null : patch.position.longitude) : current.longitude,
          deliveryNote: patch.deliveryNote !== undefined ? patch.deliveryNote : current.deliveryNote,
        };
        const changesContent = Object.keys(patch).some((key) => key !== 'pickupDefault' && key !== 'deliveryDefault');
        let updated: AddressRow = current;
        if (changesContent) {
          const changed = await this.customers.updateFields(context, customerId, addressId, merged, current.version);
          if (changed === undefined) {
            throw new AppError('VERSION_CONFLICT');
          }
          updated = changed;
        }
        if (patch.pickupDefault !== undefined && patch.pickupDefault !== current.isPickupDefault) {
          if (patch.pickupDefault) {
            await this.customers.clearDefault(context, customerId, 'pickup');
            await this.customers.markDefault(context, customerId, addressId, 'pickup');
          } else await this.customers.clearAddressDefault(context, customerId, addressId, 'pickup');
        }
        if (patch.deliveryDefault !== undefined && patch.deliveryDefault !== current.isDeliveryDefault) {
          if (patch.deliveryDefault) {
            await this.customers.clearDefault(context, customerId, 'delivery');
            await this.customers.markDefault(context, customerId, addressId, 'delivery');
          } else await this.customers.clearAddressDefault(context, customerId, addressId, 'delivery');
        }
        if (patch.pickupDefault !== undefined || patch.deliveryDefault !== undefined) updated = await this.#reread(context, customerId, addressId);
        await this.#audit(context, requestId, actor.userId, CUSTOMER_ADDRESS_UPDATE_OPERATION_ID, updated, {
          customer_id: customerId,
          from_version: current.version,
          to_version: updated.version,
          is_pickup_default: updated.isPickupDefault,
          is_delivery_default: updated.isDeliveryDefault,
        });
        return { status: 200, replayGuard: { user_id: actor.userId }, payload: addressView(updated) };
      },
    );
    return { status: outcome.status, payload: outcome.payload as AddressView };
  }

  async deleteAddress(principal: AuthPrincipal, addressId: string, idempotencyKey: Key, requestId: string): Promise<AddressOutcome<AddressDeletedView>> {
    const outcome = await this.executor.execute(
      {
        scopeType: CUSTOMER_ADDRESS_SCOPE_TYPE,
        scopeId: principal.userId,
        operationId: CUSTOMER_ADDRESS_DELETE_OPERATION_ID,
        idempotencyKey,
        logicalRequest: { address_id: addressId },
        replay: this.#replayPolicy(principal),
      },
      async (context) => {
        const actor = await this.authority.lock(context, principal, 'update');
        await this.#requireCustomerRole(context, actor.userId);
        const customerId = await this.#lockCustomerId(context, actor.userId);
        const current = await this.customers.lockActiveAddress(context, customerId, addressId);
        if (current === undefined) {
          throw new AppError('CUSTOMER_ADDRESS_NOT_FOUND');
        }
        if (!(await this.customers.softDelete(context, customerId, addressId))) {
          throw new AppError('CUSTOMER_ADDRESS_NOT_FOUND');
        }
        await this.audit.append(context, {
          requestId,
          actorType: 'USER',
          actorId: actor.userId,
          action: CUSTOMER_ADDRESS_DELETE_OPERATION_ID,
          resourceType: CUSTOMER_ADDRESS_RESOURCE_TYPE,
          resourceId: addressId,
          resourceVersion: current.version + 1,
          outcome: 'SUCCESS',
          metadata: { customer_id: customerId, was_pickup_default: current.isPickupDefault, was_delivery_default: current.isDeliveryDefault },
        });
        const payload: AddressDeletedView = { id: addressId, deleted: true, default_address_id: null, pickup_default_address_id: null, delivery_default_address_id: null };
        return { status: 200, replayGuard: { user_id: actor.userId }, payload };
      },
    );
    return { status: outcome.status, payload: outcome.payload as AddressDeletedView };
  }

  async setDefaultAddress(principal: AuthPrincipal, addressId: string, idempotencyKey: Key, requestId: string): Promise<AddressOutcome<AddressView>> {
    return this.setAddressDefault(principal, addressId, 'delivery', true, idempotencyKey, requestId, CUSTOMER_ADDRESS_DEFAULT_OPERATION_ID);
  }

  async setAddressDefault(
    principal: AuthPrincipal,
    addressId: string,
    kind: AddressDefaultKind,
    enabled: boolean,
    idempotencyKey: Key,
    requestId: string,
    operationId = CUSTOMER_ADDRESS_DEFAULTS_OPERATION_ID,
  ): Promise<AddressOutcome<AddressView>> {
    const outcome = await this.executor.execute(
      {
        scopeType: CUSTOMER_ADDRESS_SCOPE_TYPE,
        scopeId: principal.userId,
        operationId,
        idempotencyKey,
        logicalRequest: { address_id: addressId, kind, enabled },
        replay: this.#replayPolicy(principal),
      },
      async (context) => {
        const actor = await this.authority.lock(context, principal, 'update');
        await this.#requireCustomerRole(context, actor.userId);
        const customerId = await this.#lockCustomerId(context, actor.userId);
        const current = await this.customers.lockActiveAddress(context, customerId, addressId);
        if (current === undefined) {
          throw new AppError('CUSTOMER_ADDRESS_NOT_FOUND');
        }
        const wasEnabled = kind === 'pickup' ? current.isPickupDefault : current.isDeliveryDefault;
        if (enabled && !wasEnabled) {
          await this.customers.clearDefault(context, customerId, kind);
          await this.customers.markDefault(context, customerId, addressId, kind);
        } else if (!enabled && wasEnabled) await this.customers.clearAddressDefault(context, customerId, addressId, kind);
        const result = enabled === wasEnabled ? current : await this.#reread(context, customerId, addressId);
        await this.#audit(context, requestId, actor.userId, operationId, result, {
          customer_id: customerId,
          kind,
          enabled,
          changed: enabled !== wasEnabled,
        });
        return { status: 200, replayGuard: { user_id: actor.userId }, payload: addressView(result) };
      },
    );
    return { status: outcome.status, payload: outcome.payload as AddressView };
  }

  #replayPolicy(principal: AuthPrincipal) {
    return {
      kind: 'sensitive' as const,
      authorize: async (context: TransactionContext, guard: JsonObject): Promise<true> => {
        const { user_id: userId } = guard;
        if (!isCanonicalUuid(userId) || userId !== principal.userId) {
          throw new TechnicalError('internal', 'Invalid replay guard');
        }
        const actor = await this.authority.lock(context, principal, 'update');
        await this.#requireCustomerRole(context, actor.userId);
        return true;
      },
    };
  }

  async #requireCustomerRole(context: TransactionContext, userId: string): Promise<void> {
    if (!(await this.users.hasRole(context, userId, CUSTOMER_ROLE))) {
      throw new AppError('ROLE_NOT_AVAILABLE');
    }
  }

  async #ensureCustomer(context: TransactionContext, actor: ClientActor, requestId: string): Promise<string> {
    const created = await this.customers.insertCustomerIfAbsent(context, randomUUID(), actor.userId);
    const customerId = await this.customers.lockCustomer(context, actor.userId);
    if (customerId === undefined) {
      throw new TechnicalError('internal', 'Customer row is missing after creation');
    }
    if (created) {
      await this.audit.append(context, {
        requestId,
        actorType: 'USER',
        actorId: actor.userId,
        action: CUSTOMER_CREATE_AUDIT_ACTION,
        resourceType: CUSTOMER_RESOURCE_TYPE,
        resourceId: customerId,
        outcome: 'SUCCESS',
        metadata: { customer_id: customerId, user_id: actor.userId },
      });
    }
    return customerId;
  }

  async #lockCustomerId(context: TransactionContext, userId: string): Promise<string> {
    const customerId = await this.customers.lockCustomer(context, userId);
    if (customerId === undefined) {
      throw new AppError('CUSTOMER_ADDRESS_NOT_FOUND');
    }
    return customerId;
  }

  async #reread(context: TransactionContext, customerId: string, addressId: string): Promise<AddressRow> {
    const row = await this.customers.findActiveAddress(context, customerId, addressId);
    if (row === undefined) {
      throw new TechnicalError('internal', 'Address row is missing after a default change');
    }
    return row;
  }

  async #audit(
    context: TransactionContext,
    requestId: string,
    userId: string,
    action: string,
    address: AddressRow,
    metadata: JsonObject,
  ): Promise<void> {
    await this.audit.append(context, {
      requestId,
      actorType: 'USER',
      actorId: userId,
      action,
      resourceType: CUSTOMER_ADDRESS_RESOURCE_TYPE,
      resourceId: address.id,
      resourceVersion: address.version,
      outcome: 'SUCCESS',
      metadata,
    });
  }
}

function customerView(row: CustomerRow): CustomerView {
  return { customer_id: row.customerId, user_id: row.userId, full_name: row.fullName, phone: row.accountPhone, created_at: row.createdAt };
}

function addressView(row: AddressRow): AddressView {
  return {
    id: row.id,
    label: row.label,
    display_name: row.displayName,
    recipient_name: row.recipientName,
    contact_phone: row.contactPhone,
    address_description: row.addressDescription,
    latitude: row.latitude,
    longitude: row.longitude,
    delivery_note: row.deliveryNote,
    is_default: row.isDefault,
    is_pickup_default: row.isPickupDefault,
    is_delivery_default: row.isDeliveryDefault,
    version: row.version,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

function logicalPatch(addressId: string, input: AddressUpdateInput): JsonObject {
  const patch = input.patch;
  const logical: JsonObject = { address_id: addressId, expected_version: input.expectedVersion };
  if (patch.label !== undefined) {
    logical.label = patch.label;
  }
  if (patch.displayName !== undefined) logical.display_name = patch.displayName;
  if (patch.recipientName !== undefined) {
    logical.recipient_name = patch.recipientName;
  }
  if (patch.contactPhone !== undefined) {
    logical.contact_phone = patch.contactPhone;
  }
  if (patch.addressDescription !== undefined) {
    logical.address_description = patch.addressDescription;
  }
  if (patch.position !== undefined) {
    logical.latitude = patch.position === null ? null : patch.position.latitude;
    logical.longitude = patch.position === null ? null : patch.position.longitude;
  }
  if (patch.deliveryNote !== undefined) {
    logical.delivery_note = patch.deliveryNote;
  }
  if (patch.pickupDefault !== undefined) logical.is_pickup_default = patch.pickupDefault;
  if (patch.deliveryDefault !== undefined) logical.is_delivery_default = patch.deliveryDefault;
  return logical;
}
