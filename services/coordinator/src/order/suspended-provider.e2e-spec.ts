import { unfundedSignerRead } from '../sep10/horizon.fake';
import { AccountSignersService } from '../sep10/account-signers.service';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { Keypair } from '@stellar/stellar-sdk';
import { createHash } from 'crypto';
import { seedVerifiedProvider } from '../../test/e2e-provider';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { StellarReadService } from '../stellar/stellar-read.service';
import { onChainTradeFor } from './test-helpers';
import { PRICE_ADAPTER } from '../rate/rate.module';
import { ThrottlerStorage } from '@nestjs/throttler';
import { ObjectStorageService } from '../storage/object-storage.service';
import { MaintenanceService } from '../maintenance/maintenance.service';
import { invalidateAllConfigCaches } from '../config/config-cache';

const noopStorage = {
  increment: async () => ({ totalHits: 0, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 }),
};
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 0)]);
const PASSPHRASE = 'Test SDF Network ; September 2015';
const ACCOUNT_TEXT = 'BNI 7777-secret-account';

async function mintJwt(app: INestApplication, kp: Keypair): Promise<string> {
  const ch = await request(app.getHttpServer()).post('/auth/challenge').send({ address: kp.publicKey() }).expect(201);
  const payload = Buffer.concat([Buffer.from('Stellar Signed Message:\n', 'utf8'), Buffer.from(ch.body.nonce, 'utf8')]);
  const signature = Buffer.from(kp.sign(createHash('sha256').update(payload).digest())).toString('base64');
  const res = await request(app.getHttpServer())
    .post('/auth/verify')
    .send({ address: kp.publicKey(), nonce: ch.body.nonce, signature })
    .expect(201);
  return res.body.jwt as string;
}

