import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ThrottlerModule, ThrottlerStorageService } from '@nestjs/throttler';
import { AppConfigService } from '../config/app-config.service';
import { ExecutionContext } from '@nestjs/common';
import { RATE_LIMIT_POLICY } from '../app.module';
import { jwtSignOptions } from '../auth/jwt-options';
import { LpController } from './lp.controller';
import { HeartbeatThrottlerGuard } from './heartbeat-throttler.guard';

const LP = `G${'A'.repeat(55)}`;
const OTHER = `G${'B'.repeat(55)}`;
const IP = '203.0.113.9';
const cfg = { jwtSecret: 's'.repeat(40), jwtIssuer: 'https://lolipay.app', jwtAudience: 'lolipay-app', jwtTtl: 600 } as any;
const sign = (sub: string, secret = cfg.jwtSecret, audience = cfg.jwtAudience) =>
  new JwtService({ secret }).sign(
    { sub, cls: 'session' },
    { ...jwtSignOptions(cfg), audience, algorithm: 'HS256' },
  );

async function makeGuard() {
  const guard = new HeartbeatThrottlerGuard(RATE_LIMIT_POLICY as any, new ThrottlerStorageService(), new Reflector());
  (guard as any).cfg = cfg;
  await (guard as any).onModuleInit();
  return guard;
}

function ctx(method: string, url: string, authorization?: string, handler = 'heartbeat'): ExecutionContext {
  const headers: Record<string, string> = authorization ? { authorization } : {};
  return {
    getHandler: () => (LpController.prototype as any)[handler],
    getClass: () => LpController,
    switchToHttp: () => ({
      getRequest: () => ({ ip: IP, method, originalUrl: url, headers }),
      getResponse: () => ({ header: () => undefined }),
    }),
  } as unknown as ExecutionContext;
}

const beat = (auth?: string) => ctx('POST', '/lp/heartbeat', auth);
const trackerOf = (guard: any, c: ExecutionContext) => guard.getTracker(c.switchToHttp().getRequest());

describe('the heartbeat is counted by wallet when the token verifies, by address otherwise', () => {
  it('a token that verifies is tracked as its wallet', async () => {
    const g = await makeGuard();
    expect(await trackerOf(g, beat(`Bearer ${sign(LP)}`))).toBe(`wallet:${LP}`);
  });

  it.each([
    ['no header', undefined],
    ['junk', 'Bearer not.a.token'],
    ['wrong scheme', 'Basic abc'],
    ['signed with another secret', `Bearer ${sign(LP, 'x'.repeat(40))}`],
    ['subject that is not an address', `Bearer ${sign('not-an-address')}`],
    ['expired', `Bearer ${new JwtService({ secret: cfg.jwtSecret }).sign({ sub: LP, cls: 'session' }, { issuer: jwtSignOptions(cfg).issuer, audience: cfg.jwtAudience, expiresIn: -10 })}`],
    ['wrong audience', `Bearer ${sign(LP, cfg.jwtSecret, 'other')}`],
  ])('%s falls back to the address', async (_l, auth) => {
    const g = await makeGuard();
    expect(await trackerOf(g, beat(auth as string | undefined))).toBe(IP);
  });

  it('every other route stays counted by address even with a valid token, so a wallet cannot multiply its limit', async () => {
    const g = await makeGuard();
    const auth = `Bearer ${sign(LP)}`;
    expect(await trackerOf(g, ctx('POST', '/lp/availability', auth))).toBe(IP);
    expect(await trackerOf(g, ctx('GET', '/lp/heartbeat', auth))).toBe(IP);
    expect(await trackerOf(g, ctx('POST', '/orders', auth))).toBe(IP);
  });

  it('junk tokens from the provider address are still limited, and the provider own beat still passes after them', async () => {
    const g = await makeGuard();
    let junkRefused = 0;
    for (let i = 0; i < 70; i++) {
      try {
        await g.canActivate(beat(`Bearer junk${i}`));
      } catch {
        junkRefused++;
      }
    }
    expect(junkRefused).toBeGreaterThan(0);
    await expect(g.canActivate(beat(`Bearer ${sign(LP)}`))).resolves.toBe(true);
  });

  it('a wallet still has its own limit, and another wallet from the same address is unaffected', async () => {
    const g = await makeGuard();
    let refused = 0;
    for (let i = 0; i < 70; i++) {
      try {
        await g.canActivate(beat(`Bearer ${sign(LP)}`));
      } catch {
        refused++;
      }
    }
    expect(refused).toBeGreaterThan(0);
    await expect(g.canActivate(beat(`Bearer ${sign(OTHER)}`))).resolves.toBe(true);
  });
});

describe('the guard is wired through Nest the way the application registers it', () => {
  it('gets its configuration injected and tracks a verified token as its wallet', async () => {
    const mod = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(RATE_LIMIT_POLICY)],
      providers: [
        { provide: AppConfigService, useValue: cfg },
        HeartbeatThrottlerGuard,
      ],
    }).compile();
    const guard = mod.get(HeartbeatThrottlerGuard);
    expect(await trackerOf(guard, beat(`Bearer ${sign(LP)}`))).toBe(`wallet:${LP}`);
    await mod.close();
  });
});
