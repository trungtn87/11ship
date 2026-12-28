import { INestApplication } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { activationTransportMiddleware } from './admin/admin-activation/admin-activation.controller';
import { ACTIVATION_ROUTE_PREFIX } from './admin/admin-activation/admin-activation-constants';
import { ADMIN_AUTH_ROUTE_PREFIX, ADMIN_ROUTE_PREFIX, adminTransportMiddleware } from './platform/http/admin-transport.middleware';
import {
  CLIENT_AUTH_ROUTE_PREFIX,
  CLIENT_PROFILE_ROUTE_PREFIXES,
  clientAuthTransportMiddleware,
} from './platform/http/client-auth-transport.middleware';
import { ACCOUNT_RECOVERY_ROUTE_PREFIX } from './accounts/account-recovery/account-recovery-constants';
import { DELETE_ACCOUNT_PAGE_PATH } from './accounts/account-deletion/account-deletion-page';
import { isPublicTrackingPath } from './orders-delivery/delivery/delivery-share-link';
import { TERMS_PAGE_PATH } from './platform/legal/terms-page';
import { PRIVACY_PAGE_PATH } from './platform/legal/privacy-page';
import { AllExceptionsFilter } from './platform/http/all-exceptions.filter';
import { createRequestContextMiddleware } from './platform/http/request-context.middleware';
import { CLIENT_WEB_CORS_PREFIXES, clientWebCorsMiddleware } from './platform/http/client-web-cors';
import { onlyZaloOrderRoutes, ZALO_CORS_PREFIXES, ZALO_ORDER_CORS_PREFIX, zaloAllowedOrigins } from './platform/http/zalo-cors';
import { APP_CONFIG, AppConfig } from './platform/config/app-config';
import { ClientWebConfig } from './platform/config/client-web-config';
import { JsonLogger } from './platform/logging/json-logger';
import { APP_LOGGER } from './platform/logging/logging.module';

export const GLOBAL_PREFIX = 'v1';

const PUBLIC_DELETE_PAGE = new RegExp(`^/${DELETE_ACCOUNT_PAGE_PATH}(?:/(?:app\\.js|app\\.css)?)?(?:\\?.*)?$`);

const PUBLIC_ZALO_SHORT_LINK = /^\/zl\//;
const PUBLIC_TERMS_PAGE = new RegExp(`^/${TERMS_PAGE_PATH}/?(?:\\?.*)?$`);
const PUBLIC_PRIVACY_PAGE = new RegExp(`^/${PRIVACY_PAGE_PATH}/?(?:\\?.*)?$`);

