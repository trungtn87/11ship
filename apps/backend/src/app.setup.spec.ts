import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { Controller, HttpCode, INestApplication, Post, Req } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { configureApp } from './app.setup';
import { JsonLogger } from './platform/logging/json-logger';
import { APP_LOGGER } from './platform/logging/logging.module';

@Controller()
class EchoController {
  @Post(['finance/me/requests/x/read', 'account/deletion/code', 'ops/client/logs', 'ops/client/version'])
  @HttpCode(200)
  echo(@Req() request: { rawBody?: Buffer }) {
    return { raw: request.rawBody?.toString('utf8') ?? null };
  }
}

describe('raw body capture for device signatures', () => {
  let app: INestApplication;
  let base: string;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [EchoController],
      providers: [{ provide: APP_LOGGER, useValue: new JsonLogger(() => undefined) }],
    }).compile();
    app = module.createNestApplication({ logger: false });
    configureApp(app);
    app.use('/styles.css', (_request: unknown, response: { statusCode: number; end(): void }) => {
      response.statusCode = 405;
      response.end();
    });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });

  afterAll(async () => { await app?.close(); });

  const post = (path: string, body: string) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body });

  it.each(['/v1/finance/me/requests/x/read', '/v1/account/deletion/code', '/v1/ops/client/logs', '/v1/ops/client/version'])('keeps the exact signed bytes on %s', async (path) => {
    const body = '{ "seen" : true }';
    const response = await post(path, body);
    expect(await response.json()).toEqual({ raw: body });
  });

  it('leaves bodies outside the API prefix to the handlers mounted after it', async () => {
    expect((await post('/styles.css', '{"broken":')).status).toBe(405);
    expect((await post('/v1/account/deletion/code', '{"broken":')).status).toBe(400);
  });
});
