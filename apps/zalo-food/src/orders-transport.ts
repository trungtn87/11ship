import { createTransport } from '../../client-shared/src/auth/transport.js';
import { Answer, OrderError, Sender } from './orders-api.js';
import { mockOrdersAnswer } from './mock-orders.js';

declare const __API_BASE__: string;
declare const __MOCK_BUILD__: boolean;

const transport = createTransport({ fetch: (input, init) => globalThis.fetch(input, init), baseUrl: __API_BASE__, maxResponseChars: 1_000_000 });

export const sendReal: Sender = async (request) => {
  if (__MOCK_BUILD__ && mockOrdersAnswer !== undefined) {
    return mockOrdersAnswer(request, Date.now());
  }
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
