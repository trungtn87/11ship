import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { shift } from '../../apps/backend/src/admin/compliance/calendar-engine';
import { AdminApp, adminData, startAdminApp } from './support/admin-fixtures';
import { activatedAdmin, changeGrant, getAs, permission, postAs, purgeGrants, systemLoginOf } from './support/m12-fixtures';
import { systemSession, SystemSession } from './support/provisioning-fixtures';

const path = '/compliance/calendar';
const reminders = '/compliance/reminders';

describe('compliance calendar access, generation and notifications', () => {
  let app: AdminApp;
  let system: SystemSession;

  beforeAll(async () => {
    app = await startAdminApp({ activationDisabledTest: true });
    system = await systemSession(app);
  });

  afterAll(async () => {
    if (!app) return;
    await app.pool.query('DELETE FROM app.compliance_receipts; DELETE FROM app.compliance_reminders; DELETE FROM app.compliance_tasks; DELETE FROM app.compliance_rules; DELETE FROM app.company_profile_history');
    await purgeGrants(app.pool);
    await app.close();
  });

  it('isolates previews, protected tasks, alerts, acknowledgements and approvals', async () => {
    const sys = systemLoginOf(system);
    const admin = await activatedAdmin(app, system, [permission('DRIVER')], 'Kiểm thử');
    expect((await getAs(app, admin.login, reminders)).status).toBe(403);
    expect((await getAs(app, admin.login, path)).status).toBe(403);
    const preview = await getAs(app, sys, path + '?simulation=2027-04-15');
    expect(preview.status).toBe(200);
    expect(adminData(preview)).toMatchObject({ tasks: [], alerts: [], official: false });
    expect(preview.text).toContain('TT 89/2026/TT-BTC');
    expect((await getAs(app, sys, path + '?simulation=2027-02-29')).status).toBe(400);
    const today = String(adminData(preview).today);
    const expiry = shift(today, 3);
    const profile = {
      tax_id: '1234567890', registered_on: shift(today, -87), certificate_reference: 'TEST',
      signature_expires: expiry, standard_contribution: 'YES', pays_wages: 'YES',
    };
    const edit = (expected_version: number) => postAs(app, sys, '/compliance/profile', { status: 'ACTIVE', profile, expected_version });
    expect((await edit(0)).status).toBe(200);
    expect((await edit(1)).status).toBe(200);
    expect(adminData(await getAs(app, sys, reminders))).toMatchObject({ count: 2 });
    expect((await app.pool.query('SELECT * FROM app.compliance_tasks')).rowCount).toBe(2);
    expect((await app.pool.query('SELECT * FROM app.compliance_reminders')).rowCount).toBe(2);
    expect((await changeGrant(app, system, 'grant', admin.userId, 'compliance.read', 0)).status).toBe(200);
    const restricted = await getAs(app, admin.login, path);
    expect(restricted.text).not.toContain('capital');
    expect(restricted.text).not.toContain('payroll');
    expect(adminData(await getAs(app, admin.login, reminders))).toMatchObject({ count: 1 });
    const code = 'signature';
    const key = code + ':' + expiry;
    const ack = { kind: 'read', code, key, version: 1, milestone: 3 };
    expect((await postAs(app, admin.login, path, { ...ack, key: 'capital:once', code: 'capital' })).status).toBe(403);
    const token = randomUUID();
    for (let n = 0; n < 2; n++) expect((await postAs(app, admin.login, path, ack, token)).status).toBe(200);
    expect(adminData(await getAs(app, admin.login, reminders))).toMatchObject({ count: 0 });
    expect(adminData(await getAs(app, sys, reminders))).toMatchObject({ count: 2 });
    const step = {
      kind: 'transition', key, code, version: 1, state: 'PREPARING', payment: 'NONE', priority: 'HIGH',
      assignee: 'A', checked: [0, 1], note: '', receipt: '', proof: '', attachment: '',
    };
    expect((await postAs(app, admin.login, path, step)).status).toBe(403);
    const states = ['PREPARING', 'PENDING', 'SENT', 'RECEIVED', 'ACCEPTED', 'DONE'];
    for (const [i, state] of states.entries()) {
      const body = { ...step, version: i + 1, state };
      if (state === 'SENT') expect((await postAs(app, admin.login, path, body)).status).toBe(403);
      expect((await postAs(app, sys, path, body)).status).toBe(200);
    }
    expect((await postAs(app, sys, path, step)).status).toBe(409);
    expect(adminData(await getAs(app, sys, reminders))).toMatchObject({ count: 1 });
    const config = { kind: 'configure', code, version: 1, lead: 1, assignee: 'B', reminders: [1, 0] };
    expect((await postAs(app, admin.login, path, config)).status).toBe(403);
    expect((await postAs(app, sys, path, config)).status).toBe(200);
    expect((await postAs(app, sys, path, config)).status).toBe(409);
    expect((await edit(2)).status).toBe(200);
    const final = adminData(await getAs(app, sys, path));
    expect(final.tasks).toEqual(expect.arrayContaining([expect.objectContaining({ state: 'DONE', revision: 7, rule: expect.objectContaining({ version: 1 }) })]));
    expect(final.rules).toEqual(expect.arrayContaining([expect.objectContaining({ code, version: 2 })]));
    const correct = (expected_version: number, patch: Record<string, string>, status = 'ACTIVE') =>
      postAs(app, sys, '/compliance/profile', { expected_version, profile: patch, status });
    const capital = { ...step, code: 'capital', key: 'capital:once', checked: [] };
    const readCapital = { ...ack, code: capital.code, key: capital.key };
    expect((await correct(3, { registered_on: shift(today, -95) })).status).toBe(200);
    expect(adminData(await getAs(app, sys, reminders))).toMatchObject({ count: 1, overdue: 1 });
    expect((await correct(4, { registered_on: shift(today, -75) })).status).toBe(200);
    expect(adminData(await getAs(app, sys, reminders))).toMatchObject({ count: 1, overdue: 0 });
    const revised = adminData(await getAs(app, sys, path));
    expect(revised.tasks).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: capital.key, state: 'NEW', revision: 3, dates: expect.objectContaining({ original: shift(today, 15) }) }),
      expect.objectContaining({ key, state: 'DONE', revision: 7 }),
    ]));
    expect((await postAs(app, sys, path, capital)).status).toBe(409);
    expect((await postAs(app, sys, path, { ...capital, version: 3 })).status).toBe(200);
    expect((await correct(5, { registered_on: shift(today, -83) })).status).toBe(200);
    expect(adminData(await getAs(app, sys, path)).tasks).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: capital.key, revision: 5, state: 'VERIFY', dates: expect.objectContaining({ original: shift(today, 7) }) }),
    ]));
    expect((await correct(6, { standard_contribution: '' })).status).toBe(200);
    expect(adminData(await getAs(app, sys, reminders))).toMatchObject({ count: 0 });
    expect((await postAs(app, sys, path, { ...capital, version: 5 })).status).toBe(400);
    expect((await correct(7, { standard_contribution: 'YES' }, 'SUSPENDED')).status).toBe(200);
    expect(adminData(await getAs(app, sys, reminders))).toMatchObject({ count: 0 });
    expect((await correct(8, { registered_on: '' }, 'PLANNED')).status).toBe(200);
    expect(adminData(await getAs(app, sys, path))).toMatchObject({ official: false, tasks: [], alerts: [] });
    expect((await postAs(app, sys, path, { ...readCapital, version: 5, milestone: 7 })).status).toBe(400);
    expect((await postAs(app, sys, path, { ...capital, version: 5 })).status).toBe(400);
    expect((await correct(9, { registered_on: shift(today, -83) })).status).toBe(200);
    expect(adminData(await getAs(app, sys, reminders))).toMatchObject({ count: 1, overdue: 0 });
    expect((await changeGrant(app, system, 'revoke', admin.userId, 'compliance.read', 1)).status).toBe(200);
    expect((await postAs(app, admin.login, path, ack, token)).status).toBe(403);
  });
});
