import { describe, expect, it } from '@jest/globals';
import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ALLOW_ZALO_SESSION, AllowZaloSession } from './allow-zalo-session';
import { CLIENT_AUTH_SETTINGS, ClientAuthSettings } from '../client-auth/client-auth-policy';
import { ClientDeviceProofService } from '../client-device/client-device-proof-service';
import { AuthModule } from './auth.module';
import { OtpProvider } from './otp-provider';
import { SessionAuthGuard } from './session-auth.guard';
import { SessionService } from './session-service';

const BASE = { userId: 'u', sessionId: 's', activeRole: null, phoneNormalized: '+84987654321' };

function run(platform: string, app: string, androidEnabled: boolean | undefined) {
  const proofs: string[] = [];
  const sessions = { authenticate: async () => ({ ...BASE, platform, app }) } as unknown as SessionService;
  const proof = {
    verifyBearerRequest: async () => {
      proofs.push('verified');
    },
  } as unknown as ClientDeviceProofService;
  const settings = androidEnabled === undefined ? undefined : ({ androidEnabled, localWeb: true } as ClientAuthSettings);
  const guard = new SessionAuthGuard(sessions, proof, settings);
  const request = { headers: { authorization: `Bearer ${'A'.repeat(43)}` }, method: 'GET', originalUrl: '/x' };
  const context = { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
  return { result: guard.canActivate(context), proofs };
}

describe('SessionAuthGuard with the native gate (F1: legacy sessions under another label)', () => {
  it('gate on: a session labelled ANDROID/OTHER or IOS/FOOD is not served and no proof is needed to decide', async () => {
    for (const [platform, app] of [['ANDROID', 'OTHER'], ['IOS', 'FOOD']]) {
      await expect(run(platform, app, true).result).rejects.toMatchObject({ code: 'DEVICE_PROOF_REQUIRED' });
    }
  });

  it('gate on: a local web session is still served; a native session still needs its proof', async () => {
    await expect(run('WEB', 'FOOD', true).result).resolves.toBe(true);
    const native = run('ANDROID', 'FOOD', true);
    await expect(native.result).resolves.toBe(true);
    expect(native.proofs).toEqual(['verified']);
  });

  it('gate off: unchanged (web local compatibility)', async () => {
    await expect(run('WEB', 'FOOD', false).result).resolves.toBe(true);
    await expect(run('IOS', 'FOOD', undefined).result).resolves.toBe(true);
  });
});

function webRun(settings: ClientAuthSettings | undefined, platform = 'WEB') {
  const sessions = { authenticate: async () => ({ ...BASE, platform, app: 'FOOD' }) } as unknown as SessionService;
  const guard = new SessionAuthGuard(sessions, undefined, settings);
  const request = { headers: { authorization: `Bearer ${'A'.repeat(43)}` }, method: 'GET', originalUrl: '/x' };
  const context = { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
  return guard.canActivate(context);
}

describe('SessionAuthGuard and the WEB switch (same token, checked per request)', () => {
  const off = { androidEnabled: false, localWeb: false, webEnabled: false } as ClientAuthSettings;
  const on = { androidEnabled: false, localWeb: false, webEnabled: true } as ClientAuthSettings;

  it('serves a WEB session while CLIENT_AUTH_WEB_ENABLED is on and refuses it once the switch is off', async () => {
    await expect(webRun(on)).resolves.toBe(true);
    await expect(webRun(off)).rejects.toMatchObject({ code: 'DEVICE_PROOF_REQUIRED' });
  });

  it('refuses a WEB session when no settings are wired (fail closed)', async () => {
    await expect(webRun(undefined)).rejects.toMatchObject({ code: 'DEVICE_PROOF_REQUIRED' });
  });

  it('does not change an IOS session, whatever the WEB switch says', async () => {
    await expect(webRun(off, 'IOS')).resolves.toBe(true);
  });
});

describe('AuthModule exports for the guard built in other modules (F1 wiring)', () => {
  it('exports every provider SessionAuthGuard injects, including the native gate settings', () => {
    const dynamic = AuthModule.register({ otpProvider: {} as OtpProvider });
    const exported = dynamic.exports ?? [];
    for (const token of [SessionService, ClientDeviceProofService, CLIENT_AUTH_SETTINGS]) {
      expect(exported).toContain(token);
    }
  });
});

function zaloRun(over: { platform: string; app: string; authMethod: string }, allowed: boolean, androidEnabled = true) {
  const proofs: string[] = [];
  const sessions = { authenticate: async () => ({ ...BASE, ...over }) } as unknown as SessionService;
  const proof = {
    verifyBearerRequest: async () => {
      proofs.push('verified');
    },
  } as unknown as ClientDeviceProofService;
  const reflector = { getAllAndOverride: (key: string) => (key === ALLOW_ZALO_SESSION ? allowed : undefined) } as unknown as Reflector;
  const guard = new SessionAuthGuard(sessions, proof, { androidEnabled, localWeb: true } as ClientAuthSettings, reflector);
  const request = { headers: { authorization: `Bearer ${'A'.repeat(43)}` }, method: 'GET', originalUrl: '/x' } as Record<string, unknown>;
  const context = { switchToHttp: () => ({ getRequest: () => request }), getHandler: () => zaloRun, getClass: () => SessionAuthGuard } as unknown as ExecutionContext;
  return { result: guard.canActivate(context), proofs, request };
}

describe('SessionAuthGuard and Zalo Mini App sessions (default deny)', () => {
  const zalo = { platform: 'ZALO', app: 'FOOD', authMethod: 'ZALO_MINIAPP' };

  it('serves a Zalo session only on a handler that opted in, without any device proof', async () => {
    const allowed = zaloRun(zalo, true);
    await expect(allowed.result).resolves.toBe(true);
    expect(allowed.proofs).toEqual([]);
    expect(allowed.request.auth).toMatchObject({ platform: 'ZALO', authMethod: 'ZALO_MINIAPP' });
  });

  it('honours the opt-in only on the handler itself, never from class metadata', async () => {
    class Controller {
      plain(): void {}
      @AllowZaloSession()
      opted(): void {}
    }
    Reflect.defineMetadata(ALLOW_ZALO_SESSION, true, Controller);
    const guard = new SessionAuthGuard({ authenticate: async () => ({ ...BASE, ...zalo }) } as unknown as SessionService, undefined, undefined, new Reflector());
    const run = (handler: () => void): Promise<boolean> => {
      const request = { headers: { authorization: `Bearer ${'A'.repeat(43)}` } } as Record<string, unknown>;
      return guard.canActivate({ switchToHttp: () => ({ getRequest: () => request }), getHandler: () => handler, getClass: () => Controller } as unknown as ExecutionContext);
    };
    await expect(run(Controller.prototype.plain)).rejects.toMatchObject({ code: 'ZALO_SESSION_FORBIDDEN' });
    await expect(run(Controller.prototype.opted)).resolves.toBe(true);
  });

  it('refuses a Zalo session on every other handler, even with the native gate off', async () => {
    for (const androidEnabled of [true, false]) {
      const denied = zaloRun(zalo, false, androidEnabled);
      await expect(denied.result).rejects.toMatchObject({ code: 'ZALO_SESSION_FORBIDDEN' });
      expect(denied.request.auth).toBeUndefined();
    }
  });

  it.each([
    ['platform ZALO without the Zalo method', { platform: 'ZALO', app: 'FOOD', authMethod: 'PASSWORD' }],
    ['the Zalo method on another platform', { platform: 'ANDROID', app: 'FOOD', authMethod: 'ZALO_MINIAPP' }],
    ['the Zalo method on the SHIP app', { platform: 'ZALO', app: 'SHIP', authMethod: 'ZALO_MINIAPP' }],
    ['the Zalo method on WEB', { platform: 'WEB', app: 'FOOD', authMethod: 'ZALO_MINIAPP' }],
  ])('treats %s as an invalid session, also on an opted-in handler', async (_label, over) => {
    await expect(zaloRun(over, true).result).rejects.toMatchObject({ code: 'SESSION_INVALID' });
  });

  it('leaves the other session kinds unchanged', async () => {
    const reflectorOnly = zaloRun({ platform: 'IOS', app: 'FOOD', authMethod: 'PASSWORD' }, false, false);
    await expect(reflectorOnly.result).resolves.toBe(true);
  });
});
