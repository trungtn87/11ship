import { EinvoiceClient } from './einvoice-client';
import { EinvoiceConfig } from './einvoice-config';
import { einvoiceReference } from './einvoice-payload';
import { EinvoiceJobUpdate } from './einvoice-repository';
import { completed } from './einvoice.service';
import { AdminJob } from './einvoice-admin-writer';

export type RecheckOutcome =
  | { readonly kind: 'SETTLED'; readonly update: EinvoiceJobUpdate }
  | { readonly kind: 'NOT_FOUND' }
  | { readonly kind: 'UNREACHABLE'; readonly code: string };

const unreachable = (error: unknown): { readonly kind: 'UNKNOWN'; readonly code: string } => ({ kind: 'UNKNOWN', code: error instanceof Error ? error.name.slice(0, 32) : 'ERROR' });

export async function askProvider(client: EinvoiceClient, config: EinvoiceConfig, job: AdminJob): Promise<RecheckOutcome> {
  const status = job.trackingCode === null ? null : await client.checkCreation(config, job.trackingCode).catch(unreachable);
  if (status?.kind === 'SUCCESS' && status.invoice.status === 'issued') {
    return { kind: 'SETTLED', update: completed(job, status.invoice) };
  }
  const found = await client.lookup(config, einvoiceReference(job.topupId)).catch(unreachable);
  if (found.kind === 'FOUND' && found.invoice.status === 'issued') {
    return { kind: 'SETTLED', update: completed(job, found.invoice) };
  }
  if (found.kind === 'FOUND' && found.invoice.status === 'cancelled') {
    return { kind: 'SETTLED', update: { state: 'MANUAL', error: 'INVOICE_CANCELLED' } };
  }
  if (found.kind === 'NOT_FOUND') {
    return { kind: 'NOT_FOUND' };
  }
  return { kind: 'UNREACHABLE', code: found.kind === 'UNKNOWN' ? found.code : 'PROVIDER_STATUS' };
}
