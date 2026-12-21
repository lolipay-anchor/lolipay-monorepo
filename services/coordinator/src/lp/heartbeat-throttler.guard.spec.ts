import 'reflect-metadata';
import * as net from 'net';
import { Controller, Post, Get, HttpCode, Module, Global } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { configureHttp } from '../http-setup';
import { Keypair } from '@stellar/stellar-sdk';
import { Test } from '@nestjs/testing';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Throttle, ThrottlerGuard, ThrottlerModule, ThrottlerStorageService } from '@nestjs/throttler';
import { AppConfigService } from '../config/app-config.service';
import { ExecutionContext } from '@nestjs/common';
import { AppModule, RATE_LIMIT_POLICY } from '../app.module';
import { jwtSignOptions } from '../auth/jwt-options';
import { LpController } from './lp.controller';
import { HeartbeatThrottlerGuard, PARTY_COUNTED_ROUTES, WALLET_COUNTED_ROUTES } from './heartbeat-throttler.guard';
import { PrismaService } from '../prisma/prisma.service';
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

const USER = `G${'C'.repeat(55)}`;
const ORDERS: Record<string, { user: string; lp: string }> = { o1: { user: USER, lp: LP } };

function orderStore(orders = ORDERS) {
  const findFirst = jest.fn(async ({ where }: any) => {
    const o = orders[where.id];
    if (!o) return null;
    const matched = where.OR.some((c: any) => c.userAddress === o.user || c.lp?.stellarAddress === o.lp);
    return matched ? { id: where.id } : null;
  });
  return { order: { findFirst } } as any;
}

async function makeGuard(prisma: any = orderStore()) {
  const guard = new HeartbeatThrottlerGuard(RATE_LIMIT_POLICY as any, new ThrottlerStorageService(), new Reflector());
  (guard as any).cfg = cfg;
  (guard as any).prisma = prisma;
  await (guard as any).onModuleInit();
  return guard;
}

