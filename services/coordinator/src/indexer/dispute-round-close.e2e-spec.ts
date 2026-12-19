import { unfundedSignerRead } from '../sep10/horizon.fake';
import { AccountSignersService } from '../sep10/account-signers.service';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { Keypair, nativeToScVal } from '@stellar/stellar-sdk';
import { createHash, randomBytes } from 'crypto';
import { ThrottlerStorage } from '@nestjs/throttler';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { StellarReadService } from '../stellar/stellar-read.service';
import { PRICE_ADAPTER } from '../rate/rate.module';
import { IndexerService } from './indexer.service';
import { eventPosOf } from './event-position';
import { OrderService } from '../order/order.service';
import { NotificationService } from '../notification/notification.service';

const noopStorage = {
  increment: async () => ({ totalHits: 0, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 }),
};

function signChallenge(kp: Keypair, message: string): string {
  const payload = Buffer.concat([Buffer.from('Stellar Signed Message:\n', 'utf8'), Buffer.from(message, 'utf8')]);
  const hash = createHash('sha256').update(payload).digest();
  return Buffer.from(kp.sign(hash)).toString('base64');
}

async function mintJwt(app: INestApplication, kp: Keypair): Promise<string> {
  const ch = await request(app.getHttpServer()).post('/auth/challenge').send({ address: kp.publicKey() }).expect(201);
  const nonce = ch.body.nonce as string;
  const res = await request(app.getHttpServer())
    .post('/auth/verify')
    .send({ address: kp.publicKey(), nonce, signature: signChallenge(kp, nonce) })
    .expect(201);
  return res.body.jwt as string;
}

