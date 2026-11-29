import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { TransactionContext } from '../../apps/backend/src/transaction/transaction-context';
import { AuthApp, startAuthApp } from './support/auth-fixtures';
import { createShopOwner, ShopOwner } from './support/shop-management-fixtures';
import { PRIVACY, TERMS } from './support/m10-fixtures';
import { rolledBack } from './support/runtime-role';
import { ALLOWED_TEST_USER } from './support/assert-test-target';

// Enqueue matrix of the business Discord notice (migration 1798502400000), run as the runtime privilege matrix from 02-runtime-grants.sql.
// Every case is rolled back. The queue is written by a trigger in the same transaction as the financial row, so the matrix is checked on the database itself.

// The queue table is not narrowed here: its writer is the SECURITY DEFINER trigger, which runs as the table owner. Revoking the owner's INSERT would
// make the trigger fail (and warn) for a reason production never has, since production's owner is the migration role, not ship11_app.
const RUNTIME_MATRIX: readonly [string, string][] = [
  ['app.business_finance_requests', 'SELECT, INSERT, UPDATE'],
  ['app.business_finance_messages', 'SELECT, INSERT'],
];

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

  /**
   * Runs `work` as the runtime role on the tables involved, in a transaction that is always rolled back.
   * The notice trigger under test is switched on inside that transaction only: the matrix is about its behaviour, so it must not depend on whatever
   * an earlier fixture left in a disabled state. Nothing is committed.
   */
  function asRuntime<T>(work: (context: TransactionContext) => Promise<T>): Promise<T> {
    return rolledBack(app, async (context) => {
      for (const [table, grants] of RUNTIME_MATRIX) {
        await context.query(`REVOKE ALL ON ${table} FROM ${ALLOWED_TEST_USER}`);
        await context.query(`GRANT ${grants} ON ${table} TO ${ALLOWED_TEST_USER}`);
      }
      await context.query('ALTER TABLE app.business_finance_messages ENABLE TRIGGER business_discord_message_job');
      return work(context);
    });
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
    await asRuntime(async (context) => {
      const id = await newRequest(context, 'TOPUP');
      // Diagnostic state in one comparison: the trigger, the messages the request really wrote, and the queue rows. A mismatch shows all three.
      const trigger = await context.query<{ tgenabled: string; proname: string }>(
        `SELECT t.tgenabled, p.proname FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE t.tgrelid='app.business_finance_messages'::regclass AND t.tgname='business_discord_message_job'`,
      );
      const messages = await context.query<{ sender_role: string; event_kind: string }>(
        `SELECT sender_role, event_kind FROM app.business_finance_messages WHERE request_id=$1::uuid ORDER BY sequence_no`,
        [id],
      );
      // Probe: the same insert the trigger makes, outside its error handler, inside a savepoint that is rolled back. Its error text is the cause.
      const definition = await context.query<{ has_guard: boolean }>(
        `SELECT pg_get_functiondef(p.oid) LIKE '%SHIPPER%SHOP%' AS has_guard FROM pg_proc p WHERE p.proname='business_discord_message_job'`,
      );
      await context.query('SAVEPOINT queue_probe');
      let probe = 'ok';
      try {
        await context.query(
          `INSERT INTO app.business_discord_jobs(sequence_no,request_id) SELECT sequence_no,request_id FROM app.business_finance_messages WHERE request_id=$1::uuid AND event_kind='CREATED'`,
          [id],
        );
      } catch (error) {
        probe = String((error as Error).message);
      }
      await context.query('ROLLBACK TO SAVEPOINT queue_probe');
      expect({ trigger: trigger.rows, definition: definition.rows, messages: messages.rows, jobs: await jobsOf(context, id), probe }).toEqual({
        trigger: [{ tgenabled: 'O', proname: 'business_discord_message_job' }],
        definition: [{ has_guard: true }],
        messages: [{ sender_role: 'SYSTEM_EVENT', event_kind: 'CREATED' }],
        jobs: 1,
        probe: 'ok',
      });
    });
  });

  it('a new shop payment request queues exactly one notice', async () => {
    await asRuntime(async (context) => {
      const id = await newRequest(context, 'SHOP_PAYMENT');
      expect(await jobsOf(context, id)).toBe(1);
    });
  });

  it('a shipper or shop message queues a notice; an admin message queues none', async () => {
    await asRuntime(async (context) => {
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
    await asRuntime(async (context) => {
      const id = await newRequest(context, 'TOPUP');
      const before = await jobsOf(context, id);
      await context.query(`UPDATE app.business_finance_requests SET state='CANCELLED', resolved_at=clock_timestamp() WHERE request_id=$1::uuid`, [id]);
      expect(await jobsOf(context, id)).toBe(before);
    });
  });

  it('a failure of the notice queue does not stop the financial write it belongs to', async () => {
    await asRuntime(async (context) => {
      const id = await newRequest(context, 'TOPUP');
      // Make the queue table unavailable inside this rolled-back transaction, as an owner-side fault would.
      await context.query(`ALTER TABLE app.business_discord_jobs RENAME TO business_discord_jobs_unavailable`);
      await expect(message(context, id, 'SHIPPER')).resolves.toBeUndefined();
      const stored = await context.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.business_finance_messages WHERE request_id=$1::uuid AND sender_role='SHIPPER'`, [id]);
      expect(stored.rows[0]!.n).toBe(1);
    });
  });
});
