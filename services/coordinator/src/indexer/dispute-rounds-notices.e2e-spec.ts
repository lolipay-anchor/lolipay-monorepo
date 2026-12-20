import { unfundedSignerRead } from '../sep10/horizon.fake';
import { AccountSignersService } from '../sep10/account-signers.service';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Keypair, nativeToScVal } from '@stellar/stellar-sdk';
import { randomBytes } from 'crypto';
import { ThrottlerStorage } from '@nestjs/throttler';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { StellarReadService } from '../stellar/stellar-read.service';
import { PRICE_ADAPTER } from '../rate/rate.module';
import { IndexerService } from './indexer.service';
import { eventAt } from './indexer-test-kit';
import { NotificationService } from '../notification/notification.service';
import { seedVerifiedProvider } from '../../test/e2e-provider';

delete process.env.RESEND_API_KEY;
delete process.env.ALERT_WEBHOOK_URL;

const noopStorage = {
  increment: async () => ({ totalHits: 0, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 }),
};

const PASSPHRASE = 'Test SDF Network ; September 2015';

const iso = (minutesAgo: number) => new Date(Math.floor(Date.now() / 1000) * 1000 - minutesAgo * 60_000).toISOString();
const sec = (at: string) => Math.floor(Date.parse(at) / 1000);