describe('a verdict closes the dispute round on the real database (ADR 0043, e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let indexer: any;
  let stellar: any;
  const escrow = process.env.ESCROW_CONTRACT_ID as string;
  const userKp = Keypair.random();
  const lpKp = Keypair.random();
  const FILED_AT = new Date(Date.now() - 3_600_000);
  const fakeAdapter = { name: 'fake', fetchPrices: jest.fn().mockResolvedValue({ IDR: '16000' }) };

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AccountSignersService)
      .useValue(unfundedSignerRead())
      .overrideProvider(PRICE_ADAPTER)
      .useValue(fakeAdapter)
      .overrideProvider(StellarReadService)
      .useValue({
        isEligible: jest.fn().mockResolvedValue(true),
        getStakeInfo: jest.fn().mockResolvedValue({ staked: '1000000000000', unbonding: '0', unbond_available_at: 0, min_stake: '1', eligible: true }),
        getTradeStatus: jest.fn().mockResolvedValue(null),
        getTradeStatusStrict: jest.fn().mockResolvedValue(null),
        hasUsdcTrustline: jest.fn().mockResolvedValue(true),
        buildRaiseDisputeTx: jest.fn().mockResolvedValue({ xdr: 'raise-dispute-xdr', networkPassphrase: 'Test SDF Network ; September 2015' }),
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
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    stellar.getTradeStatusStrict.mockResolvedValue(null);
  });

  async function seedDisputedOrder() {
    const person = await prisma.person.create({ data: {} });
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 7200);
    return prisma.order.create({
      data: {
        personId: person.id,
        userAddress: userKp.publicKey(),
        lpWallet: lpKp.publicKey(),
        flow: 'TOP_UP',
        status: 'DISPUTED',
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
        disputeBy: 'user',
        disputeReason: 'USDC_NOT_RELEASED',
        disputeNote: 'nothing arrived',
        disputeAt: FILED_AT,
        onChainDisputedBy: userKp.publicKey(),
      },
    });
  }

  async function seedChainRaisedOrder() {
    const order = await seedDisputedOrder();
    return prisma.order.update({
      where: { id: order.id },
      data: { disputeBy: null, disputeReason: null, disputeNote: null, onChainDisputedBy: lpKp.publicKey(), resolverDisputed: true },
    });
  }

  const verdictFor = (tradeId: string) => ({
    id: `pre-${tradeId.slice(0, 16)}`,
    topic: [nativeToScVal('resolved', { type: 'symbol' }), nativeToScVal(Buffer.from(tradeId, 'hex'))],
    value: nativeToScVal({ released: true, post_settle: false }),
    contractId: escrow,
    ledger: 1000,
    transactionIndex: 1,
    operationIndex: 0,
  });

  const postSettleVerdictFor = (tradeId: string, released: boolean) => ({
    id: `post-${tradeId.slice(0, 16)}`,
    topic: [nativeToScVal('resolved', { type: 'symbol' }), nativeToScVal(Buffer.from(tradeId, 'hex'))],
    value: nativeToScVal({ released, post_settle: true }),
    contractId: escrow,
  });

  const ROUND_ONE_CLOSED = new Date(Date.now() - 1_800_000);

  async function seedSettledOrderWithASecondRoundOpen(round2FiledBy: string) {
    const order = await seedDisputedOrder();
    return prisma.order.update({
      where: { id: order.id },
      data: {
        status: 'RELEASED',
        settledStatus: 'RELEASED',
        resolution: 'released',
        settledAt: ROUND_ONE_CLOSED,
        disputeClosedAt: ROUND_ONE_CLOSED,
        disputeBy: round2FiledBy,
        disputeReason: 'USDC_NOT_RELEASED',
        disputeNote: 'the money never arrived after the release',
        disputeAt: FILED_AT,
        onChainDisputedBy: round2FiledBy === 'user' ? userKp.publicKey() : lpKp.publicKey(),
      },
    });
  }

  it('closes a round the chain raised with no filing on record, and clears the resolver marker with it', async () => {
    const order = await seedChainRaisedOrder();

    expect(await indexer.applyEvent(verdictFor(order.tradeId))).toBe(1);

    const closed = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(closed).toMatchObject({ status: 'RELEASED', onChainDisputedBy: null, disputeBy: null, resolverDisputed: false });
    expect(closed.disputeClosedAt).toBeInstanceOf(Date);
    const audits = await prisma.adminAudit.findMany({ where: { targetId: order.id, action: 'order.disputeRoundClosed' } });
    expect(audits).toHaveLength(1);
    expect(audits[0].before).toMatchObject({ disputeBy: null, onChainDisputedBy: lpKp.publicKey() });
  });

  it('leaves a round filed after the verdict alone when the same event is replayed', async () => {
    const order = await seedDisputedOrder();
    expect(await indexer.applyEvent(verdictFor(order.tradeId))).toBe(1);
    const reopened = await prisma.order.update({
      where: { id: order.id },
      data: { status: 'DISPUTED', disputeBy: 'lp', disputeReason: 'FAKE_PROOF', disputeNote: 'filed after the verdict', onChainDisputedBy: lpKp.publicKey() },
    });

    expect(await indexer.applyEvent(verdictFor(order.tradeId))).toBe(0);

    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after).toMatchObject({ status: 'DISPUTED', disputeBy: 'lp', disputeNote: 'filed after the verdict' });
    expect(after.disputeClosedAt?.getTime()).toBe(reopened.disputeClosedAt?.getTime());
    expect(await prisma.adminAudit.count({ where: { targetId: order.id, action: 'order.disputeRoundClosed' } })).toBe(1);
  });

  it('clears the filing, keeps its time, sets the marker, writes one audit row, ignores a replay, and lets the party file again', async () => {
    const order = await seedDisputedOrder();

    expect(await indexer.applyEvent(verdictFor(order.tradeId))).toBe(1);

    const closed = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(closed).toMatchObject({
      status: 'RELEASED',
      resolution: 'released',
      disputeBy: null,
      disputeReason: null,
      disputeNote: null,
      onChainDisputedBy: null,
    });
    expect(closed.disputeAt?.getTime()).toBe(FILED_AT.getTime());
    expect(closed.disputeClosedAt).toBeInstanceOf(Date);

    const audits = await prisma.adminAudit.findMany({ where: { targetId: order.id, action: 'order.disputeRoundClosed' } });
    expect(audits).toHaveLength(1);
    expect(audits[0].actorAddress).toBe(escrow);
    expect(audits[0].before).toMatchObject({
      disputeBy: 'user',
      disputeReason: 'USDC_NOT_RELEASED',
      disputeNote: 'nothing arrived',
      onChainDisputedBy: userKp.publicKey(),
      disputeAt: FILED_AT.toISOString(),
    });

    expect(await indexer.applyEvent(verdictFor(order.tradeId))).toBe(0);
    expect(await prisma.adminAudit.count({ where: { targetId: order.id, action: 'order.disputeRoundClosed' } })).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).disputeClosedAt?.getTime()).toBe(
      closed.disputeClosedAt?.getTime(),
    );

    const jwt = await mintJwt(app, userKp);
    const res = await request(app.getHttpServer())
      .post(`/orders/${order.id}/dispute`)
      .set('Authorization', `Bearer ${jwt}`)
      .send({ reason: 'USDC_NOT_RELEASED', note: 'still nothing after the verdict' });
    expect(res.status).toBeLessThan(300);
    expect(res.body.order.dispute_by).toBe('user');
    expect(new Date(res.body.order.dispute_at).getTime()).toBe(FILED_AT.getTime());
    expect(res.body.dispute_tx.xdr).toBe('raise-dispute-xdr');
  });

  it('records a post-settlement verdict that reverses the first one, even though the order page already advanced the row', async () => {
    const order = await seedSettledOrderWithASecondRoundOpen('user');
    stellar.getTradeStatusStrict.mockResolvedValue({
      status: 'REFUNDED',
      settledAt: Math.floor(Date.now() / 1000),
      liabilityEstablished: true,
      slashDeadline: Math.floor(Date.now() / 1000) + 86_400,
      postSettleDeadline: 0,
    });

    expect(await indexer.applyEvent(postSettleVerdictFor(order.tradeId, false))).toBe(1);

    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after).toMatchObject({
      status: 'REFUNDED',
      resolution: 'refunded',
      liabilityEstablished: true,
      disputeBy: null,
      disputeReason: null,
      disputeNote: null,
      onChainDisputedBy: null,
    });
    expect(after.disputeClosedAt!.getTime()).toBeGreaterThan(ROUND_ONE_CLOSED.getTime());
    expect(
      await prisma.adminAudit.count({ where: { targetId: order.id, action: 'order.disputeRoundClosed' } }),
    ).toBe(1);
  });

  it('refuses a post-settlement verdict it has already applied, so an event replayed on a cold start cannot close the round opened after it', async () => {
    const order = await seedDisputedOrder();
    stellar.getTradeStatusStrict.mockResolvedValue({
      status: 'RELEASED',
      settledAt: Math.floor(Date.now() / 1000),
      liabilityEstablished: false,
      slashDeadline: 0,
      postSettleDeadline: 0,
    });
    const event = postSettleVerdictFor(order.tradeId, true);

    expect(await indexer.applyEvent(event)).toBe(1);
    const settled = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(settled).toMatchObject({ status: 'RELEASED', resolution: 'released', disputeBy: null });

    const refiled = await prisma.order.update({
      where: { id: order.id },
      data: {
        status: 'DISPUTED',
        disputeBy: 'lp',
        disputeReason: 'FAKE_PROOF',
        disputeNote: 'filed after the verdict landed',
        onChainDisputedBy: lpKp.publicKey(),
      },
    });

    expect(await indexer.applyEvent(event)).toBe(0);

    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after).toMatchObject({
      status: 'DISPUTED',
      disputeBy: 'lp',
      disputeNote: 'filed after the verdict landed',
      onChainDisputedBy: lpKp.publicKey(),
    });
    expect(after.disputeClosedAt!.getTime()).toBe(refiled.disputeClosedAt!.getTime());
    expect(
      await prisma.adminAudit.count({ where: { targetId: order.id, action: 'order.disputeRoundClosed' } }),
    ).toBe(1);
  });

  describe('an unsigned filing is a draft until the chain says Disputed (row 710)', () => {
    async function seedFiatPaid(status: 'FIAT_PAID' | 'RELEASED' = 'FIAT_PAID') {
      const lp = await prisma.lp.upsert({
        where: { stellarAddress: lpKp.publicKey() },
        update: {},
        create: {
          stellarAddress: lpKp.publicKey(),
          status: 'APPROVED',
          contact: 'draft@lp.test',
          liquidityProof: 'proof',
          approvedAt: new Date(),
        },
      });
      const base = await seedDisputedOrder();
      return prisma.order.update({
        where: { id: base.id },
        data: {
          status,
          lpId: lp.id,
          settledAt: status === 'RELEASED' ? new Date(Date.now() - 60_000) : null,
          settledStatus: status === 'RELEASED' ? 'RELEASED' : null,
          disputeBy: null,
          disputeReason: null,
          disputeNote: null,
          disputeAt: null,
          onChainDisputedBy: null,
        },
      });
    }

    async function file(kp: Keypair, id: string, note: string) {
      const jwt = await mintJwt(app, kp);
      return request(app.getHttpServer())
        .post(`/orders/${id}/dispute`)
        .set('Authorization', `Bearer ${jwt}`)
        .send({ reason: 'OTHER', note });
    }

    it.each(['FIAT_PAID', 'RELEASED'] as const)('filing twice without signing stores the second filing and never sets dispute_at (%s)', async (status) => {
      const order = await seedFiatPaid(status);
      expect((await file(userKp, order.id, 'first try')).status).toBe(200);
      const second = await file(userKp, order.id, 'second try');
      expect(second.status).toBe(200);
      const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(row).toMatchObject({ disputeBy: 'user', disputeNote: 'second try', disputeAt: null });
    });

    it('the provider files and then the user files: the user text is stored', async () => {
      const order = await seedFiatPaid();
      expect((await file(lpKp, order.id, 'provider text')).status).toBe(200);
      expect((await file(userKp, order.id, 'user text')).status).toBe(200);
      const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(row).toMatchObject({ disputeBy: 'user', disputeNote: 'user text' });
    });

    it('the user files and then the provider files: 409, the user text is intact, and the provider can still sign', async () => {
      const order = await seedFiatPaid();
      expect((await file(userKp, order.id, 'user text')).status).toBe(200);
      expect((await file(lpKp, order.id, 'provider text')).status).toBe(409);
      const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(row).toMatchObject({ disputeBy: 'user', disputeNote: 'user text' });
      const jwt = await mintJwt(app, lpKp);
      const sign = await request(app.getHttpServer())
        .get(`/orders/${order.id}/tx/raise-dispute`)
        .set('Authorization', `Bearer ${jwt}`);
      expect(sign.status).toBe(200);
    });

    function raceTheFiling(orderId: string, meanwhile: Record<string, unknown>) {
      const state = { raced: false };
      const originalTx = prisma.$transaction.bind(prisma) as any;
      const spy = jest.spyOn(prisma, '$transaction').mockImplementation(((fn: any, ...rest: any[]) =>
        originalTx((tx: any) => {
          const wrapped = {
            adminAudit: tx.adminAudit,
            order: {
              findUnique: tx.order.findUnique.bind(tx.order),
              updateMany: async (args: any) => {
                if (!state.raced && args?.where?.id === orderId && args?.data && 'disputeBy' in args.data) {
                  state.raced = true;
                  await prisma.order.update({ where: { id: orderId }, data: meanwhile as any });
                }
                return tx.order.updateMany(args);
              },
            },
          };
          return fn(wrapped);
        }, ...rest)) as any);
      return { state, spy };
    }

    it('cancelOrder keeps the event time and sends one notice when the indexer records the dispute between its chain read and its write', async () => {
      const EVENT = '2026-12-19T09:00:00.000Z';
      const order = await seedFiatPaid();
      const orders = app.get(OrderService);
      const notify = jest.spyOn(app.get(NotificationService), 'notifyOrderStatus');
      stellar.getTradeStatusStrict.mockImplementation(async () => {
        await indexer.applyEvent({
          id: `cancel-race-${order.tradeId.slice(0, 12)}`,
          ledgerClosedAt: EVENT,
          ledger: 3000,
          transactionIndex: 1,
          operationIndex: 0,
          topic: [nativeToScVal('disputed', { type: 'symbol' }), nativeToScVal(Buffer.from(order.tradeId, 'hex'))],
          value: nativeToScVal(null),
          contractId: escrow,
        });
        return { status: 'DISPUTED', settledAt: 0 };
      });
      await expect(orders.cancelOrder(order.id, userKp.publicKey())).rejects.toThrow(/cannot cancel order at this stage/);
      const calls = notify.mock.calls.filter((c: any[]) => c[0]?.id === order.id && c[1] === 'DISPUTED');
      notify.mockRestore();
      const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(row.status).toBe('DISPUTED');
      expect(row.disputeAt?.toISOString()).toBe(EVENT);
      expect(calls).toHaveLength(1);
    });

    it('the order page records the dispute first, the indexer event arrives second: the signer and the event time land and each party has one notice', async () => {
      const EVENT = '2026-12-19T09:00:00.000Z';
      const order = await seedFiatPaid();
      const page = await prisma.order.update({
        where: { id: order.id },
        data: { status: 'DISPUTED', disputeAt: new Date(EVENT) },
        include: { lp: true },
      });
      const notifications = app.get(NotificationService);
      await notifications.notifyOrderStatus(page, 'DISPUTED');
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).onChainDisputedBy).toBeNull();
      const advanced = await indexer.applyEvent({
        id: `page-first-${order.tradeId.slice(0, 12)}`,
        ledgerClosedAt: EVENT,
        ledger: 3100,
        transactionIndex: 1,
        operationIndex: 0,
        topic: [nativeToScVal('disputed', { type: 'symbol' }), nativeToScVal(Buffer.from(order.tradeId, 'hex'))],
        value: nativeToScVal({ by: userKp.publicKey() }),
        contractId: escrow,
      });
      expect(advanced).toBe(1);
      const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(row.status).toBe('DISPUTED');
      expect(row.onChainDisputedBy).toBe(userKp.publicKey());
      expect(row.disputeAt?.toISOString()).toBe(EVENT);
      expect(row.eventPos).toBe(eventPosOf({ ledger: 3100, transactionIndex: 1, operationIndex: 0 }));
      const notices = await prisma.notification.findMany({ where: { orderId: order.id, event: 'DISPUTED' } });
      expect(notices.map((n) => n.address).sort()).toEqual([userKp.publicKey(), lpKp.publicKey()].sort());
    });

    it('events delivered twice leave a live post-settlement dispute alone, on a real database (B1)', async () => {
      const order = await seedFiatPaid();
      const topic = (name: string) => [nativeToScVal(name, { type: 'symbol' }), nativeToScVal(Buffer.from(order.tradeId, 'hex'))];
      const released = (n: number) => ({
        id: `b1-released-${n}`, ledgerClosedAt: '2026-12-19T08:00:00.000Z', ledger: 5101, transactionIndex: 0, operationIndex: 0,
        topic: topic('released'), value: nativeToScVal(null), contractId: escrow,
      });
      const disputed = (n: number) => ({
        id: `b1-disputed-${n}`, ledgerClosedAt: '2026-12-19T08:30:00.000Z', ledger: 5103, transactionIndex: 0, operationIndex: 0,
        topic: topic('disputed'), value: nativeToScVal({ by: userKp.publicKey() }), contractId: escrow,
      });
      await indexer.applyEvent(released(1));
      await indexer.applyEvent(disputed(1));
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('DISPUTED');
      await indexer.applyEvent(released(2));
      await indexer.applyEvent(disputed(2));
      const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(row.status).toBe('DISPUTED');
      expect(row.eventPos).toBe(eventPosOf({ ledger: 5103, transactionIndex: 0, operationIndex: 0 }));
    });

    describe('a refund and its pre-settlement verdict share one operation (B1)', () => {
      const SAME = { ledger: 6200, transactionIndex: 3, operationIndex: 1 };
      async function run(order: any, verdictFirst: boolean) {
        const tid = nativeToScVal(Buffer.from(order.tradeId, 'hex'));
        const refund = () =>
          indexer.applyEvent({ id: `same-op-refund-${order.id}`, ledgerClosedAt: '2026-12-19T08:00:00.000Z', ...SAME, topic: [nativeToScVal('refunded', { type: 'symbol' }), tid], value: nativeToScVal(null), contractId: escrow });
        const verdict = () =>
          indexer.applyEvent({ id: `same-op-verdict-${order.id}`, ledgerClosedAt: '2026-12-19T08:00:00.000Z', ...SAME, topic: [nativeToScVal('resolved', { type: 'symbol' }), tid], value: nativeToScVal({ released: false, post_settle: false }), contractId: escrow });
        if (verdictFirst) { await verdict(); await refund(); } else { await refund(); await verdict(); }
        return prisma.order.findUniqueOrThrow({ where: { id: order.id } });
      }
      it.each([['refund first', false], ['verdict first', true]])('%s: the row ends REFUNDED, settled and positioned', async (_l, verdictFirst) => {
        const row = await run(await seedDisputedOrder(), verdictFirst);
        expect(row.status).toBe('REFUNDED');
        expect(row.settledStatus).toBe('REFUNDED');
        expect(row.settledAt).not.toBeNull();
        expect(row.resolution).toBe('refunded');
        expect(row.eventPos).toBe(eventPosOf(SAME));
      });
    });

    it('a replayed settling event at exactly the position of a live dispute row: is refused and the dispute stays (B1 edge)', async () => {
      const order = await seedFiatPaid();
      const pos = { ledger: 6300, transactionIndex: 0, operationIndex: 0 };
      await prisma.order.update({ where: { id: order.id }, data: { status: 'DISPUTED', disputeAt: new Date(), eventPos: eventPosOf(pos) } });
      await indexer.applyEvent({
        id: 'equal-pos-released', ledgerClosedAt: '2026-12-19T08:00:00.000Z', ...pos,
        topic: [nativeToScVal('released', { type: 'symbol' }), nativeToScVal(Buffer.from(order.tradeId, 'hex'))],
        value: nativeToScVal(null), contractId: escrow,
      });
      const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(row.status).toBe('DISPUTED');
      expect(row.eventPos).toBe(eventPosOf(pos));
    });

    it('a user replacing a provider account that was already judged leaves the provider text in the audit log', async () => {
      const order = await seedFiatPaid();
      expect((await file(lpKp, order.id, 'provider judged words')).status).toBe(200);
      await prisma.order.update({
        where: { id: order.id },
        data: {
          status: 'RELEASED',
          settledStatus: 'RELEASED',
          resolution: 'released',
          settledAt: new Date(Date.now() - 60_000),
          disputeAt: new Date(Date.now() - 120_000),
        },
      });
      expect((await file(userKp, order.id, 'user rewrite')).status).toBe(200);
      const audits = await prisma.adminAudit.findMany({ where: { targetId: order.id, action: 'order.disputeFilingReplaced' } });
      expect(audits).toHaveLength(1);
      expect(audits[0].before).toMatchObject({ disputeBy: 'lp', disputeNote: 'provider judged words' });
      const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(row).toMatchObject({ disputeBy: 'user', disputeNote: 'user rewrite' });
    });

    it('a replaced account that changes between the read and the write is refused and nothing is audited', async () => {
      const order = await seedFiatPaid();
      expect((await file(lpKp, order.id, 'provider words')).status).toBe(200);
      const { state, spy } = raceTheFiling(order.id, { disputeNote: 'provider edited it meanwhile' });
      const res = await file(userKp, order.id, 'user words');
      spy.mockRestore();
      expect(state.raced).toBe(true);
      expect(res.status).toBe(409);
      expect(await prisma.adminAudit.count({ where: { targetId: order.id, action: 'order.disputeFilingReplaced' } })).toBe(0);
      const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(row).toMatchObject({ disputeBy: 'lp', disputeNote: 'provider edited it meanwhile' });
    });

    it('a row that turns DISPUTED between the read and the write refuses the filing and keeps it untouched', async () => {
      const order = await seedFiatPaid();
      const { state, spy } = raceTheFiling(order.id, { status: 'DISPUTED', disputeAt: new Date() });
      const res = await file(userKp, order.id, 'raced');
      spy.mockRestore();
      expect(state.raced).toBe(true);
      expect(res.status).toBe(409);
      const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(row).toMatchObject({ status: 'DISPUTED', disputeBy: null, disputeNote: null });
    });
  });
  it('a settling event sets eventPos, also when the order page already settled the row at its target (ADR 0045 RED 16)', async () => {
    const order = await seedDisputedOrder();
    await prisma.order.update({
      where: { id: order.id },
      data: { status: 'RELEASED', settledStatus: 'RELEASED', settledAt: new Date(), settlementTxHash: 'cd'.repeat(32) },
    });
    const at = { ledger: 2000, transactionIndex: 4, operationIndex: 0 };
    const released = {
      id: `rel-${order.tradeId.slice(0, 16)}`,
      topic: [nativeToScVal('released', { type: 'symbol' }), nativeToScVal(Buffer.from(order.tradeId, 'hex'))],
      value: nativeToScVal(null),
      contractId: escrow,
      txHash: 'cd'.repeat(32),
      ...at,
    };

    expect(await indexer.applyEvent(released)).toBe(0);

    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).eventPos).toBe(eventPosOf(at));
  });
});
