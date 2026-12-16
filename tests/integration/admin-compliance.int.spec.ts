import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { AdminApp, adminData, startAdminApp } from './support/admin-fixtures';
import { activatedAdmin, changeGrant, getAs, permission, postAs, purgeGrants, systemLoginOf } from './support/m12-fixtures';
import { systemSession, SystemSession } from './support/provisioning-fixtures';

const path = '/compliance/profile';

describe('company administration API', () => {
  let app: AdminApp;
  let system: SystemSession;
  beforeAll(async () => {
    app = await startAdminApp({ activationDisabledTest: true });
    system = await systemSession(app);
  });

  afterAll(async () => {
    if (!app) return;
    await app.pool.query('DELETE FROM app.company_profile_history');
    await purgeGrants(app.pool);
    await app.close();
  });

  it('protects current and past versions, audits access and rechecks grants on retry', async () => {
    const admin = await activatedAdmin(app, system, [permission('DRIVER')], 'Điều hành thử nghiệm');
    const sys = systemLoginOf(system);
    const start = await getAs(app, sys, path);
    expect(start.status).toBe(200);
    expect(adminData(start)).toMatchObject({ version: 0, status: 'PLANNED', planning: true, profile: { employees: '', registered_on: '', tax_id: '' } });
    expect((await getAs(app, undefined, path)).status).toBe(401);
    const check = { expected_version: 0, item: 'charter', done: true };
    expect((await getAs(app, admin.login, path)).status).toBe(403);
    expect((await postAs(app, { ...sys, csrf: 'invalid' }, path, check)).status).toBe(403);
    expect((await postAs(app, sys, path, { ...check, item: 'bank' })).status).toBe(400);
    expect((await postAs(app, admin.login, path, check)).status).toBe(403);
    const grant = async (key: string) => expect((await changeGrant(app, system, 'grant', admin.userId, key, 0)).status).toBe(200);
    await grant('compliance.read');
    expect((await postAs(app, admin.login, path, check)).status).toBe(403);
    const profile = { name: 'Hồ sơ kiểm thử', employees: '0', charter_capital: '1234567890123456789', registered_on: '2024-02-29' };
    const edit = { expected_version: 0, status: 'REGISTERED', profile };
    const responses = await Promise.all([postAs(app, sys, path, edit), postAs(app, sys, path, edit)]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    const restricted = await getAs(app, admin.login, '/compliance/history/1');
    expect(restricted.status).toBe(200);
    expect(restricted.text).not.toContain('employees');
    expect(restricted.text).not.toContain('charter_capital');
    await grant('compliance.manage');
    expect((await postAs(app, admin.login, path, { ...edit, expected_version: 1 })).status).toBe(403);
    const key = randomUUID();
    const body = { expected_version: 1, status: 'ACTIVE', profile: { name: 'Tên mới' } };
    for (let i = 0; i < 2; i++) {
      expect((await postAs(app, admin.login, path, body, key)).status).toBe(200);
    }
    expect(adminData(await getAs(app, sys, path))).toMatchObject({ version: 2, status: 'ACTIVE', profile: { ...profile, name: 'Tên mới' } });
    expect(adminData(await getAs(app, sys, '/compliance/history/1'))).toMatchObject({ status: 'REGISTERED', profile });
    expect((await changeGrant(app, system, 'revoke', admin.userId, 'compliance.read', 1)).status).toBe(200);
    expect((await postAs(app, admin.login, path, body, key)).status).toBe(403);
    expect((await getAs(app, admin.login, '/compliance/history/1')).status).toBe(403);
    await changeGrant(app, system, 'grant', admin.userId, 'compliance.read', 2);
    await grant('compliance.hr.read');
    const hr = await getAs(app, admin.login, path);
    expect(adminData(hr)).toMatchObject({ profile: { employees: '0' } });
    expect(hr.text).not.toContain('charter_capital');
    await grant('compliance.finance.read');
    expect(adminData(await getAs(app, admin.login, path))).toMatchObject({ profile: { charter_capital: profile.charter_capital } });
    const logs = await app.pool.query<{ action: string }>(
      "SELECT action, metadata FROM app.audit_logs WHERE resource_type = 'company_profile' AND actor_id = $1", [admin.userId]);
    expect(logs.rows.map((row) => row.action).sort()).toEqual(['admin.compliance.edit.v1', 'admin.compliance.history.v1', 'admin.compliance.read.v1', 'admin.compliance.read.v1']);
    expect(JSON.stringify(logs.rows)).not.toContain('Tên mới');
  });
});
