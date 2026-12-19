import 'reflect-metadata';
import * as net from 'net';
import { Controller, Post, HttpCode, Module, Global } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { configureHttp } from '../http-setup';
import { Keypair } from '@stellar/stellar-sdk';
import { Test } from '@nestjs/testing';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ThrottlerGuard, ThrottlerModule, ThrottlerStorageService } from '@nestjs/throttler';
import { AppConfigService } from '../config/app-config.service';
import { ExecutionContext } from '@nestjs/common';
import { AppModule, RATE_LIMIT_POLICY } from '../app.module';
import { jwtSignOptions } from '../auth/jwt-options';
import { LpController } from './lp.controller';
import { HeartbeatThrottlerGuard, WALLET_COUNTED_ROUTES } from './heartbeat-throttler.guard';
import { OrderController } from '../order/order.controller';

const LP = `G${'A'.repeat(55)}`;
const OTHER = `G${'B'.repeat(55)}`;
const IP = '203.0.113.9';
const cfg = { jwtSecret: 's'.repeat(40), jwtIssuer: 'https://lolipay.app', jwtAudience: 'lolipay-app', jwtTtl: 600, corsOrigins: [] } as any;
const sign = (sub: string, secret = cfg.jwtSecret, audience = cfg.jwtAudience, cls = 'session') =>
  new JwtService({ secret }).sign(
    { sub, cls },
    { ...jwtSignOptions(cfg), audience, algorithm: 'HS256' },
  );

async function makeGuard() {
  const guard = new HeartbeatThrottlerGuard(RATE_LIMIT_POLICY as any, new ThrottlerStorageService(), new Reflector());
  (guard as any).cfg = cfg;
  await (guard as any).onModuleInit();
  return guard;
}

