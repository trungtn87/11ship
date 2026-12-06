import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { TransactionContext } from '../../apps/backend/src/platform/transaction/transaction-context';
import { AuthApp, startAuthApp } from './support/auth-fixtures';
import { createShopOwner, ShopOwner } from './support/shop-management-fixtures';
import { PRIVACY, TERMS } from './support/m10-fixtures';
import { rolledBack } from './support/runtime-role';

// Enqueue matrix of the business Discord notice (migration 1798502400000). Every case is rolled back. The queue is written by a trigger in the same
// transaction as the financial row, so the behaviour is checked on the database itself.
//
// Limit, stated on purpose: this matrix runs as the table owner. The runtime grant matrix (02-runtime-grants.sql) is NOT narrowed here: the queue's
// foreign keys are checked with the referenced table owner's privileges (see asRuntimeRole), so revoking the owner's rights on the messages table makes
// the queue insert fail inside its warning handler. The runtime grants are checked by tests/deploy/selfhosted-grants.test.mjs instead.

describe('Business Discord notice — enqueue matrix and queue failure isolation', () => {
  let app: AuthApp;
  let owner: ShopOwner;

  beforeAll(async () => {
    app = await startAuthApp({}, { configOverride: { clientAuth: { termsVersion: TERMS, privacyVersion: PRIVACY } } });
    owner = await createShopOwner(app);
  });

  afterAll(async () => {
    await app.close();
  });

  /** Runs `work` in a transaction that is always rolled back. Nothing is committed. */
  function inTransaction<T>(work: (context: TransactionContext) => Promise<T>): Promise<T> {
    return rolledBack(app, work);
  }

  async function newRequest(context: TransactionContext, kind: 'TOPUP' | 'SHOP_PAYMENT'): Promise<string> {
    const id = randomUUID();
    await context.query(
      `INSERT INTO app.business_finance_requests(request_id,kind,owner_user_id,shop_id,amount_requested_vnd,state) VALUES($1,$2,$3,$4,29000,'PENDING')`,
      [id, kind, owner.userId, kind === 'SHOP_PAYMENT' ? owner.shopId : null],
    );
    return id;
  }

  async function message(context: TransactionContext, requestId: string, senderRole: 'SHIPPER' | 'SHOP' | 'ADMIN'): Promise<void> {
    await context.query(
      `INSERT INTO app.business_finance_messages(request_id,sender_user_id,sender_role,body,event_kind) VALUES($1,$2,$3,'nội dung chat','MESSAGE')`,
      [requestId, owner.userId, senderRole],
    );
  }

  async function jobsOf(context: TransactionContext, requestId: string): Promise<number> {
    return (await context.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.business_discord_jobs WHERE request_id=$1::uuid`, [requestId])).rows[0]!.n;
  }

  it('a new top-up request queues exactly one notice (its creation event)', async () => {
    await inTransaction(async (context) => {
      const id = await newRequest(context, 'TOPUP');
      // Diagnostic state in one comparison: the trigger, the messages the request really wrote, and the queue rows. A mismatch shows all three.
      const trigger = await context.query<{ tgenabled: string; proname: string }>(
        `SELECT t.tgenabled, p.proname FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE t.tgrelid='app.business_finance_messages'::regclass AND t.tgname='business_discord_message_job'`,
      );
      const messages = await context.query<{ sender_role: string; event_kind: string }>(
        `SELECT sender_role, event_kind FROM app.business_finance_messages WHERE request_id=$1::uuid ORDER BY sequence_no`,
        [id],
      );
      // Who runs the trigger body (SECURITY DEFINER: its owner), who owns the queue, and whether that owner may INSERT into the queue. Plain queries only.
      const writer = await context.query<{ fn_owner: string; table_owner: string; owner_may_insert: boolean; session_may_insert: boolean }>(
        `SELECT pg_get_userbyid(p.proowner) AS fn_owner, pg_get_userbyid(c.relowner) AS table_owner,
                has_table_privilege(p.proowner, 'app.business_discord_jobs', 'INSERT') AS owner_may_insert,
                has_table_privilege(current_user, 'app.business_discord_jobs', 'INSERT') AS session_may_insert
           FROM pg_proc p, pg_class c WHERE p.proname='business_discord_message_job' AND c.oid='app.business_discord_jobs'::regclass`,
      );
      expect({ trigger: trigger.rows, writer: writer.rows, messages: messages.rows, jobs: await jobsOf(context, id) }).toEqual({
        trigger: [{ tgenabled: 'O', proname: 'business_discord_message_job' }],
        writer: [{ fn_owner: expect.any(String), table_owner: expect.any(String), owner_may_insert: true, session_may_insert: true }],
        messages: [{ sender_role: 'SYSTEM_EVENT', event_kind: 'CREATED' }],
        jobs: 1,
      });
    });
  });

  it('a new shop payment request queues exactly one notice', async () => {
    await inTransaction(async (context) => {
      const id = await newRequest(context, 'SHOP_PAYMENT');
      expect(await jobsOf(context, id)).toBe(1);
    });
  });

  it('a shipper or shop message queues a notice; an admin message queues none', async () => {
    await inTransaction(async (context) => {
      const topup = await newRequest(context, 'TOPUP');
      const shop = await newRequest(context, 'SHOP_PAYMENT');
      const topupBefore = await jobsOf(context, topup);
      const shopBefore = await jobsOf(context, shop);
      await message(context, topup, 'SHIPPER');
      expect(await jobsOf(context, topup)).toBe(topupBefore + 1);
      await message(context, shop, 'SHOP');
      expect(await jobsOf(context, shop)).toBe(shopBefore + 1);
      await message(context, topup, 'ADMIN');
      expect(await jobsOf(context, topup)).toBe(topupBefore + 1);
    });
  });

  it('a state change queues nothing', async () => {
    await inTransaction(async (context) => {
      const id = await newRequest(context, 'TOPUP');
      const before = await jobsOf(context, id);
      await context.query(`UPDATE app.business_finance_requests SET state='CANCELLED', resolved_at=clock_timestamp() WHERE request_id=$1::uuid`, [id]);
      expect(await jobsOf(context, id)).toBe(before);
    });
  });

  it('a failure of the notice queue does not stop the financial write it belongs to', async () => {
    await inTransaction(async (context) => {
      const id = await newRequest(context, 'TOPUP');
      // Make the queue table unavailable inside this rolled-back transaction, as an owner-side fault would.
      await context.query(`ALTER TABLE app.business_discord_jobs RENAME TO business_discord_jobs_unavailable`);
      await expect(message(context, id, 'SHIPPER')).resolves.toBeUndefined();
      const stored = await context.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.business_finance_messages WHERE request_id=$1::uuid AND sender_role='SHIPPER'`, [id]);
      expect(stored.rows[0]!.n).toBe(1);
    });
  });
});