describe('dispute rounds on the real database (notices and emits)', () => {
  jest.setTimeout(90_000);

  let app: INestApplication;
  let prisma: PrismaService;
  let indexer: any;
  let stellar: any;
  const escrow = process.env.ESCROW_CONTRACT_ID as string;
  const userKp = Keypair.random();
  const lpKp = Keypair.random();
  const resolverKp = Keypair.random();
  let userPersonId: string;
  let lpId: string;

  beforeAll(async () => {
    process.env.RESOLVER_ADDRESS = resolverKp.publicKey();
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AccountSignersService)
      .useValue(unfundedSignerRead())
      .overrideProvider(PRICE_ADAPTER)
      .useValue({ name: 'fake', fetchPrices: jest.fn().mockResolvedValue({ IDR: '16000' }) })
      .overrideProvider(StellarReadService)
      .useValue({
        isEligible: jest.fn().mockResolvedValue(true),
        getStakeInfo: jest.fn().mockResolvedValue({ staked: '1000000000000', unbonding: '0', unbond_available_at: 0, min_stake: '1', eligible: true }),
        getTradeStatus: jest.fn().mockResolvedValue(null),
        getTradeStatusStrict: jest.fn().mockResolvedValue(null),
        hasUsdcTrustline: jest.fn().mockResolvedValue(true),
        readEscrowResolver: jest.fn().mockResolvedValue(resolverKp.publicKey()),
        buildRaiseDisputeTx: jest.fn().mockResolvedValue({ xdr: 'raise-dispute-xdr', networkPassphrase: PASSPHRASE }),
      })
      .overrideProvider(ThrottlerStorage)
      .useValue(noopStorage)
      .compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
    prisma = mod.get(PrismaService);
    indexer = mod.get(IndexerService);
    stellar = mod.get(StellarReadService);
    await (app.get(require('../storage/object-storage.service').ObjectStorageService) as any).ensureBucket();
    await prisma.config.upsert({
      where: { id: 1 },
      update: { postSettleDisputeWindowSecs: 3600, paused: false },
      create: {
        id: 1,
        spreadBps: 150,
        platformFeeBps: 30,
        lpFeeBps: 120,
        minOrder: 50_000_000n,
        maxOrder: 10_000_000_000n,
        paused: false,
        dailyLimitByTier: { BRONZE: 1000000, SILVER: 1000000, TRUSTED: 1000000, GOLD: 1000000 },
        payWindowSecs: 1800,
        confirmWindowSecs: 1800,
        disputeWindowSecs: 7200,
        postSettleDisputeWindowSecs: 3600,
        requireProof: false,
        platformWallet: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
      },
    });
    const person = await prisma.person.create({ data: { email: 'user-notices@e2e.test' } });
    userPersonId = person.id;
    await prisma.walletLink.upsert({
      where: { stellarAddress: userKp.publicKey() },
      update: { personId: person.id, status: 'ACTIVE' },
      create: { stellarAddress: userKp.publicKey(), personId: person.id, authMethod: 'SEP53' },
    });
    const lp = await seedVerifiedProvider(prisma, { stellarAddress: lpKp.publicKey(), contact: 'lp-notices@e2e.test' });
    await prisma.lp.update({ where: { id: lp.id }, data: { alertEmail: 'lp-notices@e2e.test' } });
    lpId = lp.id;
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    stellar.getTradeStatus.mockReset().mockResolvedValue(null);
    stellar.getTradeStatusStrict.mockReset().mockResolvedValue(null);
    stellar.buildRaiseDisputeTx.mockReset().mockResolvedValue({ xdr: 'raise-dispute-xdr', networkPassphrase: PASSPHRASE });
    stellar.readEscrowResolver.mockReset().mockResolvedValue(resolverKp.publicKey());
  });

  async function seedOrder(over: Record<string, any> = {}) {
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 7200);
    return prisma.order.create({
      data: {
        personId: userPersonId,
        userAddress: userKp.publicKey(),
        lpWallet: lpKp.publicKey(),
        lpId,
        flow: 'TOP_UP',
        status: 'FIAT_PAID',
        tradeId: randomBytes(32).toString('hex'),
        contractId: escrow,
        usdcAmount: 10_0000000n,
        fiatAmount: 1_600_000n,
        rail: 'BANK',
        rateSnapshot: '16000',
        platformFeeBps: 30,
        lpFeeBps: 20,
        platformWallet: 'GPLATFORM',
        payDeadline: deadline,
        confirmDeadline: deadline,
        disputeDeadline: deadline,
        expiresAt: new Date(Date.now() + 1_800_000),
        ...over,
      },
    });
  }

  const row = (id: string) => prisma.order.findUniqueOrThrow({ where: { id } });

  const sym = (n: string) => nativeToScVal(n, { type: 'symbol' });
  const tidOf = (o: { tradeId: string }) => nativeToScVal(Buffer.from(o.tradeId, 'hex'));
  const at = (o: { tradeId: string }, off: number) => eventAt(parseInt(o.tradeId.slice(0, 7), 16) + 10 + off, 0, 0);
  const evt = (o: any, name: string, off: number, when: string, value: any) => ({
    ...at(o, off),
    ledgerClosedAt: when,
    topic: [sym(name), tidOf(o)],
    value,
    contractId: escrow,
  });
  const disputedEv = (o: any, by: string, off: number, when: string) => evt(o, 'disputed', off, when, nativeToScVal({ by }));
  const verdictEv = (o: any, released: boolean, postSettle: boolean, off: number, when: string) =>
    evt(o, 'resolved', off, when, nativeToScVal({ released, post_settle: postSettle }));

  const disputedChain = (raisedAtIso: string) => ({
    status: 'DISPUTED',
    settledAt: 0,
    resolverDeadline: BigInt(sec(raisedAtIso) + 86400),
  });
  const setChain = (trade: any) => {
    stellar.getTradeStatus.mockResolvedValue(trade);
    stellar.getTradeStatusStrict.mockResolvedValue(trade);
  };

  const noticesOf = (id: string, prefix: string) =>
    prisma.notification.findMany({ where: { orderId: id, event: { startsWith: prefix } }, orderBy: { id: 'asc' } });
  const A5_RELEASED = iso(55);
  const A5_D1 = iso(50);
  const A5_D2 = iso(30);

  it('a late verdict on a row the dispute event never reached emits the row\u2019s real status, not DISPUTED', async () => {
    const o = await seedOrder({
      status: 'RELEASED',
      settledStatus: 'RELEASED',
      settledAt: new Date(A5_RELEASED),
      postSettleDeadline: BigInt(sec(A5_RELEASED) + 3600),
    });
    setChain({ ...disputedChain(A5_D2), settledAt: sec(A5_RELEASED), liabilityEstablished: false, slashDeadline: 0n, postSettleDeadline: BigInt(sec(A5_RELEASED) + 3600) });
    const emit = jest.spyOn(app.get(NotificationService), 'emitOrderStatus');
    expect(await indexer.applyEvent(verdictEv(o, true, true, 3, A5_D1))).toBe(1);
    const seen = emit.mock.calls.filter((c: any[]) => c[0]?.id === o.id).map((c: any[]) => c[1]);
    emit.mockRestore();
    expect((await row(o.id)).status).toBe('RELEASED');
    expect(seen).toEqual(['RELEASED']);
  });

  it('a late verdict emits the status the row has when it is read inside the transaction, not the one the event started with', async () => {
    const o = await seedOrder({
      status: 'RELEASED',
      settledStatus: 'RELEASED',
      settledAt: new Date(A5_RELEASED),
      postSettleDeadline: BigInt(sec(A5_RELEASED) + 3600),
    });
    stellar.getTradeStatusStrict.mockImplementation(async () => {
      await prisma.order.update({ where: { id: o.id }, data: { status: 'DISPUTED', disputeAt: new Date(A5_D2) } });
      return { ...disputedChain(A5_D2), settledAt: sec(A5_RELEASED), liabilityEstablished: false, slashDeadline: 0n, postSettleDeadline: BigInt(sec(A5_RELEASED) + 3600) };
    });
    const emit = jest.spyOn(app.get(NotificationService), 'emitOrderStatus');
    expect(await indexer.applyEvent(verdictEv(o, true, true, 3, A5_D1))).toBe(1);
    const seen = emit.mock.calls.filter((c: any[]) => c[0]?.id === o.id).map((c: any[]) => c[1]);
    emit.mockRestore();
    expect(seen).toEqual(['DISPUTED']);
  });

  it('a dispute raised after a missed verdict on a settled order is announced as Another dispute opened', async () => {
    const o = await seedOrder({
      status: 'RELEASED',
      settledStatus: 'RELEASED',
      settledAt: new Date(A5_RELEASED),
      postSettleDeadline: BigInt(sec(A5_RELEASED) + 3600),
    });
    expect(await indexer.applyEvent(disputedEv(o, userKp.publicKey(), 1, A5_D1))).toBe(1);
    expect(await indexer.applyEvent(disputedEv(o, lpKp.publicKey(), 2, A5_D2))).toBe(1);
    const first = await noticesOf(o.id, `DISPUTED:${sec(A5_D1)}`);
    const second = await noticesOf(o.id, `DISPUTED:${sec(A5_D2)}`);
    expect(first.map((n) => n.title)).toEqual(['Dispute opened', 'Dispute opened']);
    expect(second).toHaveLength(2);
    for (const n of second) {
      expect(n.title).toBe('Another dispute opened');
      expect(n.body).toContain('after an earlier one was decided');
    }
  });
});