function ctx(method: string, url: string, authorization?: string, handler = 'heartbeat', routePath?: string, ip = IP): ExecutionContext {
  const headers: Record<string, string> = authorization ? { authorization } : {};
  return {
    getHandler: () => (LpController.prototype as any)[handler],
    getClass: () => LpController,
    switchToHttp: () => ({
      getRequest: () => ({ ip, method, originalUrl: url, headers, route: { path: routePath ?? url.split(/[?#]/)[0] } }),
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
    ['a SEP-10 token for the provider account', `Bearer ${sign(LP, cfg.jwtSecret, cfg.jwtAudience, 'sep10')}`],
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

  it('a request routed to another handler is counted by address even if its text mentions the heartbeat path', async () => {
    const g = await makeGuard();
    const auth = `Bearer ${sign(LP)}`;
    expect(await trackerOf(g, ctx('POST', '/orders#/lp/heartbeat', auth, 'heartbeat', '/orders'))).toBe(IP);
  });

  it('counts addresses exactly as the stock guard does, so a change in its IPv6 grouping is followed', async () => {
    const g = await makeGuard();
    const stock: any = new ThrottlerGuard(RATE_LIMIT_POLICY as any, new ThrottlerStorageService(), new Reflector());
    await stock.onModuleInit();
    const v6 = '2001:db8:1:2::7';
    for (const c of [ctx('POST', '/orders', undefined, 'heartbeat', '/orders', v6), beat(undefined)]) {
      const req = c.switchToHttp().getRequest();
      expect(await (g as any).getTracker({ ...req, ip: v6 })).toBe(await stock.getTracker({ ...req, ip: v6 }));
    }
    expect(await (g as any).getTracker({ ...beat().switchToHttp().getRequest(), ip: '2001:db8:1:2::9' })).toBe(
      await (g as any).getTracker({ ...beat().switchToHttp().getRequest(), ip: '2001:db8:1:2::a' }),
    );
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

describe('the routes counted by wallet are the routes the controllers really serve', () => {
  const routeOf = (controller: any, handler: string) =>
    `${Reflect.getMetadata('method', controller.prototype[handler]) === 1 ? 'POST' : '?'} /${Reflect.getMetadata('path', controller)}/${Reflect.getMetadata('path', controller.prototype[handler])}`;

  it('lists exactly the heartbeat and the two dispute posts, each equal to the route built from its controller metadata', () => {
    expect([...WALLET_COUNTED_ROUTES].sort()).toEqual(
      [
        routeOf(LpController, 'heartbeat'),
        routeOf(OrderController, 'postDispute'),
        routeOf(OrderController, 'uploadDisputeEvidence'),
      ].sort(),
    );
  });
});

describe('the dispute and its evidence are counted by wallet too', () => {
  const dispute = (auth?: string, method = 'POST', path = '/orders/:id/dispute') =>
    ctx(method, path.replace(':id', 'o1'), auth, 'heartbeat', path);

  it.each(['/orders/:id/dispute', '/orders/:id/dispute-evidence'])('%s with a verified session token is tracked as its wallet', async (path) => {
    const g = await makeGuard();
    expect(await trackerOf(g, dispute(`Bearer ${sign(LP)}`, 'POST', path))).toBe(`wallet:${LP}`);
  });

  it.each([
    ['no header', undefined],
    ['junk', 'Bearer not.a.token'],
    ['signed with another secret', `Bearer ${sign(LP, 'x'.repeat(40))}`],
    ['a SEP-10 token', `Bearer ${sign(LP, cfg.jwtSecret, cfg.jwtAudience, 'sep10')}`],
    ['a subject that is not an address', `Bearer ${sign('not-an-address')}`],
  ])('%s is counted by address', async (_l, auth) => {
    const g = await makeGuard();
    expect(await trackerOf(g, dispute(auth as string | undefined))).toBe(IP);
  });

  it('the evidence download and every other route stay counted by address', async () => {
    const g = await makeGuard();
    const auth = `Bearer ${sign(LP)}`;
    expect(await trackerOf(g, dispute(auth, 'GET', '/orders/:id/dispute-evidence'))).toBe(IP);
    expect(await trackerOf(g, dispute(auth, 'POST', '/orders/:id/proof'))).toBe(IP);
    expect(await trackerOf(g, dispute(auth, 'POST', '/orders/:id/cancel'))).toBe(IP);
  });

  it('the heartbeat and the dispute keep separate counters for one wallet', async () => {
    const g = await makeGuard();
    const auth = `Bearer ${sign(LP)}`;
    for (let i = 0; i < 60; i++) await g.canActivate(beat(auth));
    await expect(g.canActivate(beat(auth))).rejects.toBeDefined();
    const real = dispute(auth);
    const onOrders = {
      ...real,
      getHandler: () => (OrderController.prototype as any).postDispute,
      getClass: () => OrderController,
    } as unknown as ExecutionContext;
    await expect(g.canActivate(onOrders)).resolves.toBe(true);
  });
});

describe('the guard gets its configuration injected when Nest builds it', () => {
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

@Controller('lp')
class HeartbeatStub {
  @Post('heartbeat') @HttpCode(200) beat() { return 'beat'; }
}
@Controller('orders')
class OrdersStub {
  @Post() @HttpCode(200) create() { return 'order'; }
  @Post(':id/dispute') @HttpCode(200) dispute() { return 'dispute'; }
  @Post(':id/dispute-evidence') @HttpCode(200) evidence() { return 'evidence'; }
}

function rawPost(port: number, target: string, forwardedFor: string, auth?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1', () =>
      s.write(`POST ${target} HTTP/1.1\r\nHost: x\r\nX-Forwarded-For: ${forwardedFor}\r\n${auth ? `Authorization: ${auth}\r\n` : ''}Content-Length: 0\r\nConnection: close\r\n\r\n`),
    );
    let body = '';
    s.on('data', (d) => (body += d));
    s.on('end', () => resolve(body.split(' ')[1]));
    s.on('error', reject);
  });
}

describe('over real HTTP with one trusted proxy', () => {
  async function boot() {
    @Global()
    @Module({ providers: [{ provide: AppConfigService, useValue: cfg }], exports: [AppConfigService] })
    class ConfigStub {}
    const mod = await Test.createTestingModule({
      imports: [ConfigStub, ThrottlerModule.forRoot(RATE_LIMIT_POLICY)],
      controllers: [HeartbeatStub, OrdersStub],
      providers: [{ provide: APP_GUARD, useClass: HeartbeatThrottlerGuard }],
    }).compile();
    const app = mod.createNestApplication({ bodyParser: false });
    configureHttp(app);
    await app.listen(0, '127.0.0.1');
    return { app, port: (app.getHttpServer().address() as any).port as number };
  }

  it('two addresses in one IPv6 /64 share one counter', async () => {
    const { app, port } = await boot();
    try {
      let accepted = 0;
      for (let i = 0; i < 100; i++) {
        if ((await rawPost(port, '/orders', `2001:db8:1:2::${(i + 1).toString(16)}`)) === '200') accepted++;
      }
      expect(accepted).toBe(60);
    } finally {
      await app.close();
    }
  });

  it('a request line that only mentions the heartbeat path after a # is counted by address, not by wallet', async () => {
    const { app, port } = await boot();
    try {
      let accepted = 0;
      for (let w = 0; w < 4; w++) {
        const auth = `Bearer ${sign(Keypair.random().publicKey())}`;
        for (let i = 0; i < 61; i++) {
          if ((await rawPost(port, '/orders#/lp/heartbeat', '198.51.100.7', auth)) === '200') accepted++;
        }
      }
      expect(accepted).toBe(60);
    } finally {
      await app.close();
    }
  });

  it.each(['/orders/o1/dispute', '/orders/o1/dispute-evidence'])('%s is counted by wallet over real routing, and a forged token cannot pick a counter', async (target) => {
    const { app, port } = await boot();
    try {
      const auth = `Bearer ${sign(LP)}`;
      let accepted = 0;
      for (let i = 0; i < 70; i++) {
        if ((await rawPost(port, target, `198.51.100.${i + 1}`, auth)) === '200') accepted++;
      }
      expect(accepted).toBe(60);
      const forged = `Bearer ${sign(LP, 'x'.repeat(40))}`;
      expect(await rawPost(port, target, '203.0.113.200', forged)).toBe('200');
    } finally {
      await app.close();
    }
  });

  it('junk tokens from the provider address do not stop its own beat', async () => {
    const { app, port } = await boot();
    try {
      for (let i = 0; i < 61; i++) await rawPost(port, '/lp/heartbeat', '198.51.100.9');
      expect(await rawPost(port, '/lp/heartbeat', '198.51.100.9')).toBe('429');
      expect(await rawPost(port, '/lp/heartbeat', '198.51.100.9', `Bearer ${sign(LP)}`)).toBe('200');
    } finally {
      await app.close();
    }
  });
});

describe('the application registers the heartbeat guard as its global guard', () => {
  it('names HeartbeatThrottlerGuard under APP_GUARD in AppModule', () => {
    expect(Reflect.getMetadata('providers', AppModule)).toContainEqual({
      provide: APP_GUARD,
      useClass: HeartbeatThrottlerGuard,
    });
  });
});
