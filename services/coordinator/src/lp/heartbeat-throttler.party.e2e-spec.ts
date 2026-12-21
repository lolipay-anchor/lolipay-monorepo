import { INestApplication } from '@nestjs/common';
import { Keypair } from '@stellar/stellar-sdk';
import { randomBytes } from 'node:crypto';
import { bootAuthApp } from '../auth/auth-test-helpers';
import { PrismaService } from '../prisma/prisma.service';
import { HeartbeatThrottlerGuard } from './heartbeat-throttler.guard';
import { JwtService } from '@nestjs/jwt';
import { AppConfigService } from '../config/app-config.service';
import { jwtSignOptions } from '../auth/jwt-options';
import { Reflector } from '@nestjs/core';
import { ThrottlerStorageService } from '@nestjs/throttler';
import { RATE_LIMIT_POLICY } from '../app.module';

describe('the throttle guard asks the real database who is a party of an order', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let guard: any;
  const user = Keypair.random().publicKey();
  const provider = Keypair.random().publicKey();
  const stranger = Keypair.random().publicKey();
  let orderId: string;

  beforeAll(async () => {
    app = await bootAuthApp();
    prisma = app.get(PrismaService);
    guard = new HeartbeatThrottlerGuard(RATE_LIMIT_POLICY as any, new ThrottlerStorageService(), new Reflector());
    guard.cfg = app.get(AppConfigService);
    guard.prisma = prisma;
    const person = await prisma.person.create({ data: {} });
    const lpPerson = await prisma.person.create({ data: {} });
    const lp = await prisma.lp.create({
      data: { stellarAddress: provider, contact: 'party@test.com', liquidityProof: 'proof', personId: lpPerson.id },
    });
    const order = await prisma.order.create({
      data: {
        tradeId: randomBytes(32).toString('hex'),
        userAddress: user,
        personId: person.id,
        lpId: lp.id,
        flow: 'TOP_UP',
        rail: 'BANK',
        usdcAmount: 1_000_0000000n,
        fiatAmount: 16_000_000n,
        rateSnapshot: '16000',
        platformFeeBps: 30,
        lpFeeBps: 0,
        platformWallet: 'GPLATFORM',
        status: 'MATCHED',
        payDeadline: 9_999_999_999n,
        confirmDeadline: 9_999_999_999n,
        disputeDeadline: 9_999_999_999n,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    orderId = order.id;
  });

  afterAll(async () => {
    await app.close();
  });

  const tracker = (route: string, wallet: string, id = orderId) => {
    const cfg = app.get(AppConfigService);
    const token = new JwtService({ secret: cfg.jwtSecret }).sign({ sub: wallet, cls: 'session' }, { ...jwtSignOptions(cfg), algorithm: 'HS256' } as any);
    const [method, path] = route.split(' ');
    return guard.getTracker({
      ip: '203.0.113.9',
      method,
      headers: { authorization: `Bearer ${token}` },
      params: { id },
      route: { path },
    });
  };

  it.each(['GET /orders/:id', 'GET /orders/:id/tx/raise-dispute', 'POST /orders/:id/dispute', 'POST /orders/:id/dispute-evidence', 'POST /orders/:id/dispute-statement'])(
    '%s: the user and the provider are counted by wallet, a stranger and an unknown order by address',
    async (route) => {
      expect(await tracker(route, user)).toBe(`wallet:${user}`);
      expect(await tracker(route, provider)).toBe(`wallet:${provider}`);
      expect(await tracker(route, stranger)).not.toContain('wallet:');
      expect(await tracker(route, user, '00000000-0000-0000-0000-000000000000')).not.toContain('wallet:');
    },
  );
});
