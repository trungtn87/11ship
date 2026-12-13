
export const CUSTOMER_ADDRESS_SCOPE_TYPE = 'customer_address_book';
export const CUSTOMER_ADDRESS_CREATE_OPERATION_ID = 'customer.address.create.v1';
export const CUSTOMER_ADDRESS_UPDATE_OPERATION_ID = 'customer.address.update.v1';
export const CUSTOMER_ADDRESS_DELETE_OPERATION_ID = 'customer.address.delete.v1';
export const CUSTOMER_ADDRESS_DEFAULT_OPERATION_ID = 'customer.address.set_default.v1';
export const CUSTOMER_ADDRESS_DEFAULTS_OPERATION_ID = 'customer.address.set_defaults.v2';

export const CUSTOMER_CREATE_AUDIT_ACTION = 'customer.create.v1';
export const CUSTOMER_RESOURCE_TYPE = 'customer';
export const CUSTOMER_ADDRESS_RESOURCE_TYPE = 'customer_address';

export const ADDRESS_LABELS = ['HOME', 'OFFICE', 'OTHER'] as const;
export type AddressLabel = (typeof ADDRESS_LABELS)[number];

export const ADDRESS_RECIPIENT_NAME_MAX_LENGTH = 120;
export const ADDRESS_DISPLAY_NAME_MAX_LENGTH = 50;
export const ADDRESS_DESCRIPTION_MAX_LENGTH = 300;
export const ADDRESS_NOTE_MAX_LENGTH = 200;

export const ADDRESS_MAX_VERSION = Number.MAX_SAFE_INTEGER;