function ctx(method: string, url: string, authorization?: string, handler = 'heartbeat', routePath?: string, ip = IP): ExecutionContext {
  const headers: Record<string, string> = authorization ? { authorization } : {};
  return {
    getHandler: () => (LpController.prototype as any)[handler],
    getClass: () => LpController,
    switchToHttp: () => ({
      getRequest: () => ({ ip, method, originalUrl: url, headers, params: { id: url.split('/')[2] }, route: { path: routePath ?? url.split(/[?#]/)[0] } }),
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
  const methods: Record<number, string> = { 0: 'GET', 1: 'POST' };
  const routeOf = (controller: any, handler: string) =>
    `${methods[Reflect.getMetadata('method', controller.prototype[handler])]} /${Reflect.getMetadata('path', controller)}/${Reflect.getMetadata('path', controller.prototype[handler])}`;

  it('lists exactly the heartbeat, each equal to the route built from its controller metadata', () => {
    expect([...WALLET_COUNTED_ROUTES]).toEqual([routeOf(LpController, 'heartbeat')]);
  });

  it('lists exactly the five order routes a party uses, each equal to the route built from its controller metadata', () => {
    expect([...PARTY_COUNTED_ROUTES].sort()).toEqual(
      [
        routeOf(OrderController, 'getOne'),
        routeOf(OrderController, 'raiseDisputeTx'),
        routeOf(OrderController, 'postDispute'),
        routeOf(OrderController, 'uploadDisputeEvidence'),
        routeOf(OrderController, 'postDisputeStatement'),
      ].sort(),
    );
  });
});

describe('a dispute, its evidence and the order reads are counted by wallet only for a party of that order', () => {
  const at = (route: string, auth?: string, id = 'o1') => {
    const [method, path] = route.split(' ');
    return ctx(method, path.replace(':id', id), auth, 'heartbeat', path);
  };
  const routes = [...PARTY_COUNTED_ROUTES];

  it.each(routes)('%s: the user and the provider of the order are tracked as their wallets', async (route) => {
    const g = await makeGuard();
    expect(await trackerOf(g, at(route, `Bearer ${sign(USER)}`))).toBe(`wallet:${USER}`);
    expect(await trackerOf(g, at(route, `Bearer ${sign(LP)}`))).toBe(`wallet:${LP}`);
  });

  it.each(routes)('%s: a fresh wallet, and a party of another order, are counted by address', async (route) => {
    const g = await makeGuard();
    expect(await trackerOf(g, at(route, `Bearer ${sign(OTHER)}`))).toBe(IP);
    expect(await trackerOf(g, at(route, `Bearer ${sign(USER)}`, 'o2'))).toBe(IP);
  });

  it.each(routes)('%s: no token and a junk token are counted by address without a database read', async (route) => {
    const prisma = orderStore();
    const g = await makeGuard(prisma);
    expect(await trackerOf(g, at(route))).toBe(IP);
    expect(await trackerOf(g, at(route, 'Bearer not.a.token'))).toBe(IP);
    expect(await trackerOf(g, at(route, `Bearer ${sign(USER, 'x'.repeat(40))}`))).toBe(IP);
    expect(await trackerOf(g, at(route, `Bearer ${sign(USER, cfg.jwtSecret, cfg.jwtAudience, 'sep10')}`))).toBe(IP);
    expect(await trackerOf(g, at(route, `Bearer ${sign('not-an-address')}`))).toBe(IP);
    expect(prisma.order.findFirst).not.toHaveBeenCalled();
  });

  it.each(routes)('%s: a failing read is counted by address', async (route) => {
    const prisma = { order: { findFirst: jest.fn(async () => { throw new Error('db down'); }) } } as any;
    const g = await makeGuard(prisma);
    expect(await trackerOf(g, at(route, `Bearer ${sign(USER)}`))).toBe(IP);
  });

  it('asks about the order named in the path, by string, and for the wallet either as user or as provider', async () => {
    const prisma = orderStore();
    const g = await makeGuard(prisma);
    await trackerOf(g, at('POST /orders/:id/dispute', `Bearer ${sign(USER)}`));
    expect(prisma.order.findFirst).toHaveBeenCalledWith({
      where: { id: 'o1', OR: [{ userAddress: USER }, { lp: { stellarAddress: USER } }] },
      select: { id: true },
    });
  });

  it('turns a missing id into a string so an undefined filter cannot match any order', async () => {
    const prisma = orderStore();
    const g = await makeGuard(prisma);
    const c: any = at('POST /orders/:id/dispute', `Bearer ${sign(USER)}`);
    const req = c.switchToHttp().getRequest();
    delete req.params.id;
    expect(await (g as any).getTracker(req)).toBe(IP);
    expect(prisma.order.findFirst.mock.calls[0][0].where.id).toBe('undefined');
  });

  it('the evidence download and every other route stay counted by address', async () => {
    const prisma = orderStore();
    const g = await makeGuard(prisma);
    const auth = `Bearer ${sign(USER)}`;
    for (const r of ['GET /orders/:id/dispute-evidence', 'POST /orders/:id/proof', 'POST /orders/:id/cancel', 'GET /orders']) {
      expect(await trackerOf(g, at(r, auth))).toBe(IP);
    }
    expect(prisma.order.findFirst).not.toHaveBeenCalled();
  });

  it('the dispute and the order read keep separate counters for one party', async () => {
    const g = await makeGuard();
    const auth = `Bearer ${sign(USER)}`;
    for (let i = 0; i < 60; i++) await g.canActivate(beat(auth));
    await expect(g.canActivate(beat(auth))).rejects.toBeDefined();
    const real = at('POST /orders/:id/dispute', auth);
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
        { provide: PrismaService, useValue: orderStore() },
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
  @Post(':id/dispute') @Throttle({ default: { ttl: 60_000, limit: 10 } }) @HttpCode(200) dispute() { return 'dispute'; }
  @Post(':id/dispute-evidence') @Throttle({ default: { ttl: 60_000, limit: 10 } }) @HttpCode(200) evidence() { return 'evidence'; }
  @Post(':id/dispute-statement') @Throttle({ default: { ttl: 60_000, limit: 10 } }) @HttpCode(200) statement() { return 'statement'; }
  @Get(':id') one() { return 'order'; }
  @Get(':id/tx/raise-dispute') raiseTx() { return 'tx'; }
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
    @Module({
      providers: [
        { provide: AppConfigService, useValue: cfg },
        { provide: PrismaService, useValue: orderStore() },
      ],
      exports: [AppConfigService, PrismaService],
    })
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

  const rawGet = (port: number, target: string, forwardedFor: string, auth?: string) =>
    new Promise<string>((resolve, reject) => {
      const s = net.connect(port, '127.0.0.1', () =>
        s.write(`GET ${target} HTTP/1.1\r\nHost: x\r\nX-Forwarded-For: ${forwardedFor}\r\n${auth ? `Authorization: ${auth}\r\n` : ''}Connection: close\r\n\r\n`),
      );
      let body = '';
      s.on('data', (d) => (body += d));
      s.on('end', () => resolve(body.split(' ')[1]));
      s.on('error', reject);
    });

  const strangers = (n: number) => Array.from({ length: n }, () => `Bearer ${sign(Keypair.random().publicKey())}`);

  it.each([
    ['/orders/o1/dispute-evidence', 11, 10],
    ['/orders/o1/dispute-statement', 11, 10],
    ['/orders/o1/dispute', 11, 10],
  ])('%s: 10 fresh wallets from one address get no more than one address gets', async (target, each, allowed) => {
    const { app, port } = await boot();
    try {
      let accepted = 0;
      for (const auth of strangers(10)) {
        for (let i = 0; i < each; i++) {
          if ((await rawPost(port, target, '198.51.100.7', auth)) === '200') accepted++;
        }
      }
      expect(accepted).toBe(allowed);
    } finally {
      await app.close();
    }
  });

  it('a party counts by wallet on the dispute route, so one party cannot use up the address of the other', async () => {
    const { app, port } = await boot();
    try {
      let accepted = 0;
      for (const who of [USER, LP]) {
        for (let i = 0; i < 11; i++) {
          if ((await rawPost(port, '/orders/o1/dispute', '198.51.100.7', `Bearer ${sign(who)}`)) === '200') accepted++;
        }
      }
      expect(accepted).toBe(20);
    } finally {
      await app.close();
    }
  });

  it.each([
    ['GET', '/orders/o1'],
    ['GET', '/orders/o1/tx/raise-dispute'],
    ['POST', '/orders/o1/dispute'],
    ['POST', '/orders/o1/dispute-evidence'],
    ['POST', '/orders/o1/dispute-statement'],
  ])('%s %s: after 61 anonymous requests the user and the provider still get through and a fresh wallet is refused', async (method, target) => {
    const { app, port } = await boot();
    try {
      const call = (auth?: string) =>
        method === 'GET' ? rawGet(port, target, '198.51.100.7', auth) : rawPost(port, target, '198.51.100.7', auth);
      for (let i = 0; i < 61; i++) await call();
      expect(await call()).toBe('429');
      expect(await call(`Bearer ${sign(USER)}`)).toBe('200');
      expect(await call(`Bearer ${sign(LP)}`)).toBe('200');
      expect(await call(strangers(1)[0])).toBe('429');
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
