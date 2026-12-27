import { Injectable } from '@nestjs/common';
import { EINVOICE_ENABLED } from '../../admin/system-settings/system-settings-constants';
import { SystemSettingsReader } from '../../admin/system-settings/system-settings-reader';
import { JsonObject } from '../../platform/idempotency/idempotency-executor';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { InvoiceBuyer, invoiceBuyerView } from './invoice-buyer';

export type InvoiceOwnerKind = 'DRIVER' | 'SHOP';

interface BuyerRow {
  buyer_type: 'personal' | 'company';
  name: string;
  national_id: string | null;
  tax_code: string | null;
  address: string;
  email: string | null;
}

const COLUMNS = 'b.buyer_type, b.name, b.national_id, b.tax_code, b.address, b.email';

const INSERT_SQL = `
  INSERT INTO app.topup_invoice_buyers (owner_kind, request_id, owner_id, user_id, buyer_type, name, national_id, tax_code, address, email)
  VALUES ($1, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7, $8, $9, $10)`;

const LAST_SQL = `
  SELECT ${COLUMNS} FROM app.topup_invoice_buyers b
   WHERE b.owner_kind = $1 AND b.owner_id = $2::uuid
   ORDER BY b.created_at DESC, b.request_id LIMIT 1`;

const FOR_REQUESTS_SQL = `SELECT b.request_id, ${COLUMNS} FROM app.topup_invoice_buyers b WHERE b.owner_kind = $1 AND b.request_id = ANY($2::uuid[])`;

const FOR_REQUEST_SQL = `SELECT ${COLUMNS} FROM app.topup_invoice_buyers b WHERE b.owner_kind = $1 AND b.request_id = $2::uuid`;

function buyerOf(row: BuyerRow): InvoiceBuyer {
  return row.buyer_type === 'personal'
    ? { type: 'personal', name: row.name, nationalId: row.national_id ?? '', address: row.address, email: row.email }
    : { type: 'company', name: row.name, taxCode: row.tax_code ?? '', address: row.address, email: row.email };
}

@Injectable()
export class TopupInvoiceBuyers {
  constructor(private readonly settings: SystemSettingsReader) {}

  async record(
    context: TransactionContext,
    input: { readonly kind: InvoiceOwnerKind; readonly requestId: string; readonly ownerId: string; readonly userId: string; readonly buyer: InvoiceBuyer | undefined },
  ): Promise<void> {
    if (input.buyer === undefined || !(await this.settings.stateIn(context, EINVOICE_ENABLED)).value) {
      return;
    }
    const buyer = input.buyer;
    await context.query(INSERT_SQL, [
      input.kind,
      input.requestId,
      input.ownerId,
      input.userId,
      buyer.type,
      buyer.name,
      buyer.type === 'personal' ? buyer.nationalId : null,
      buyer.type === 'company' ? buyer.taxCode : null,
      buyer.address,
      buyer.email,
    ]);
  }

  async promptState(context: TransactionContext, kind: InvoiceOwnerKind, ownerId: string): Promise<JsonObject> {
    const enabled = (await this.settings.stateIn(context, EINVOICE_ENABLED)).value;
    if (!enabled) {
      return { invoice_prompt_enabled: false, last_invoice_buyer: null };
    }
    const row = (await context.query<BuyerRow>(LAST_SQL, [kind, ownerId])).rows[0];
    return { invoice_prompt_enabled: true, last_invoice_buyer: row === undefined ? null : invoiceBuyerView(buyerOf(row)) };
  }

  async forRequest(context: TransactionContext, kind: InvoiceOwnerKind, requestId: string): Promise<InvoiceBuyer | undefined> {
    const row = (await context.query<BuyerRow>(FOR_REQUEST_SQL, [kind, requestId])).rows[0];
    return row === undefined ? undefined : buyerOf(row);
  }

  async forRequests(context: TransactionContext, kind: InvoiceOwnerKind, requestIds: readonly string[]): Promise<Map<string, InvoiceBuyer>> {
    const rows = (await context.query<BuyerRow & { request_id: string }>(FOR_REQUESTS_SQL, [kind, requestIds])).rows;
    return new Map(rows.map((row) => [row.request_id, buyerOf(row)]));
  }

  async eraseForUser(context: TransactionContext, userId: string): Promise<void> {
    await context.query('DELETE FROM app.topup_invoice_buyers WHERE user_id = $1::uuid', [userId]);
  }
}
