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
import { eventAt } from './indexer-test-kit';
import { OrderService } from '../order/order.service';
import { OrderStatusService } from '../order/order-status.service';
import { OutboxService } from '../outbox/outbox.service';
import { seedVerifiedProvider } from '../../test/e2e-provider';

delete process.env.RESEND_API_KEY;
delete process.env.ALERT_WEBHOOK_URL;

const noopStorage = {
  increment: async () => ({ totalHits: 0, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 }),
};

const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 0)]);
const PASSPHRASE = 'Test SDF Network ; September 2015';

function signChallenge(kp: Keypair, message: string): string {
  const payload = Buffer.concat([Buffer.from('Stellar Signed Message:\n', 'utf8'), Buffer.from(message, 'utf8')]);
  const hash = createHash('sha256').update(payload).digest();
  return Buffer.from(kp.sign(hash)).toString('base64');
}

const iso = (minutesAgo: number) => new Date(Math.floor(Date.now() / 1000) * 1000 - minutesAgo * 60_000).toISOString();
const sec = (at: string) => Math.floor(Date.parse(at) / 1000);

describe('dispute rounds on the real database (build paper, file A)', () => {
  jest.setTimeout(90_000);

  let app: INestApplication;
  let prisma: PrismaService;
  let indexer: any;
  let stellar: any;
  let status: OrderStatusService;
  let orders: OrderService;
  let outbox: OutboxService;
  const escrow = process.env.ESCROW_CONTRACT_ID as string;
  const userKp = Keypair.random();
  const lpKp = Keypair.random();
  const resolverKp = Keypair.random();
  const jwts = new Map<string, string>();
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
    status = app.get(OrderStatusService);
    orders = app.get(OrderService);
    outbox = app.get(OutboxService);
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
    const person = await prisma.person.create({ data: { email: 'user-rounds@e2e.test' } });
    userPersonId = person.id;
    await prisma.walletLink.upsert({
      where: { stellarAddress: userKp.publicKey() },
      update: { personId: person.id, status: 'ACTIVE' },
      create: { stellarAddress: userKp.publicKey(), personId: person.id, authMethod: 'SEP53' },
    });
    const lp = await seedVerifiedProvider(prisma, { stellarAddress: lpKp.publicKey(), contact: 'lp-rounds@e2e.test' });
    await prisma.lp.update({ where: { id: lp.id }, data: { alertEmail: 'lp-rounds@e2e.test' } });
    lpId = lp.id;
    for (const kp of [userKp, lpKp, resolverKp]) await jwtOf(kp);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    stellar.getTradeStatus.mockReset().mockResolvedValue(null);
    stellar.getTradeStatusStrict.mockReset().mockResolvedValue({ status: 'FIAT_PAID', settledAt: 0 });
    stellar.buildRaiseDisputeTx.mockReset().mockResolvedValue({ xdr: 'raise-dispute-xdr', networkPassphrase: PASSPHRASE });
    stellar.readEscrowResolver.mockReset().mockResolvedValue(resolverKp.publicKey());
  });

  async function jwtOf(kp: Keypair): Promise<string> {
    const cached = jwts.get(kp.publicKey());
    if (cached) return cached;
    const ch = await request(app.getHttpServer()).post('/auth/challenge').send({ address: kp.publicKey() }).expect(201);
    const nonce = ch.body.nonce as string;
    const res = await request(app.getHttpServer())
      .post('/auth/verify')
      .send({ address: kp.publicKey(), nonce, signature: signChallenge(kp, nonce) })
      .expect(201);
    jwts.set(kp.publicKey(), res.body.jwt);
    return res.body.jwt as string;
  }

  const as = (kp: Keypair) => ({ Authorization: `Bearer ${jwts.get(kp.publicKey())}` });
  const get = (kp: Keypair, path: string) => request(app.getHttpServer()).get(path).set(as(kp));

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

  const seedRefundedTopUp = (over: Record<string, any> = {}) =>
    seedOrder({
      status: 'REFUNDED',
      settledStatus: 'REFUNDED',
      settledAt: new Date(iso(5)),
      postSettleDeadline: BigInt(sec(iso(5)) + 3600),
      ...over,
    });

  const row = (id: string) => prisma.order.findUniqueOrThrow({ where: { id } });
  const rowWithLp = (id: string) => prisma.order.findUniqueOrThrow({ where: { id }, include: { lp: true } });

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
  const settledEv = (o: any, name: 'released' | 'refunded', off: number, when: string) => evt(o, name, off, when, nativeToScVal(null));
  const verdictEv = (o: any, released: boolean, postSettle: boolean, off: number, when: string) =>
    evt(o, 'resolved', off, when, nativeToScVal({ released, post_settle: postSettle }));

  const settledChain = (state: 'RELEASED' | 'REFUNDED', settledAtIso: string) => ({
    status: state,
    settledAt: sec(settledAtIso),
    liabilityEstablished: false,
    slashDeadline: 0n,
    postSettleDeadline: BigInt(sec(settledAtIso) + 3600),
  });
  const disputedChain = (raisedAtIso: string) => ({
    status: 'DISPUTED',
    settledAt: 0,
    resolverDeadline: BigInt(sec(raisedAtIso) + 86400),
  });
  const setChain = (trade: any) => {
    stellar.getTradeStatus.mockResolvedValue(trade);
    stellar.getTradeStatusStrict.mockResolvedValue(trade);
  };

  async function uploadEvidence(kp: Keypair, id: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post(`/orders/${id}/dispute-evidence`)
      .set(as(kp))
      .attach('file', JPG, { filename: 'e.jpg', contentType: 'image/jpeg' })
      .expect(200);
    return res.body.evidence_url as string;
  }

  async function draft(kp: Keypair, id: string, note: string, withFile: boolean): Promise<string | undefined> {
    const evidenceUrl = withFile ? await uploadEvidence(kp, id) : undefined;
    await request(app.getHttpServer())
      .post(`/orders/${id}/dispute`)
      .set(as(kp))
      .send({ reason: 'OTHER', note, ...(evidenceUrl ? { evidenceUrl } : {}) })
      .expect(200);
    return evidenceUrl;
  }

  async function resolverRow(id: string) {
    const res = await get(resolverKp, '/admin/orders?limit=200').expect(200);
    return (res.body as any[]).find((o) => o.id === id);
  }

  const noticesOf = (id: string, prefix: string) =>
    prisma.notification.findMany({ where: { orderId: id, event: { startsWith: prefix } }, orderBy: { id: 'asc' } });
  const emailsOf = (id: string, prefix: string) =>
    prisma.outboxMessage.findMany({ where: { dedupeKey: { startsWith: `email:${id}:${prefix}` } } });
  const audits = (id: string, action = 'order.disputeRoundClosed') =>
    prisma.adminAudit.findMany({ where: { targetId: id, action } });

  const A5_RELEASED = iso(55);
  const A5_D1 = iso(50);
  const A5_V1 = iso(45);
  const A5_D2 = iso(30);

  async function lateVerdictUntilBeforeDispute2(
    verdictAt = A5_V1,
    d2At = A5_D2,
    settled: 'released' | 'refunded' = 'released',
    slashDeadline = 0n,
  ) {
    const o = await seedOrder();
    stellar.getTradeStatus.mockResolvedValue(disputedChain(d2At));
    await status.refreshOrderStatus(o.id, await rowWithLp(o.id));
    expect((await row(o.id)).status).toBe('DISPUTED');
    stellar.getTradeStatusStrict.mockResolvedValue({ ...disputedChain(d2At), liabilityEstablished: false, slashDeadline, postSettleDeadline: BigInt(sec(A5_RELEASED) + 3600) });
    expect(await indexer.applyEvent(settledEv(o, settled, 1, A5_RELEASED))).toBe(1);
    expect(await indexer.applyEvent(disputedEv(o, userKp.publicKey(), 2, A5_D1))).toBe(1);
    expect(await indexer.applyEvent(verdictEv(o, true, true, 3, verdictAt))).toBe(1);
    return o;
  }

  it.each([
    ['the provider', () => lpKp],
    ['the resolver', () => resolverKp],
  ])('A1 a filing only its author signed stays the author\u2019s: %s signs, so the other side and the resolver get no text and no file, before, during and after the verdict', async (_l, signerOf) => {
    const signer = signerOf();
    const o = await seedOrder();
    const key = (await draft(userKp, o.id, 'user draft words', true)) as string;

    const lpBefore = await get(lpKp, `/orders/${o.id}`).expect(200);
    expect(lpBefore.body.dispute_note).toBeNull();
    await get(lpKp, `/orders/${o.id}/dispute-evidence`).expect(404);

    expect(await indexer.applyEvent(disputedEv(o, signer.publicKey(), 1, A5_D1))).toBe(1);
    expect((await row(o.id)).onChainDisputedBy).toBe(signer.publicKey());

    const lpDuring = await get(lpKp, `/orders/${o.id}`).expect(200);
    expect(lpDuring.body.dispute_note).toBeNull();
    expect(lpDuring.body.dispute_evidence_url).toBeNull();
    await get(lpKp, `/orders/${o.id}/dispute-evidence`).expect(404);
    expect((await resolverRow(o.id)).dispute_note).toBeNull();
    await get(resolverKp, `/orders/${o.id}/dispute-evidence`).expect(404);
    const own = await get(userKp, `/orders/${o.id}`).expect(200);
    expect(own.body.dispute_note).toBe('user draft words');
    await get(userKp, `/orders/${o.id}/dispute-evidence`).expect(200);

    setChain(settledChain('RELEASED', A5_V1));
    expect(await indexer.applyEvent(verdictEv(o, true, false, 2, A5_V1))).toBe(1);

    const lpAfter = await get(lpKp, `/orders/${o.id}`).expect(200);
    expect(lpAfter.body.dispute_note).toBeNull();
    expect(lpAfter.body.dispute_evidence_url).toBeNull();
    await get(lpKp, `/orders/${o.id}/dispute-evidence`).expect(404);
    await get(resolverKp, `/orders/${o.id}/dispute-evidence`).expect(404);
    expect((await resolverRow(o.id)).dispute_note).toBeNull();
    expect((await row(o.id)).disputeEvidenceUrl).toBeNull();
    const closed = await audits(o.id);
    expect(closed).toHaveLength(1);
    expect((closed[0].before as any).disputeEvidenceUrl).toBe(key);
  });

  it('A2 the user\u2019s signed filing stays open to the provider after a refund whose verdict is not read; no new filing or dispute transaction while the round is open, and both work once the verdict closes it', async () => {
    const o = await seedOrder();
    await draft(userKp, o.id, 'signed user words', false);
    expect(await indexer.applyEvent(disputedEv(o, userKp.publicKey(), 1, A5_D1))).toBe(1);
    const refundedAt = iso(5);
    setChain(settledChain('REFUNDED', refundedAt));
    expect(await indexer.applyEvent(settledEv(o, 'refunded', 2, refundedAt))).toBe(1);
    const settled = await row(o.id);
    expect(settled).toMatchObject({ status: 'REFUNDED', onChainDisputedBy: userKp.publicKey() });

    const lpView = await get(lpKp, `/orders/${o.id}`).expect(200);
    expect(lpView.body.dispute_note).toBe('signed user words');

    await request(app.getHttpServer())
      .post(`/orders/${o.id}/dispute`)
      .set(as(userKp))
      .send({ reason: 'OTHER', note: 'a second filing' })
      .expect(409);
    await get(userKp, `/orders/${o.id}/tx/raise-dispute`).expect(409);
    const userView = await get(userKp, `/orders/${o.id}`).expect(200);
    expect(userView.body.post_settle_dispute_until).toBeNull();
    expect((await row(o.id)).disputeNote).toBe('signed user words');

    setChain(settledChain('REFUNDED', refundedAt));
    expect(await indexer.applyEvent(verdictEv(o, false, false, 3, iso(4)))).toBe(1);
    await request(app.getHttpServer())
      .post(`/orders/${o.id}/dispute`)
      .set(as(userKp))
      .send({ reason: 'OTHER', note: 'a second filing' })
      .expect(200);
    await get(userKp, `/orders/${o.id}/tx/raise-dispute`).expect(200);
    const after = await get(userKp, `/orders/${o.id}`).expect(200);
    expect(after.body.post_settle_dispute_until).not.toBeNull();
  });

  it('A3 a signer that lands between the read and the write of postDispute, with the page putting the old status back: 409 and nothing saved', async () => {
    const dispute = iso(2);
    const inject = async (o: any) => {
      await indexer.applyEvent(disputedEv(o, lpKp.publicKey(), 1, dispute));
      const fresh = await rowWithLp(o.id);
      stellar.getTradeStatus.mockResolvedValueOnce({
        status: 'REFUNDED',
        settledAt: sec(iso(5)),
        resolverDeadline: BigInt(sec(dispute) + 86400),
      });
      await status.refreshOrderStatus(o.id, fresh);
      return { xdr: 'raise-dispute-xdr', networkPassphrase: PASSPHRASE };
    };

    const raced = await seedRefundedTopUp();
    let snapshot: any;
    stellar.buildRaiseDisputeTx.mockImplementationOnce(async () => {
      const result = await inject(raced);
      snapshot = await row(raced.id);
      return result;
    });
    const gap = await request(app.getHttpServer())
      .post(`/orders/${raced.id}/dispute`)
      .set(as(userKp))
      .send({ reason: 'OTHER', note: 'filed in the gap' });
    expect(snapshot).toMatchObject({ status: 'REFUNDED', onChainDisputedBy: lpKp.publicKey() });
    expect(gap.status).toBe(409);
    expect(await row(raced.id)).toMatchObject({ disputeBy: null, disputeNote: null });

    const control = await seedRefundedTopUp();
    await request(app.getHttpServer())
      .post(`/orders/${control.id}/dispute`)
      .set(as(userKp))
      .send({ reason: 'OTHER', note: 'filed with no gap' })
      .expect(200);
    expect(await row(control.id)).toMatchObject({ disputeBy: 'user', disputeNote: 'filed with no gap' });
  });

  describe('A4 the file of a round is dropped unless its author signed', () => {
    it('row 1: the author signed, the file stays', async () => {
      const o = await seedOrder();
      const key = (await draft(userKp, o.id, 'mine', true)) as string;
      await indexer.applyEvent(disputedEv(o, userKp.publicKey(), 1, A5_D1));
      setChain(settledChain('RELEASED', A5_V1));
      await indexer.applyEvent(verdictEv(o, true, false, 2, A5_V1));
      expect((await row(o.id)).disputeEvidenceUrl).toBe(key);
      expect(((await audits(o.id))[0].before as any).disputeEvidenceUrl).toBe(key);
    });

    it('row 2: the other side signed, the file goes and the audit row keeps its key', async () => {
      const o = await seedOrder();
      const key = (await draft(userKp, o.id, 'mine', true)) as string;
      await indexer.applyEvent(disputedEv(o, lpKp.publicKey(), 1, A5_D1));
      setChain(settledChain('RELEASED', A5_V1));
      await indexer.applyEvent(verdictEv(o, true, false, 2, A5_V1));
      expect((await row(o.id)).disputeEvidenceUrl).toBeNull();
      expect(((await audits(o.id))[0].before as any).disputeEvidenceUrl).toBe(key);
    });

    it('row 3: the dispute event was lost, the file goes', async () => {
      const o = await seedOrder();
      const key = (await draft(userKp, o.id, 'mine', true)) as string;
      stellar.getTradeStatus.mockResolvedValue(disputedChain(A5_D1));
      await status.refreshOrderStatus(o.id, await rowWithLp(o.id));
      expect(await row(o.id)).toMatchObject({ status: 'DISPUTED', onChainDisputedBy: null });
      setChain(settledChain('RELEASED', A5_V1));
      await indexer.applyEvent(verdictEv(o, true, false, 2, A5_V1));
      expect((await row(o.id)).disputeEvidenceUrl).toBeNull();
      expect(((await audits(o.id))[0].before as any).disputeEvidenceUrl).toBe(key);
    });

    it('row 4: no text in the new round, the older file stays untouched', async () => {
      const o = await seedOrder();
      const key = (await draft(userKp, o.id, 'mine', true)) as string;
      await indexer.applyEvent(disputedEv(o, userKp.publicKey(), 1, A5_D1));
      setChain(settledChain('RELEASED', A5_V1));
      await indexer.applyEvent(verdictEv(o, true, false, 2, A5_V1));
      expect((await row(o.id)).disputeEvidenceUrl).toBe(key);
      expect(await indexer.applyEvent(disputedEv(o, lpKp.publicKey(), 3, A5_D2))).toBe(1);
      stellar.getTradeStatusStrict.mockResolvedValue(settledChain('RELEASED', A5_V1));
      expect(await indexer.applyEvent(verdictEv(o, true, true, 4, iso(25)))).toBe(1);
      const after = await row(o.id);
      expect(after.disputeBy).toBeNull();
      expect(after.disputeEvidenceUrl).toBe(key);
    });
  });

  const lostOf = async () => (await prisma.lp.findUniqueOrThrow({ where: { id: lpId } })).disputesLost;

  it('A5 a late verdict closes round 1 before dispute 2 arrives, writes the decision and its notice, counts the provider\u2019s loss once, and leaves the status alone', async () => {
    const lostBefore = await lostOf();
    const o = await lateVerdictUntilBeforeDispute2();
    expect(await lostOf()).toBe(lostBefore + 1);
    expect(await indexer.applyEvent(verdictEv(o, true, true, 3, A5_V1))).toBe(0);
    expect(await lostOf()).toBe(lostBefore + 1);
    const before = await row(o.id);
    expect(before).toMatchObject({ status: 'DISPUTED', onChainDisputedBy: null, resolution: 'released', disputeBy: null });
    const closed = await audits(o.id);
    expect(closed).toHaveLength(1);
    expect((closed[0].before as any).onChainDisputedBy).toBe(userKp.publicKey());
    expect((closed[0].before as any).disputeAt).toBe(A5_D1);

    const decided = await noticesOf(o.id, 'DISPUTE_DECIDED:');
    expect(decided.map((n) => n.address).sort()).toEqual([userKp.publicKey(), lpKp.publicKey()].sort());
    const caseNo = `#${o.id.slice(-6).toUpperCase()}`;
    for (const n of decided) {
      expect(n.body).toContain(`Case ${caseNo}`);
      expect(n.body).toMatch(/moved no USDC/);
      expect(n.body).toContain('Another dispute is already open on this order. It is decided separately.');
      expect(n.body).not.toMatch(/can still open/i);
      expect(n.body).not.toMatch(/If you disagree/);
      expect(n.body).not.toMatch(/stays as it was settled/);
      expect(n.body).not.toMatch(/stake/);
    }

    expect(await indexer.applyEvent(disputedEv(o, lpKp.publicKey(), 4, A5_D2))).toBe(1);
    const after = await row(o.id);
    expect(after).toMatchObject({ status: 'DISPUTED', onChainDisputedBy: lpKp.publicKey() });
    expect(after.disputeAt?.toISOString()).toBe(A5_D2);
  });

  it('A5c a top-up settled as refunded, so the provider holds the USDC, and a late verdict for the user while the stake can still be taken tells the user they may be paid from it', async () => {
    const o = await lateVerdictUntilBeforeDispute2(A5_V1, A5_D2, 'refunded', BigInt(sec(iso(0)) + 86400));
    const decided = await noticesOf(o.id, 'DISPUTE_DECIDED:');
    const userNotice = decided.find((n) => n.address === userKp.publicKey());
    expect(userNotice?.body).toContain("You may be paid from the provider's stake");
  });

  it('A5b a late verdict whose dispute time is not later than the verdict adds no line about another dispute and no tail', async () => {
    const o = await lateVerdictUntilBeforeDispute2(A5_D2, A5_D2);
    const decided = await noticesOf(o.id, 'DISPUTE_DECIDED:');
    expect(decided).toHaveLength(2);
    for (const n of decided) {
      expect(n.body).toMatch(/moved no USDC/);
      expect(n.body).not.toContain('Another dispute is already open');
      expect(n.body).not.toMatch(/can still open/i);
      expect(n.body).not.toMatch(/stays as it was settled/);
    }
  });

  it('A6 a lost verdict: dispute 2 closes round 1, leaving only the file its author signed, round 1\u2019s time in the audit row and round 2\u2019s signer on the row', async () => {
    const o = await seedOrder();
    const key = (await draft(userKp, o.id, 'round one words', true)) as string;
    await indexer.applyEvent(disputedEv(o, userKp.publicKey(), 1, A5_D1));
    expect(await indexer.applyEvent(disputedEv(o, lpKp.publicKey(), 2, A5_D2))).toBe(1);
    const after = await row(o.id);
    expect(after).toMatchObject({
      status: 'DISPUTED',
      disputeBy: null,
      disputeReason: null,
      disputeNote: null,
      onChainDisputedBy: lpKp.publicKey(),
      disputeEvidenceUrl: key,
    });
    expect(after.disputeAt?.toISOString()).toBe(A5_D2);
    const closed = await audits(o.id);
    expect(closed).toHaveLength(1);
    expect(closed[0].before).toMatchObject({ disputeAt: A5_D1, onChainDisputedBy: userKp.publicKey(), disputeNote: 'round one words' });
  });

  describe('A7 a verdict delivered again while round 2 is open changes nothing', () => {
    const snapshot = async (id: string) => {
      const r = await row(id);
      return {
        status: r.status,
        signer: r.onChainDisputedBy,
        disputeAt: r.disputeAt?.toISOString(),
        resolution: r.resolution,
        eventPos: r.eventPos.toString(),
        by: r.disputeBy,
        audits: (await audits(id)).length,
        notices: (await prisma.notification.count({ where: { orderId: id } })),
      };
    };

    it('post-settlement arm', async () => {
      const o = await lateVerdictUntilBeforeDispute2();
      await indexer.applyEvent(disputedEv(o, lpKp.publicKey(), 4, A5_D2));
      const before = await snapshot(o.id);
      expect(await indexer.applyEvent(verdictEv(o, true, true, 3, A5_V1))).toBe(0);
      expect(await snapshot(o.id)).toEqual(before);
    });

    it('pre-settlement arm', async () => {
      const o = await seedOrder();
      await indexer.applyEvent(disputedEv(o, userKp.publicKey(), 1, A5_D1));
      setChain(settledChain('RELEASED', A5_V1));
      expect(await indexer.applyEvent(verdictEv(o, true, false, 2, A5_V1))).toBe(1);
      await indexer.applyEvent(disputedEv(o, lpKp.publicKey(), 3, A5_D2));
      const before = await snapshot(o.id);
      expect(before.status).toBe('DISPUTED');
      expect(await indexer.applyEvent(verdictEv(o, true, false, 2, A5_V1))).toBe(0);
      expect(await snapshot(o.id)).toEqual(before);
    });
  });

  const TWO_SETTLED = iso(60);
  const TWO_D1 = iso(50);
  const TWO_V1 = iso(45);
  const TWO_D2 = iso(30);
  const TWO_V2 = iso(25);

  async function settledOrderWithTwoRounds(secondVerdictAfterSecondDispute: boolean) {
    const o = await seedOrder();
    expect(await indexer.applyEvent(settledEv(o, 'released', 1, TWO_SETTLED))).toBe(1);
    setChain(settledChain('RELEASED', TWO_SETTLED));
    expect(await indexer.applyEvent(disputedEv(o, userKp.publicKey(), 2, TWO_D1))).toBe(1);
    await indexer.applyEvent(verdictEv(o, true, true, 3, TWO_V1));
    if (secondVerdictAfterSecondDispute) {
      expect(await indexer.applyEvent(disputedEv(o, lpKp.publicKey(), 4, TWO_D2))).toBe(1);
    }
    await indexer.applyEvent(verdictEv(o, true, true, 5, TWO_V2));
    return o;
  }

  it('A8 two full rounds on a settled order give two opened and two decided notices per party and two emails of each kind per reachable party', async () => {
    const o = await settledOrderWithTwoRounds(true);
    const t1 = sec(TWO_D1);
    const t2 = sec(TWO_D2);
    const opened = await noticesOf(o.id, 'DISPUTED:');
    expect(opened.map((n) => `${n.address}|${n.event}`).sort()).toEqual(
      [userKp.publicKey(), lpKp.publicKey()].flatMap((a) => [`${a}|DISPUTED:${t1}`, `${a}|DISPUTED:${t2}`]).sort(),
    );
    const decided = await noticesOf(o.id, 'DISPUTE_DECIDED:');
    expect(decided).toHaveLength(4);
    expect(decided.filter((n) => n.address === userKp.publicKey())).toHaveLength(2);
    expect(decided.filter((n) => n.address === lpKp.publicKey())).toHaveLength(2);
    expect(decided.map((n) => n.event)).toContain(`DISPUTE_DECIDED:${verdictEv(o, true, true, 3, TWO_V1).id}`);
    expect(decided.map((n) => n.event)).toContain(`DISPUTE_DECIDED:${verdictEv(o, true, true, 5, TWO_V2).id}`);
    const openedMail = (await emailsOf(o.id, 'DISPUTED:')).map((m) => m.dedupeKey).sort();
    expect(openedMail).toEqual(
      [userPersonId, lpId].flatMap((r) => [`email:${o.id}:DISPUTED:${t1}:${r}`, `email:${o.id}:DISPUTED:${t2}:${r}`]).sort(),
    );
    const decidedMail = await emailsOf(o.id, 'DISPUTE_DECIDED:');
    expect(decidedMail).toHaveLength(4);
    expect(new Set(decidedMail.map((m) => m.dedupeKey)).size).toBe(4);
  });

  it('A9 two verdicts with the second dispute event lost still give two decided notices per party', async () => {
    const o = await settledOrderWithTwoRounds(false);
    const decided = await noticesOf(o.id, 'DISPUTE_DECIDED:');
    expect(decided).toHaveLength(4);
    expect(decided.filter((n) => n.address === userKp.publicKey())).toHaveLength(2);
    expect(decided.filter((n) => n.address === lpKp.publicKey())).toHaveLength(2);
    expect(new Set(decided.map((n) => n.event)).size).toBe(2);
  });

  describe('A10 a notice that cannot be written leaves nothing behind, and the next delivery writes everything', () => {
    type Scenario = { o: any; target: any; prefix: string; expectStatus: string };

    async function build(kind: 'dispute' | 'pre' | 'post' | 'late'): Promise<Scenario> {
      if (kind === 'dispute') {
        const o = await seedOrder();
        return { o, target: disputedEv(o, userKp.publicKey(), 1, A5_D1), prefix: 'DISPUTED:', expectStatus: 'DISPUTED' };
      }
      if (kind === 'pre') {
        const o = await seedOrder();
        await indexer.applyEvent(disputedEv(o, userKp.publicKey(), 1, A5_D1));
        setChain(settledChain('RELEASED', A5_V1));
        return { o, target: verdictEv(o, true, false, 2, A5_V1), prefix: 'DISPUTE_DECIDED:', expectStatus: 'RELEASED' };
      }
      if (kind === 'post') {
        const o = await seedOrder();
        await indexer.applyEvent(settledEv(o, 'released', 1, A5_RELEASED));
        await indexer.applyEvent(disputedEv(o, userKp.publicKey(), 2, A5_D1));
        setChain(settledChain('RELEASED', A5_RELEASED));
        return { o, target: verdictEv(o, true, true, 3, A5_V1), prefix: 'DISPUTE_DECIDED:', expectStatus: 'RELEASED' };
      }
      const o = await seedOrder();
      stellar.getTradeStatus.mockResolvedValue(disputedChain(A5_D2));
      await status.refreshOrderStatus(o.id, await rowWithLp(o.id));
      await indexer.applyEvent(settledEv(o, 'released', 1, A5_RELEASED));
      await indexer.applyEvent(disputedEv(o, userKp.publicKey(), 2, A5_D1));
      stellar.getTradeStatusStrict.mockResolvedValue({ ...disputedChain(A5_D2), liabilityEstablished: false, slashDeadline: 0n, postSettleDeadline: BigInt(sec(A5_RELEASED) + 3600) });
      return { o, target: verdictEv(o, true, true, 3, A5_V1), prefix: 'DISPUTE_DECIDED:', expectStatus: 'DISPUTED' };
    }

    it.each(['dispute', 'pre', 'post', 'late'] as const)('%s', async (kind) => {
      const { o, target, prefix, expectStatus } = await build(kind);
      const kept = async () => {
        const r = await row(o.id);
        return {
          status: r.status,
          signer: r.onChainDisputedBy,
          resolution: r.resolution,
          eventPos: r.eventPos.toString(),
          disputeAt: r.disputeAt?.toISOString(),
          notices: await prisma.notification.count({ where: { orderId: o.id } }),
          claim: await prisma.indexedEvent.count({ where: { id: target.id } }),
          audits: (await audits(o.id)).length,
        };
      };
      const before = await kept();
      const spy = jest.spyOn(outbox, 'enqueue').mockRejectedValueOnce(new Error('outbox down'));
      try {
        await expect(indexer.applyEvent(target)).rejects.toThrow('outbox down');
      } finally {
        spy.mockRestore();
      }
      expect(await kept()).toEqual(before);
      expect(await noticesOf(o.id, prefix)).toHaveLength(0);

      expect(await indexer.applyEvent(target)).toBe(1);
      expect((await row(o.id)).status).toBe(expectStatus);
      expect(await noticesOf(o.id, prefix)).toHaveLength(2);
      expect((await emailsOf(o.id, prefix)).length).toBe(2);
      if (kind !== 'dispute') expect(await prisma.indexedEvent.count({ where: { id: target.id } })).toBe(1);
    });
  });

  it('A11 a notice that cannot be written in a page refresh returns the old order and writes nothing; the next load writes both', async () => {
    const o = await seedOrder();
    stellar.getTradeStatus.mockResolvedValue(disputedChain(A5_D1));
    const spy = jest.spyOn(outbox, 'enqueue').mockRejectedValueOnce(new Error('outbox down'));
    let returned: any;
    try {
      returned = await status.refreshOrderStatus(o.id, await rowWithLp(o.id));
    } finally {
      spy.mockRestore();
    }
    expect(returned.status).toBe('FIAT_PAID');
    expect(await row(o.id)).toMatchObject({ status: 'FIAT_PAID', disputeAt: null });
    expect(await noticesOf(o.id, 'DISPUTED:')).toHaveLength(0);

    const next = await status.refreshOrderStatus(o.id, await rowWithLp(o.id));
    expect(next.status).toBe('DISPUTED');
    expect((await row(o.id)).disputeAt?.toISOString()).toBe(A5_D1);
    expect(await noticesOf(o.id, 'DISPUTED:')).toHaveLength(2);
    expect(await emailsOf(o.id, 'DISPUTED:')).toHaveLength(2);
  });

  it('A15 a page read that shows DISPUTED without a dispute time writes the status and sends no notice; the indexer\u2019s event sends it', async () => {
    const o = await seedOrder();
    stellar.getTradeStatus.mockResolvedValue({ status: 'DISPUTED', settledAt: 0 });
    await status.refreshOrderStatus(o.id, await rowWithLp(o.id));
    expect(await row(o.id)).toMatchObject({ status: 'DISPUTED', disputeAt: null });
    expect(await noticesOf(o.id, 'DISPUTED:')).toHaveLength(0);
    expect(await emailsOf(o.id, 'DISPUTED:')).toHaveLength(0);
    expect(await indexer.applyEvent(disputedEv(o, userKp.publicKey(), 1, A5_D1))).toBe(1);
    expect(await noticesOf(o.id, 'DISPUTED:')).toHaveLength(2);
  });

  describe('A12 the page and the indexer name one dispute by the chain\u2019s time, so each party gets one notice', () => {
    const EVENT = iso(180);

    it('page first, then the event', async () => {
      const o = await seedOrder();
      stellar.getTradeStatus.mockResolvedValue(disputedChain(EVENT));
      await status.refreshOrderStatus(o.id, await rowWithLp(o.id));
      expect((await row(o.id)).disputeAt?.toISOString()).toBe(EVENT);
      expect(await indexer.applyEvent(disputedEv(o, userKp.publicKey(), 1, EVENT))).toBe(1);
      const opened = await noticesOf(o.id, 'DISPUTED:');
      expect(opened.map((n) => `${n.address}|${n.event}`).sort()).toEqual(
        [userKp.publicKey(), lpKp.publicKey()].map((a) => `${a}|DISPUTED:${sec(EVENT)}`).sort(),
      );
      expect(await emailsOf(o.id, 'DISPUTED:')).toHaveLength(2);
    });

    it('cancelOrder first, then the event', async () => {
      const o = await seedOrder();
      stellar.getTradeStatusStrict.mockResolvedValue(disputedChain(EVENT));
      await expect(orders.cancelOrder(o.id, userKp.publicKey())).rejects.toThrow(/cannot cancel order at this stage/);
      expect((await row(o.id)).disputeAt?.toISOString()).toBe(EVENT);
      expect(await indexer.applyEvent(disputedEv(o, userKp.publicKey(), 1, EVENT))).toBe(1);
      const opened = await noticesOf(o.id, 'DISPUTED:');
      expect(opened.map((n) => `${n.address}|${n.event}`).sort()).toEqual(
        [userKp.publicKey(), lpKp.publicKey()].map((a) => `${a}|DISPUTED:${sec(EVENT)}`).sort(),
      );
    });
  });

  it('A13 the same dispute event delivered twice writes no new row', async () => {
    const o = await seedOrder();
    const ev = disputedEv(o, userKp.publicKey(), 1, A5_D1);
    expect(await indexer.applyEvent(ev)).toBe(1);
    const count = async () => ({
      notices: (await noticesOf(o.id, 'DISPUTED:')).length,
      mail: (await emailsOf(o.id, 'DISPUTED:')).length,
      all: await prisma.notification.count({ where: { orderId: o.id } }),
    });
    const first = await count();
    expect(first.notices).toBe(2);
    expect(await indexer.applyEvent(ev)).toBe(0);
    expect(await count()).toEqual(first);
    expect((await row(o.id)).onChainDisputedBy).toBe(userKp.publicKey());
    expect(await audits(o.id)).toHaveLength(0);
  });

  it('A14 sending an unchanged filing again writes no audit row', async () => {
    const o = await seedRefundedTopUp({
      disputeAt: new Date(iso(20)),
      disputeClosedAt: new Date(iso(10)),
      resolution: 'refunded',
    });
    const send = async () =>
      request(app.getHttpServer())
        .post(`/orders/${o.id}/dispute`)
        .set(as(userKp))
        .send({ reason: 'OTHER', note: 'the same words' })
        .expect(200);
    await send();
    await send();
    expect(await audits(o.id, 'order.disputeFilingReplaced')).toHaveLength(0);
  });
});
