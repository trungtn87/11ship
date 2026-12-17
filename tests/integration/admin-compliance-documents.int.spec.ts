import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { AdminApp, adminData, startAdminApp } from './support/admin-fixtures';
import { activatedAdmin, changeGrant, getAs, permission, postAs, purgeGrants, systemLoginOf } from './support/m12-fixtures';
import { systemSession, SystemSession } from './support/provisioning-fixtures';

const path = '/compliance/documents';
const upload = {
  kind: 'upload', version: 0, category: 'PAYROLL', title: 'Bảng lương riêng tư', filename: 'pay.xml',
  mime: 'application/xml', data: Buffer.from('<file>' + 'a'.repeat(130000) + '</file>').toString('base64'),
};
const proof = { ...upload, category: 'RECEIPT', title: 'Biên nhận', reference: 'BN-1', issued: '2025-05-03', issuer: 'Đơn vị thử' };

describe('private administrative files', () => {
  let app: AdminApp;
  let system: SystemSession;
  beforeAll(async () => {
    app = await startAdminApp({ activationDisabledTest: true });
    system = await systemSession(app);
  });
  afterAll(async () => {
    if (!app) return;
    await app.pool.query('DELETE FROM app.company_document_decisions; DELETE FROM app.company_documents; DELETE FROM app.compliance_receipts; DELETE FROM app.compliance_reminders; DELETE FROM app.compliance_tasks; DELETE FROM app.compliance_rules; DELETE FROM app.company_profile_history');
    await purgeGrants(app.pool);
    await app.close();
  });

  it('isolates assigned payroll, rechecks permissions on replay and audits verified access', async () => {
    const admin = await activatedAdmin(app, system, [permission('DRIVER')], 'Điều hành');
    const sys = systemLoginOf(system);
    expect((await getAs(app, admin.login, path)).status).toBe(403);
    expect((await postAs(app, admin.login, path, upload)).status).toBe(403);
    expect((await postAs(app, { ...sys, csrf: 'wrong' }, path, upload)).status).toBe(403);
    const key = randomUUID();
    const body = { ...upload, assigned: admin.userId };
    const saved = await postAs(app, sys, path, body, key);
    expect(saved.status).toBe(200);
    const id = String(adminData(saved).id);
    expect(adminData(await postAs(app, sys, path, body, key))).toEqual({ id, version: 1 });
    expect((await postAs(app, sys, path, { ...body, data: Buffer.from('<different/>').toString('base64') }, key)).status).toBe(409);
    const route = path + '/' + id + '/1/';
    const outside = (mode = 'download') => getAs(app, admin.login, route + mode);
    expect((await outside()).status).toBe(403);
    const grant = async (name: string) => expect((await changeGrant(app, system, 'grant', admin.userId, 'compliance.' + name, 0)).status).toBe(200);
    await grant('documents.read');
    await grant('finance.read');
    expect((await outside()).status).toBe(403);
    await grant('hr.read');
    expect((await outside()).status).toBe(403);
    const approve = { kind: 'decision', decision: 'APPROVED', id, version: 1 };
    expect((await postAs(app, admin.login, path, approve)).status).toBe(403);
    expect((await postAs(app, sys, path, approve)).status).toBe(200);
    expect((await postAs(app, sys, path, approve)).status).toBe(409);
    expect(adminData(await outside()).data === upload.data).toBe(true);
    expect((await outside('history')).status).toBe(403);
    expect((await getAs(app, admin.login, '/compliance/profile')).status).toBe(403);
    expect((await getAs(app, admin.login, path)).text).toContain(upload.title);
    const newer = { ...upload, id, version: 1 };
    expect((await postAs(app, sys, path, newer)).status).toBe(200);
    expect((await postAs(app, sys, path, newer)).status).toBe(409);
    expect((await outside('preview')).status).toBe(403);
    expect((await getAs(app, admin.login, path)).text).not.toContain(upload.title);
    const events = await getAs(app, sys, route + 'history');
    expect(events.text).toContain('admin.documents.download.v1');
    expect(events.text).not.toContain(upload.filename);
    await grant('read');
    await grant('documents.write');
    const retry = randomUUID();
    expect((await postAs(app, admin.login, path, proof, retry)).status).toBe(200);
    expect((await changeGrant(app, system, 'revoke', admin.userId, 'compliance.documents.write', 1)).status).toBe(200);
    expect((await postAs(app, admin.login, path, proof, retry)).status).toBe(403);
    await app.pool.query("UPDATE app.company_documents SET content = decode('00','hex') WHERE document_id = $1", [id]);
    expect((await getAs(app, sys, route + 'download')).status).toBe(409);
    expect((await postAs(app, sys, path, { ...approve, version: 2 })).status).toBe(409);
  });

  it('binds approvals to one task and derives payment only from the approved cumulative statement', async () => {
    const sys = systemLoginOf(system);
    const profile = { tax_id: '1234567890', registered_on: '2025-04-15', certificate_reference: 'TEST', standard_contribution: 'YES' };
    expect((await postAs(app, sys, '/compliance/profile', { expected_version: 0, profile, status: 'ACTIVE' })).status).toBe(200);
    const key = 'capital:once';
    await app.pool.query(
      `UPDATE app.compliance_tasks SET snapshot = snapshot || '{"state":"ACCEPTED","payment":"DUE"}'::jsonb ||
       jsonb_build_object('rule', (snapshot->'rule') || '{"payment":true}'::jsonb) WHERE task_key = $1`, [key]);
    const save = (body: object) => postAs(app, sys, path, body);
    const decide = (id: string, version: number, decision = 'APPROVED') => save({ kind: 'decision', decision, id, version, reason: 'Đối chiếu' });
    const receipt = { ...proof, task: key, revision: 1 };
    const id = String(adminData(await save(receipt)).id);
    const finish = (version: number, payment: string, receipt: string, ref: string) =>
      postAs(app, sys, '/compliance/calendar', { kind: 'transition', key, code: 'capital', version, state: 'DONE',
        priority: 'HIGH', assignee: 'A', checked: [0, 1, 2], note: '', attachment: '', payment, receipt, proof: ref });
    expect((await finish(1, 'PAID', 'fake', 'fake')).status).toBe(400);
    expect((await decide(id, 1, 'REJECTED')).status).toBe(200);
    const partial = { ...receipt, category: 'PAYMENT', due: '9007199254740993', paid: '9007199254740992' };
    const pay = String(adminData(await save(partial)).id);
    expect((await decide(pay, 1)).status).toBe(200);
    expect((await finish(2, 'PARTIAL', pay + ':1', id + ':1')).status).toBe(400);
    const paid = { ...partial, paid: partial.due, revision: 2, id: pay, version: 1 };
    expect((await save(paid)).status).toBe(200);
    expect((await decide(pay, 2)).status).toBe(200);
    expect((await finish(3, 'PAID', pay + ':2', id + ':1')).status).toBe(400);
    expect((await save({ ...receipt, revision: 3, id, version: 1 })).status).toBe(200);
    expect((await decide(id, 2)).status).toBe(200);
    expect((await finish(3, 'PAID', pay + ':2', id + ':2')).status).toBe(200);
    expect((await save({ ...receipt, revision: 4 })).status).toBe(400);
  });
});
