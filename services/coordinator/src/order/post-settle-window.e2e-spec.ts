import { Test } from '@nestjs/testing';
import { eventAt } from '../indexer/indexer-test-kit';
import { INestApplication } from '@nestjs/common';
import { Keypair, nativeToScVal } from '@stellar/stellar-sdk';
import { randomBytes } from 'crypto';
import { ThrottlerStorage } from '@nestjs/throttler';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { StellarReadService } from '../stellar/stellar-read.service';
import { PRICE_ADAPTER } from '../rate/rate.module';
import { IndexerService } from '../indexer/indexer.service';
import { OrderStatusService } from './order-status.service';
import { OrderService } from './order.service';
import { serializeOrderBase } from './order.serialize';
import { OrderTxService } from './order-tx.service';
import { onChainTradeFor } from './test-helpers';

const noopStorage = {
  increment: async () => ({ totalHits: 0, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 }),
};

describe('a settled order keeps the contract\'s dispute window whatever our own setting says (row 813, e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let indexer: any;
  let statuses: OrderStatusService;
  let txs: OrderTxService;
  let orders: OrderService;
  let stellar: any;
  const escrow = process.env.ESCROW_CONTRACT_ID as string;
  const userKp = Keypair.random();
  const lpKp = Keypair.random();

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PRICE_ADAPTER)
      .useValue({ name: 'fake', fetchPrices: jest.fn().mockResolvedValue({ IDR: '16000' }) })
      .overrideProvider(StellarReadService)
      .useValue({
        isEligible: jest.fn().mockResolvedValue(true),
        getTradeStatus: jest.fn().mockResolvedValue(null),
        getTradeStatusStrict: jest.fn().mockResolvedValue(null),
        hasUsdcTrustline: jest.fn().mockResolvedValue(true),
        buildRaiseDisputeTx: jest.fn().mockResolvedValue({ xdr: 'raise-xdr', networkPassphrase: 'np' }),
      })
      .overrideProvider(ThrottlerStorage)
      .useValue(noopStorage)
      .compile();
    app = mod.createNestApplication();
    await app.init();
    prisma = mod.get(PrismaService);
    indexer = mod.get(IndexerService);
    statuses = mod.get(OrderStatusService);
    txs = mod.get(OrderTxService);
    orders = mod.get(OrderService);
    stellar = mod.get(StellarReadService);
  });

  let savedWindow: number | null = null;

  afterAll(async () => {
    if (savedWindow !== null && savedWindow >= 0) await prisma.config.update({ where: { id: 1 }, data: { postSettleDisputeWindowSecs: savedWindow } });
    else if (savedWindow === -1) await prisma.config.deleteMany({ where: { id: 1 } });
    await app.close();
  });

  beforeEach(async () => {
    if (savedWindow === null) {
      const existing = await prisma.config.findUnique({ where: { id: 1 } });
      savedWindow = existing ? existing.postSettleDisputeWindowSecs : -1;
    }
    await prisma.config.upsert({ where: { id: 1 }, update: { postSettleDisputeWindowSecs: 60 }, create: { id: 1, postSettleDisputeWindowSecs: 60, platformWallet: '' } });
    stellar.getTradeStatus.mockResolvedValue(null);
    stellar.getTradeStatusStrict.mockResolvedValue(null);
  });

  async function seedFunded(status: 'FUNDED' | 'FIAT_PAID' = 'FUNDED') {
    const lp = await prisma.lp.upsert({ where: { stellarAddress: lpKp.publicKey() }, update: {}, create: { stellarAddress: lpKp.publicKey(), status: 'APPROVED', contact: 'w@lp.test', liquidityProof: 'p', approvedAt: new Date() } });
    const person = await prisma.person.create({ data: {} });
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 7200);
    return prisma.order.create({
      data: {
        personId: person.id,
        userAddress: userKp.publicKey(),
        lpWallet: lpKp.publicKey(),
        flow: 'TOP_UP',
        status,
        lpId: lp.id,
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
      },
    });
  }

  const event = (name: string, tradeId: string, value: any) => ({
    ...eventAt(parseInt(tradeId.slice(0, 7), 16) + 10, 1, 0),
    ledgerClosedAt: new Date().toISOString(),
    topic: [nativeToScVal(name, { type: 'symbol' }), nativeToScVal(Buffer.from(tradeId, 'hex'))],
    value,
    contractId: escrow,
  });
  const ago = (secs: number) => new Date(Date.now() - secs * 1000);
  const releasedEvent = (tradeId: string, settledAgo: number) => ({
    ...event('released', tradeId, nativeToScVal(null)),
    ledgerClosedAt: ago(settledAgo).toISOString(),
  });
  const chainDeadline = (order: any, settledAgo: number) => async () =>
    onChainTradeFor(order, 'RELEASED', {
      settledAt: Math.floor(ago(settledAgo).getTime() / 1000),
      postSettleDeadline: BigInt(Math.floor(ago(settledAgo).getTime() / 1000) + 86_400),
    });

  it('a release indexed while the chain read failed still accepts a dispute inside the contract window, though our setting is 60 seconds', async () => {
    const order = await seedFunded('FIAT_PAID');
    stellar.getTradeStatusStrict.mockRejectedValue(new Error('rpc down'));
    expect(await indexer.applyEvent(releasedEvent(order.tradeId, 7200))).toBe(1);
    const settled = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(settled.status).toBe('RELEASED');
    expect(settled.postSettleDeadline).toBeNull();
    expect(settled.settledAt!.getTime()).toBeLessThan(Date.now() - 7_000_000);

    stellar.getTradeStatusStrict.mockImplementation(chainDeadline(order, 7200));
    const built = await txs.buildRaiseDisputeTx(order.id, userKp.publicKey());
    expect(built.xdr).toBe('raise-xdr');
    const repaired = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(repaired.postSettleDeadline).toBe(BigInt(Math.floor(ago(7200).getTime() / 1000) + 86_400));
  });

  it('control: a release indexed 25 hours late is refused as closed, and the chain is not read', async () => {
    const order = await seedFunded('FIAT_PAID');
    stellar.getTradeStatusStrict.mockRejectedValue(new Error('rpc down'));
    await indexer.applyEvent(releasedEvent(order.tradeId, 25 * 3600));
    stellar.getTradeStatusStrict.mockClear();
    await expect(txs.buildRaiseDisputeTx(order.id, userKp.publicKey())).rejects.toThrow(/cannot be opened on this order now/);
    expect(stellar.getTradeStatusStrict).not.toHaveBeenCalled();
    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(row.postSettleDeadline).toBeNull();
    expect(serializeOrderBase(row as any, {} as any).post_settle_dispute_until).toBeNull();
  });

  it('the provider list keeps a settled order for the contract window, with or without a stored deadline, and drops it after', async () => {
    const mk = async (settledAgo: number, stored: boolean) => {
      const o = await seedFunded('FIAT_PAID');
      await prisma.order.update({
        where: { id: o.id },
        data: {
          status: 'RELEASED',
          settledStatus: 'RELEASED',
          settledAt: ago(settledAgo),
          ...(stored ? { postSettleDeadline: BigInt(Math.floor(ago(settledAgo).getTime() / 1000) + 86_400) } : {}),
        },
      });
      return o.id;
    };
    const noDeadline2h = await mk(7200, false);
    const stored2h = await mk(7200, true);
    const noDeadline25h = await mk(25 * 3600, false);
    const rows = await orders.listLpAssignments(lpKp.publicKey());
    const listed = rows.map((o: any) => o.order.id);
    const settledAtOf = (await prisma.order.findUniqueOrThrow({ where: { id: noDeadline2h } })).settledAt!;
    expect(rows.find((o: any) => o.order.id === noDeadline2h)!.order.post_settle_dispute_until).toBe(new Date(settledAtOf.getTime() + 86_400_000).toISOString());
    expect(listed).toContain(noDeadline2h);
    expect(listed).toContain(stored2h);
    expect(listed).not.toContain(noDeadline25h);
  });
});
