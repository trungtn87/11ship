
export const ONBOARDING_SCOPE_TYPE = 'user';
export const SHOP_PROFILE_SAVE_OPERATION_ID = 'onboarding.shop.profile.save.v1';
export const SHOP_COMPLETE_OPERATION_ID = 'onboarding.shop.complete.v1';
export const DRIVER_CREATE_OPERATION_ID = 'onboarding.driver.create.v1';

export const ONBOARDING_AUDIT_ACTIONS = Object.freeze({
  shopProfileSave: 'onboarding.shop.profile.save.v1',
  shopComplete: 'onboarding.shop.complete.v1',
  driverCreate: 'onboarding.driver.create.v1',
});

export const SHOP_RESOURCE_TYPE = 'shop';

export const SHOP_ONBOARDED_EVENT_TYPE = 'shop.onboarded.v1';
export const SHOP_ONBOARDED_EVENT_SCHEMA_VERSION = 1;

export const SHOP_NAME_MAX_LENGTH = 120;
export const SHOP_ZALO_MAX_LENGTH = 160;
export const SHOP_FACEBOOK_MAX_LENGTH = 300;
export const SHOP_ADDRESS_MAX_LENGTH = 500;

export const DRIVER_RESOURCE_TYPE = 'driver';

export const DRIVER_ONBOARDED_EVENT_TYPE = 'driver.onboarded.v1';
export const DRIVER_ONBOARDED_EVENT_SCHEMA_VERSION = 1;

export const DRIVER_FULL_NAME_MAX_LENGTH = 120;
export const DRIVER_PLATE_NUMBER_MAX_LENGTH = 32;
