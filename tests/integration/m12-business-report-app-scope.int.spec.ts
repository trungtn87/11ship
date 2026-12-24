import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { adminData, AdminApp, startAdminApp } from './support/admin-fixtures';
import { Argon2idPasswordHasher } from '../../apps/backend/src/accounts/auth/password-hasher';
import { createActiveShopFor, purgePhone, randomPhone } from './support/auth-fixtures';
import { purgeShopDisplayCodes } from './support/shop-display-fixtures';
import { activatedAdmin, ActivatedAdmin, changeGrant, getAs, Login, permission, purgeDeliveriesOfShops, seedDelivery, systemLoginOf } from './support/m12-fixtures';
import { systemSession, SystemSession } from './support/provisioning-fixtures';

const tag = randomBytes(3).toString('hex').toUpperCase();
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('#594 business report totals stay inside the caller app scope', () => {
  let admin: AdminApp;
  let system: SystemSession;
  let shopOnly: ActivatedAdmin;
  let driverOnly: ActivatedAdmin;
  let both: ActivatedAdmin;
  let shopId = '';
  let ownerId = '';
  let ownerPhone = '';

  beforeAll(async () => {
    admin = await startAdminApp({ activationDisabledTest: true });
    system = await systemSession(admin);
    shopOnly = await activatedAdmin(admin, system, [permission('SHOP')], `Kinh doanh chỉ quán ${tag}`);
    driverOnly = await activatedAdmin(admin, system, [permission('DRIVER')], `Kinh doanh chỉ shipper ${tag}`);
    both = await activatedAdmin(admin, system, [permission('SHOP'), permission('DRIVER')], `Kinh doanh cả hai ${tag}`);
    for (const who of [shopOnly, driverOnly, both]) {
      expect((await changeGrant(admin, system, 'grant', who.userId, 'report.read', 0)).status).toBe(200);
    }
    expect((await changeGrant(admin, system, 'grant', both.userId, 'wallet.read', 0)).status).toBe(200);
    ownerId = randomUUID();
    ownerPhone = randomPhone().normalized;
    await admin.pool.query(
      `INSERT INTO app.users (user_id, phone_normalized, password_hash, phone_verified_at, account_origin, status, version, created_at, updated_at)
       VALUES ($1::uuid, $2, $3, NULL, 'ADMIN_PROVISIONED', 'ACTIVE', 1, now(), now())`,
      [ownerId, ownerPhone, await new Argon2idPasswordHasher().hash('owner-not-a-login')],
    );
    shopId = await createActiveShopFor(admin.pool, ownerId);
    await seedDelivery(admin.pool, { shopId, userId: ownerId });
  });

  afterAll(async () => {
    try {
      if (ownerId !== '') {
        await purgeDeliveriesOfShops(admin.pool, [shopId]);
        await purgeShopDisplayCodes(admin.pool, [shopId]);
        await purgePhone(admin.pool, ownerPhone);
      }
    } finally {
      await admin.close();
    }
  });

  const tradeOf = async (who: Login, field: 'trade' | 'previous_trade' = 'trade'): Promise<Json> => {
    const response = await getAs(admin, who, '/business/reports?range=today');
    expect(response.status).toBe(200);
    return (adminData(response) as Json)[field] as Json;
  };

  it('counts a direct delivery only for a caller who may see shippers, and shows shop or shipper totals only to their own side', async () => {
    const readers = { system: systemLoginOf(system), both: both.login, shop: shopOnly.login, driver: driverOnly.login };
    const before: Record<string, number> = {};
    for (const [name, who] of Object.entries(readers)) before[name] = (await tradeOf(who)).transactions as number;
    await seedDelivery(admin.pool, { shopId, userId: ownerId });
    const delta: Record<string, number> = {};
    for (const [name, who] of Object.entries(readers)) delta[name] = ((await tradeOf(who)).transactions as number) - before[name]!;
    expect(delta).toEqual({ system: 1, both: 1, shop: 0, driver: 1 });

    for (const field of ['trade', 'previous_trade'] as const) {
      const driver = await tradeOf(driverOnly.login, field);
      expect(driver.ranking).toEqual([]);
      const shop = await tradeOf(shopOnly.login, field);
      expect(shop.quality).toBeDefined();
    }
    const shop = await tradeOf(shopOnly.login);
    expect(shop).toMatchObject({ shippers: null, online_shippers: null });
    expect(typeof shop.shops).toBe('number');
    const driver = await tradeOf(driverOnly.login);
    expect(driver).toMatchObject({ shops: null, active_shops: null, ranking_truncated: false });
    expect(typeof driver.shippers).toBe('number');
    const full = await tradeOf(both.login);
    expect((full.ranking as Json[]).map((r) => r.shop_id)).toContain(shopId);
  });

  it('shows shop payment totals only with shop.payment.read inside the SHOP scope; the wallet right alone is not enough', async () => {
    expect((await tradeOf(both.login)).shop_payments).toEqual({ status: 'FORBIDDEN' });
    expect((await changeGrant(admin, system, 'grant', both.userId, 'shop.payment.read', 0)).status).toBe(200);
    expect((await tradeOf(both.login)).shop_payments).toMatchObject({ status: 'OK' });
    await admin.pool.query(`DELETE FROM app.admin_app_permissions WHERE user_id = $1::uuid AND app = 'SHOP'`, [both.userId]);
    expect((await tradeOf(both.login)).shop_payments).toEqual({ status: 'FORBIDDEN' });
  });
});