describe('a stood-down provider finishes what has money in it and takes on nothing new (e2e, real guards)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const chain: Record<string, string> = {};
  const userKp = Keypair.random();
  const strangerKp = Keypair.random();
  let userJwt: string;
  let strangerJwt: string;

  const stellarMock = {
    isEligible: jest.fn().mockResolvedValue(true),
    getStakeInfo: jest.fn().mockResolvedValue({ staked: '1000000000000', unbonding: '0', unbond_available_at: 0, min_stake: '1', eligible: true }),
    getTradeStatus: jest.fn(),
    getTradeStatusStrict: jest.fn().mockResolvedValue(null),
    hasUsdcTrustline: jest.fn().mockResolvedValue(true),
    buildMarkFiatPaidTx: jest.fn().mockResolvedValue({ xdr: 'mark-paid-xdr', networkPassphrase: PASSPHRASE }),
    buildConfirmReleaseTx: jest.fn().mockResolvedValue({ xdr: 'release-xdr', networkPassphrase: PASSPHRASE }),
  };

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AccountSignersService)
      .useValue(unfundedSignerRead())
      .overrideProvider(PRICE_ADAPTER)
      .useValue({ name: 'fake', fetchPrices: jest.fn().mockResolvedValue({ IDR: '16000' }) })
      .overrideProvider(StellarReadService)
      .useValue(stellarMock)
      .overrideProvider(ThrottlerStorage)
      .useValue(noopStorage)
      .compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
    prisma = mod.get(PrismaService);
    await mod.get(ObjectStorageService).ensureBucket();

    const readChain = async (_c: string, tid: string) =>
      onChainTradeFor(await prisma.order.findUnique({ where: { tradeId: tid } }), chain[tid] ?? 'FUNDED') as any;
    stellarMock.getTradeStatus.mockImplementation(readChain);
    stellarMock.getTradeStatusStrict.mockImplementation(readChain);

    const cfg = {
      spreadBps: 150, platformFeeBps: 30, lpFeeBps: 120, minOrder: 50_000_000n, maxOrder: 10_000_000_000n, paused: false,
      dailyLimitByTier: { BRONZE: 1000000, SILVER: 1000000, TRUSTED: 1000000, GOLD: 1000000 },
      payWindowSecs: 1800, confirmWindowSecs: 1800, disputeWindowSecs: 7200, postSettleDisputeWindowSecs: 3600,
      requireProof: true, platformWallet: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
    };
    await prisma.config.upsert({ where: { id: 1 }, update: cfg, create: { id: 1, ...cfg } });
    invalidateAllConfigCaches();

    const person = await prisma.person.create({ data: {} });
    await prisma.walletLink.upsert({
      where: { stellarAddress: userKp.publicKey() },
      update: { personId: person.id, status: 'ACTIVE' },
      create: { stellarAddress: userKp.publicKey(), personId: person.id, authMethod: 'SEP53' },
    });
    await prisma.kycVerification.create({
      data: { customerRef: userKp.publicKey(), personId: person.id, status: 'ACCEPTED', screenedAt: new Date(), verifiedAt: new Date(), deliveredAt: new Date() },
    });
    userJwt = await mintJwt(app, userKp);
    strangerJwt = await mintJwt(app, strangerKp);
  });

  afterAll(async () => {
    await app.close();
  });

  async function scenario(standing: 'SUSPENDED' | 'REVOKED' | 'SUSPENDED_REJECTED') {
    await prisma.order.deleteMany({});
    await prisma.paymentMethod.deleteMany({});
    await prisma.lp.deleteMany({});
    const lpKp = Keypair.random();
    const lp = await seedVerifiedProvider(prisma, { stellarAddress: lpKp.publicKey() });
    await prisma.paymentMethod.create({ data: { lpId: lp.id, rail: 'BANK', label: 'BCA', details: 'BCA 555555', active: true } });
    const lpJwt = await mintJwt(app, lpKp);

    const place = async (flow: 'TOP_UP' | 'WITHDRAW') => {
      const q = await request(app.getHttpServer())
        .post('/quotes')
        .set('Authorization', `Bearer ${userJwt}`)
        .send({ flow, rail: 'BANK', usdcAmount: '1000000000' })
        .expect(201);
      const body: Record<string, string> = { quoteId: q.body.quote_id };
      if (flow === 'WITHDRAW') body.userPaymentMethod = ACCOUNT_TEXT;
      const o = await request(app.getHttpServer())
        .post('/orders')
        .set('Authorization', `Bearer ${userJwt}`)
        .send(body)
        .expect(201);
      return o.body.order.id as string;
    };
    const topUpId = await place('TOP_UP');
    const withdrawId = await place('WITHDRAW');
    const trade = async (id: string, status: 'FUNDED' | 'FIAT_PAID') => {
      const row = await prisma.order.update({ where: { id }, data: { status } });
      chain[row.tradeId] = status;
    };
    await trade(topUpId, 'FIAT_PAID');
    await trade(withdrawId, 'FUNDED');

    await prisma.lp.update({ where: { id: lp.id }, data: { status: standing === 'REVOKED' ? 'REVOKED' : 'SUSPENDED' } });
    if (standing === 'SUSPENDED_REJECTED') {
      await prisma.kycVerification.updateMany({ where: { personId: lp.personId }, data: { status: 'REJECTED' } });
    }
    await app.get(MaintenanceService).sweepRefusedProviderOrders();
    const kept = await prisma.order.findMany({ where: { id: { in: [topUpId, withdrawId] } }, select: { id: true, status: true } });
    expect(Object.fromEntries(kept.map((o) => [o.id, o.status]))).toEqual({ [topUpId]: 'FIAT_PAID', [withdrawId]: 'FUNDED' });
    return { lpJwt, topUpId, withdrawId, lpKp };
  }

  describe.each(['SUSPENDED', 'REVOKED', 'SUSPENDED_REJECTED'] as const)('provider standing %s', (standing) => {
    it('lists its open orders and builds the release for a FIAT_PAID top-up', async () => {
      const { lpJwt, topUpId } = await scenario(standing);
      const list = await request(app.getHttpServer()).get('/lp/assignments').set('Authorization', `Bearer ${lpJwt}`).expect(200);
      expect(list.body.map((r: any) => r.order.id)).toContain(topUpId);
      const rel = await request(app.getHttpServer())
        .get(`/orders/${topUpId}/tx/confirm-release`)
        .set('Authorization', `Bearer ${lpJwt}`)
        .expect(200);
      expect(rel.body.xdr).toBe('release-xdr');
    });

    it('lists a FUNDED withdrawal without the account', async () => {
      const { lpJwt, withdrawId } = await scenario(standing);
      const list = await request(app.getHttpServer()).get('/lp/assignments').set('Authorization', `Bearer ${lpJwt}`).expect(200);
      const row = list.body.find((r: any) => r.order.id === withdrawId);
      expect(row).toBeDefined();
      expect(row.order.payment_instructions).toBeUndefined();
      expect(row.order.payment_instructions_withheld).toBe(standing === 'SUSPENDED_REJECTED' ? 'provider_refused' : undefined);
      expect(JSON.stringify(list.body)).not.toContain('7777-secret-account');
    });

    it('with requireProof on, uploads proof for a FUNDED withdrawal and then the mark-paid builds', async () => {
      const { lpJwt, withdrawId } = await scenario(standing);
      await request(app.getHttpServer())
        .get(`/orders/${withdrawId}/tx/mark-paid`)
        .set('Authorization', `Bearer ${lpJwt}`)
        .expect(400);
      await request(app.getHttpServer())
        .post(`/orders/${withdrawId}/proof`)
        .set('Authorization', `Bearer ${lpJwt}`)
        .attach('file', JPG, { filename: 'proof.jpg', contentType: 'image/jpeg' })
        .expect(200);
      const mark = await request(app.getHttpServer())
        .get(`/orders/${withdrawId}/tx/mark-paid`)
        .set('Authorization', `Bearer ${lpJwt}`)
        .expect(200);
      expect(mark.body.xdr).toBe('mark-paid-xdr');
    });
  });

  it('a suspended provider still gets 403 on the provider-only routes', async () => {
    const { lpJwt } = await scenario('SUSPENDED');
    for (const path of ['/lp/earnings', '/lp/tx/stake']) {
      await request(app.getHttpServer()).get(path).set('Authorization', `Bearer ${lpJwt}`).expect(403);
    }
    await request(app.getHttpServer()).post('/lp/heartbeat').set('Authorization', `Bearer ${lpJwt}`).expect(403);
  });

  it('a wallet that is not a provider gets 404 on the list, and 403 when it uploads proof to somebody else order', async () => {
    const { withdrawId } = await scenario('SUSPENDED');
    await request(app.getHttpServer()).get('/lp/assignments').set('Authorization', `Bearer ${strangerJwt}`).expect(404);
    await request(app.getHttpServer())
      .post(`/orders/${withdrawId}/proof`)
      .set('Authorization', `Bearer ${strangerJwt}`)
      .attach('file', JPG, { filename: 'proof.jpg', contentType: 'image/jpeg' })
      .expect(403);
    await request(app.getHttpServer())
      .post(`/orders/${withdrawId}/proof`)
      .set('Authorization', `Bearer ${userJwt}`)
      .attach('file', JPG, { filename: 'proof.jpg', contentType: 'image/jpeg' })
      .expect(403);
  });
});
