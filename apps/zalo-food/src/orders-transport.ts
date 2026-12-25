import { createTransport } from '../../client-shared/src/auth/transport.js';
import { Answer, OrderError, Sender } from './orders-api.js';

declare const __API_BASE__: string;

const transport = createTransport({ fetch: (input, init) => globalThis.fetch(input, init), baseUrl: __API_BASE__ });

export const sendReal: Sender = async (request) => {
  const result = await transport.send(request);
  if (result.kind === 'timeout') {
    throw new OrderError('timeout', undefined);
  }
  if (result.kind !== 'response') {
    throw new OrderError('network', undefined);
  }
  return { status: result.status, body: result.body };
};

export const sendPlain = (request: { readonly method: 'POST'; readonly path: string; readonly body: string }): Promise<Answer> => sendReal(request);