export function configureApp(app: INestApplication): void {
  const logger = app.get<JsonLogger>(APP_LOGGER);
  app.use(createRequestContextMiddleware(logger));
  const clientWeb = clientWebConfigOf(app);
  if (clientWeb !== undefined) {
    for (const prefix of CLIENT_WEB_CORS_PREFIXES) {
      app.use(`/${GLOBAL_PREFIX}/${prefix}`, clientWebCorsMiddleware(clientWeb));
    }
  }
  const zaloOrigins = zaloAllowedOrigins(process.env);
  if (zaloOrigins !== undefined) {
    for (const prefix of ZALO_CORS_PREFIXES) {
      app.use(`/${GLOBAL_PREFIX}/${prefix}`, clientWebCorsMiddleware({ allowedOrigins: zaloOrigins }));
    }
    app.use(`/${GLOBAL_PREFIX}/${ZALO_ORDER_CORS_PREFIX}`, onlyZaloOrderRoutes(clientWebCorsMiddleware({ allowedOrigins: zaloOrigins })));
  }
  app.use(`/${GLOBAL_PREFIX}/${ACTIVATION_ROUTE_PREFIX}`, activationTransportMiddleware);
  app.use(`/${GLOBAL_PREFIX}/${ADMIN_AUTH_ROUTE_PREFIX}`, adminTransportMiddleware);
  app.use(`/${GLOBAL_PREFIX}/${ADMIN_ROUTE_PREFIX}`, adminTransportMiddleware);
  app.use(`/${GLOBAL_PREFIX}/${CLIENT_AUTH_ROUTE_PREFIX}`, clientAuthTransportMiddleware);
  app.use(`/${GLOBAL_PREFIX}/${ACCOUNT_RECOVERY_ROUTE_PREFIX}`, clientAuthTransportMiddleware);
  app.use(`/${GLOBAL_PREFIX}/account-deletion`, clientAuthTransportMiddleware);
  app.use(`/${GLOBAL_PREFIX}/admin-recovery`, clientAuthTransportMiddleware);
  app.use(`/${GLOBAL_PREFIX}/sms-gateway`, clientAuthTransportMiddleware);
  app.use(`/${GLOBAL_PREFIX}/ops`, clientAuthTransportMiddleware);
  app.use(`/${GLOBAL_PREFIX}/app-updates`, clientAuthTransportMiddleware);
  app.use(`/${GLOBAL_PREFIX}/shop/me`, clientAuthTransportMiddleware);
  app.use(`/${GLOBAL_PREFIX}/zalo`, clientAuthTransportMiddleware);
  for (const prefix of CLIENT_PROFILE_ROUTE_PREFIXES) {
    app.use(`/${GLOBAL_PREFIX}/${prefix}`, clientAuthTransportMiddleware);
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const express: { json(options: { limit?: string; verify: (request: { rawBody?: Buffer }, response: unknown, buffer: Buffer) => void }): never } = require('express');
  const rawCapturingParser = express.json({
    verify: (request, _response, buffer) => {
      request.rawBody = Buffer.from(buffer);
    },
  }) as unknown as (request: unknown, response: unknown, next: (error?: unknown) => void) => void;
  const captureRawBody = (request: unknown, response: unknown, next: (error?: unknown) => void): void => rawCapturingParser(request, response, next);
  const profileParser = (limit: string) => express.json({
    limit,
    verify: (request, _response, buffer) => { request.rawBody = Buffer.from(buffer); },
  }) as unknown as (request: unknown, response: unknown, next: (error?: unknown) => void) => void;
  for (const [path, parser] of [
    [/^\/v1\/onboarding\/shop\/profile\/?$/, profileParser('2mb')],
    [/^\/v1\/shop\/me\/profile\/?$/, profileParser('3mb')],
  ] as const) {
    app.use(path, (request: { method: string }, response: unknown, next: (error?: unknown) => void) => {
      if (request.method === 'PUT') parser(request, response, next);
      else next();
    });
  }
  const evidenceParser = express.json({
    limit: '7.5mb',
    verify: (request, _response, buffer) => {
      request.rawBody = Buffer.from(buffer);
    },
  }) as unknown as (request: unknown, response: unknown, next: (error?: unknown) => void) => void;
  const captureEvidenceBody = (request: unknown, response: unknown, next: (error?: unknown) => void): void => evidenceParser(request, response, next);
  for (const route of ['admin/compliance/documents', 'customers/me/complaints/attachments', 'shop/me/complaints/attachments', 'driver/complaints/attachments']) {
    app.use(`/${GLOBAL_PREFIX}/${route}`, captureEvidenceBody);
  }
  for (const route of ['driver/complaints', 'driver/reviews']) {
    app.use(`/${GLOBAL_PREFIX}/${route}`, clientAuthTransportMiddleware);
  }
  app.use(`/${GLOBAL_PREFIX}/auth`, captureRawBody);
  app.use(`/${GLOBAL_PREFIX}/${CLIENT_AUTH_ROUTE_PREFIX}`, captureRawBody);
  app.use(`/${GLOBAL_PREFIX}/customer/me/profile`, captureRawBody);
  app.use(`/${GLOBAL_PREFIX}/customers/me`, captureRawBody);
  app.use(`/${GLOBAL_PREFIX}/integrations/sepay`, captureRawBody);
  const pictureParser = express.json({
    limit: '3.5mb',
    verify: (request, _response, buffer) => {
      request.rawBody = Buffer.from(buffer);
    },
  }) as unknown as (request: unknown, response: unknown, next: (error?: unknown) => void) => void;
  const capturePictureBody = (request: unknown, response: unknown, next: (error?: unknown) => void): void => pictureParser(request, response, next);
  app.use(`/${GLOBAL_PREFIX}/onboarding/shop/profile`, capturePictureBody);
  app.use(`/${GLOBAL_PREFIX}/shop/me/profile`, capturePictureBody);
  app.use(`/${GLOBAL_PREFIX}/onboarding`, captureRawBody);
  app.use(`/${GLOBAL_PREFIX}/market`, clientAuthTransportMiddleware);
  app.use(`/${GLOBAL_PREFIX}/market/listings`, capturePictureBody);
  app.use(`/${GLOBAL_PREFIX}/shop/me/menu/images`, capturePictureBody);
  app.use(`/${GLOBAL_PREFIX}/shop/me`, captureRawBody);
  app.use(`/${GLOBAL_PREFIX}/driver`, captureRawBody);
  app.use(`/${GLOBAL_PREFIX}/notifications`, clientAuthTransportMiddleware);
  app.use(`/${GLOBAL_PREFIX}/notifications`, captureRawBody);
  app.use(`/${GLOBAL_PREFIX}`, captureRawBody);
  app.use((req: { url?: string }, _res: unknown, next: () => void) => {
    if (typeof req.url === 'string' && (isPublicTrackingPath(req.url) || PUBLIC_ZALO_SHORT_LINK.test(req.url) || PUBLIC_DELETE_PAGE.test(req.url) || PUBLIC_TERMS_PAGE.test(req.url) || PUBLIC_PRIVACY_PAGE.test(req.url))) {
      req.url = `/${GLOBAL_PREFIX}${req.url}`;
    }
    next();
  });
  app.setGlobalPrefix(GLOBAL_PREFIX);
  app.useGlobalFilters(new AllExceptionsFilter(app.get(HttpAdapterHost), logger));
}

function clientWebConfigOf(app: INestApplication): ClientWebConfig | undefined {
  try {
    return app.get<AppConfig>(APP_CONFIG, { strict: false }).clientWeb;
  } catch {
    return undefined;
  }
}
