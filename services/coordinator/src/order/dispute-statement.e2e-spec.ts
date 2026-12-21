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
import { IndexerService } from '../indexer/indexer.service';
import { eventAt } from '../indexer/indexer-test-kit';
import { OrderStatusService } from './order-status.service';
import { ObjectStorageService } from '../storage/object-storage.service';
import { seedVerifiedProvider } from '../../test/e2e-provider';

delete process.env.RESEND_API_KEY;
delete process.env.ALERT_WEBHOOK_URL;

const noopStorage = {
  increment: async () => ({ totalHits: 0, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 }),
};

const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 0)]);
const PASSPHRASE = 'Test SDF Network ; September 2015';

const caseOf = (id: string) => `#${id.slice(-6).toUpperCase()}`;
const UNCONFIRMED = (id: string) =>
  `Your side was not saved. We could not confirm the current state of this dispute. Keep this page open, wait a minute, then press "Send my side" again. If this message comes back, write to support@lolipay.app and name case ${caseOf(id)}.`;
const FILE_NOT_STORED = 'Your side was not saved, because your file could not be stored. Keep this page open, wait a minute, then press "Send my side" again.';
const EMPTY_TEXT = 'Your text is empty, so nothing was saved. Write your side, then press "Send my side" again.';
const TOO_LONG = 'Your text is longer than 500 characters, so nothing was saved. Shorten it, then press "Send my side" again.';
const HIDDEN_CHAR = 'Your text contains a hidden character that we cannot accept, so nothing was saved. Type your text again instead of pasting it, then press "Send my side" again.';
const ANOTHER_ROUND =
  'Your side was not saved, because the record of this dispute changed while you were sending it and there may be a new dispute now. Copy your text, reload the page, and if it still shows a form for your side, send the text again only if it still fits.';
const ALREADY_SAVED = (id: string) =>
  `Your side of this dispute is already saved and cannot be changed. If something is missing, write to support@lolipay.app and name case ${caseOf(id)}.`;
const NO_LONGER = 'This order is no longer in dispute, so your text was not saved. Reload the page to see its status.';
const HOLDER = (id: string) =>
  `You cannot open a dispute on this order, because it was settled with the USDC going to your wallet. A dispute would bring you nothing more. If the other side opens one, you get a notice and can add your side in writing. If something else is wrong, write to support@lolipay.app and name case ${caseOf(id)}.`;

function signChallenge(kp: Keypair, message: string): string {
  const payload = Buffer.concat([Buffer.from('Stellar Signed Message:\n', 'utf8'), Buffer.from(message, 'utf8')]);
  const hash = createHash('sha256').update(payload).digest();
  return Buffer.from(kp.sign(hash)).toString('base64');
}

const iso = (minutesAgo: number) => new Date(Math.floor(Date.now() / 1000) * 1000 - minutesAgo * 60_000).toISOString();
const sec = (at: string) => Math.floor(Date.parse(at) / 1000);
const messagesOf = (body: any): string[] => ([] as string[]).concat(body?.message ?? []);

describe('dispute statements on the real database (build paper, file B)', () => {
  jest.setTimeout(90_000);

  let app: INestApplication;
  let prisma: PrismaService;
  let indexer: any;
  let stellar: any;
  let status: OrderStatusService;
  let storage: ObjectStorageService;
  const escrow = process.env.ESCROW_CONTRACT_ID as string;
  const userKp = Keypair.random();
  const lpKp = Keypair.random();
  const resolverKp = Keypair.random();
  const strangerKp = Keypair.random();
  const jwts = new Map<string, string>();
  let userPersonId: string;
  let lpId: string;

  type Provider = { kp: Keypair; id: string };
  let provider: Provider;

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
    storage = app.get(ObjectStorageService);
    await storage.ensureBucket();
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
    const person = await prisma.person.create({ data: { email: 'user-statements@e2e.test' } });
    userPersonId = person.id;
    await prisma.walletLink.upsert({
      where: { stellarAddress: userKp.publicKey() },
      update: { personId: person.id, status: 'ACTIVE' },
      create: { stellarAddress: userKp.publicKey(), personId: person.id, authMethod: 'SEP53' },
    });
    const lp = await seedVerifiedProvider(prisma, { stellarAddress: lpKp.publicKey(), contact: 'lp-statements@e2e.test' });
    lpId = lp.id;
    provider = { kp: lpKp, id: lp.id };
    for (const kp of [userKp, lpKp, resolverKp, strangerKp]) await jwtOf(kp);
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

  async function makeProvider(lpStatus: 'APPROVED' | 'SUSPENDED' | 'REVOKED'): Promise<Provider> {
    const kp = Keypair.random();
    const lp = await seedVerifiedProvider(prisma, { stellarAddress: kp.publicKey(), contact: `${kp.publicKey().slice(0, 8)}@e2e.test` });
    if (lpStatus !== 'APPROVED') await prisma.lp.update({ where: { id: lp.id }, data: { status: lpStatus } });
    await jwtOf(kp);
    return { kp, id: lp.id };
  }

  const T1 = iso(50);
  const V1 = iso(45);
  const T2 = iso(30);
  const RELEASED_AT = iso(55);

  async function seedOrder(over: Record<string, any> = {}, who: Provider = provider) {
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 7200);
    return prisma.order.create({
      data: {
        personId: userPersonId,
        userAddress: userKp.publicKey(),
        lpWallet: who.kp.publicKey(),
        lpId: who.id,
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

  const seedDisputed = (over: Record<string, any> = {}, who: Provider = provider) =>
    seedOrder({ status: 'DISPUTED', disputeAt: new Date(T1), onChainDisputedBy: userKp.publicKey(), ...over }, who);

  const row = (id: string) => prisma.order.findUniqueOrThrow({ where: { id } });
  const rowWithLp = (id: string) => prisma.order.findUniqueOrThrow({ where: { id }, include: { lp: true } });
  const slots = async (id: string) => {
    const r = await row(id);
    return {
      user: r.disputeUserStatement,
      userFile: r.disputeUserStatementFile,
      lp: r.disputeLpStatement,
      lpFile: r.disputeLpStatementFile,
    };
  };
  const EMPTY_SLOTS = { user: null, userFile: null, lp: null, lpFile: null };
  const audits = (id: string, action = 'order.disputeRoundClosed') => prisma.adminAudit.findMany({ where: { targetId: id, action } });
  const keys = () => storage.listKeys('');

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

  const settledChain = (state: 'RELEASED' | 'REFUNDED', settledAtIso: string, extra: Record<string, any> = {}) => ({
    status: state,
    settledAt: sec(settledAtIso),
    liabilityEstablished: false,
    slashDeadline: 0n,
    postSettleDeadline: BigInt(sec(settledAtIso) + 3600),
    ...extra,
  });
  const disputedChain = (raisedAtIso: string, deltaSecs = 0) => ({
    status: 'DISPUTED',
    settledAt: 0,
    resolverDeadline: BigInt(sec(raisedAtIso) + deltaSecs + 86400),
  });
  const setChain = (trade: any) => {
    stellar.getTradeStatus.mockResolvedValue(trade);
    stellar.getTradeStatusStrict.mockResolvedValue(trade);
  };

  const send = (kp: Keypair, id: string, note: string, withFile = false) => {
    let r = request(app.getHttpServer()).post(`/orders/${id}/dispute-statement`).set(as(kp)).field('note', note);
    if (withFile) r = r.attach('file', JPG, { filename: 's.jpg', contentType: 'image/jpeg' });
    return r;
  };

  async function uploadEvidence(kp: Keypair, id: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post(`/orders/${id}/dispute-evidence`)
      .set(as(kp))
      .attach('file', JPG, { filename: 'e.jpg', contentType: 'image/jpeg' })
      .expect(200);
    return res.body.evidence_url as string;
  }

  async function resolverRow(id: string) {
    const res = await get(resolverKp, '/admin/orders?limit=200').expect(200);
    return (res.body as any[]).find((o) => o.id === id);
  }

  function injectAtStore(fn: () => Promise<void>) {
    const orig = storage.putObject.bind(storage);
    return jest.spyOn(storage, 'putObject').mockImplementation(async (...args: any[]) => {
      await (orig as any)(...args);
      await fn();
    });
  }

  function failStatementWrites(): { restore: () => void; hits: () => number } {
    let hits = 0;
    const isStatement = (a: any) => !!a?.data && Object.keys(a.data).some((k) => /Statement/.test(k));
    const writes = ['update', 'updateMany', 'updateManyAndReturn'];
    const wrapOrder = (order: any) =>
      new Proxy(order, {
        get(t, k) {
          const v = t[k];
          if (typeof v !== 'function') return v;
          if (writes.includes(String(k))) {
            return (a: any) => {
              if (isStatement(a)) {
                hits += 1;
                throw new Error('db down');
              }
              return v.call(t, a);
            };
          }
          return v.bind(t);
        },
      });
    const origTx = prisma.$transaction.bind(prisma) as any;
    const txSpy = jest.spyOn(prisma, '$transaction').mockImplementation(((fn: any, ...rest: any[]) =>
      typeof fn === 'function'
        ? origTx(
            (tx: any) =>
              fn(
                new Proxy(tx, {
                  get(t, k) {
                    if (k === 'order') return wrapOrder(t.order);
                    const v = t[k];
                    return typeof v === 'function' ? v.bind(t) : v;
                  },
                }),
              ),
            ...rest,
          )
        : origTx(fn, ...rest)) as any);
    const spies: jest.SpyInstance[] = [txSpy];
    for (const name of writes) {
      try {
        const orig = (prisma.order as any)[name].bind(prisma.order);
        spies.push(
          jest.spyOn(prisma.order as any, name).mockImplementation(((a: any) => {
            if (isStatement(a)) {
              hits += 1;
              throw new Error('db down');
            }
            return orig(a);
          }) as any),
        );
      } catch {
        continue;
      }
    }
    return { restore: () => spies.forEach((s) => s.mockRestore()), hits: () => hits };
  }

  async function lateVerdictUntilDispute2(o: any) {
    stellar.getTradeStatus.mockResolvedValue(disputedChain(T2));
    await status.refreshOrderStatus(o.id, await rowWithLp(o.id));
    expect((await row(o.id)).status).toBe('DISPUTED');
  }
  async function lateRoundOneEvents(o: any) {
    expect(await indexer.applyEvent(settledEv(o, 'released', 1, RELEASED_AT))).toBe(1);
    expect(await indexer.applyEvent(disputedEv(o, userKp.publicKey(), 2, T1))).toBe(1);
    stellar.getTradeStatusStrict.mockResolvedValue({ ...disputedChain(T2), liabilityEstablished: false, slashDeadline: 0n, postSettleDeadline: BigInt(sec(RELEASED_AT) + 3600) });
    expect(await indexer.applyEvent(verdictEv(o, true, true, 3, V1))).toBe(1);
  }

  describe.each([['both', true, true], ['provider only', false, true], ['user only', true, false]] as const)(
    'B1 a lost dispute event, %s send',
    (_label, userSends, lpSends) => {
      it('the verdict closes a round that holds only statements, and both sides can send again after a second dispute', async () => {
        const o = await seedOrder();
        stellar.getTradeStatus.mockResolvedValue(disputedChain(T1));
        await status.refreshOrderStatus(o.id, await rowWithLp(o.id));
        expect(await row(o.id)).toMatchObject({ status: 'DISPUTED', onChainDisputedBy: null, disputeBy: null });
        setChain(disputedChain(T1));
        if (userSends) await send(userKp, o.id, 'user statement', true).expect(200);
        if (lpSends) await send(lpKp, o.id, 'provider statement', true).expect(200);
        const saved = await slots(o.id);

        setChain(settledChain('RELEASED', V1));
        expect(await indexer.applyEvent(verdictEv(o, true, false, 1, V1))).toBe(1);
        expect(await slots(o.id)).toEqual(EMPTY_SLOTS);
        const closed = await audits(o.id);
        expect(closed).toHaveLength(1);
        expect(closed[0].before).toMatchObject({
          disputeUserStatement: saved.user,
          disputeUserStatementFile: saved.userFile,
          disputeLpStatement: saved.lp,
          disputeLpStatementFile: saved.lpFile,
        });
        expect(saved.user !== null || saved.lp !== null).toBe(true);

        expect(await indexer.applyEvent(disputedEv(o, userKp.publicKey(), 2, T2))).toBe(1);
        setChain(disputedChain(T2));
        await send(userKp, o.id, 'user round two').expect(200);
        await send(lpKp, o.id, 'provider round two').expect(200);
      });
    },
  );

  describe('B2 the row is behind the chain', () => {
    it('503 with the exact text, empty slot and no file left; after verdict 1 and dispute 2 sending works', async () => {
      const o = await seedOrder();
      expect(await indexer.applyEvent(disputedEv(o, userKp.publicKey(), 1, T1))).toBe(1);
      const later = iso(-10);
      setChain(disputedChain(later));
      const before = await keys();
      const res = await send(lpKp, o.id, 'provider words', true);
      expect(res.status).toBe(503);
      expect(res.body.message).toBe(UNCONFIRMED(o.id));
      expect((await slots(o.id)).lp).toBeNull();
      expect(await keys()).toEqual(before);

      setChain(settledChain('RELEASED', V1));
      expect(await indexer.applyEvent(verdictEv(o, true, false, 2, V1))).toBe(1);
      expect(await indexer.applyEvent(disputedEv(o, userKp.publicKey(), 3, later))).toBe(1);
      setChain(disputedChain(later));
      await send(lpKp, o.id, 'provider words', true).expect(200);
      expect((await slots(o.id)).lp).toBe('provider words');
    });

    it.each([
      [0, 200],
      [5, 200],
      [60, 200],
      [61, 503],
    ])('a chain dispute time %s seconds after the row\u2019s is answered %s', async (delta, code) => {
      const o = await seedDisputed();
      setChain(disputedChain(T1, delta));
      const res = await send(lpKp, o.id, 'provider words');
      expect(res.status).toBe(code);
      expect((await slots(o.id)).lp).toBe(code === 200 ? 'provider words' : null);
      if (code === 503) expect(res.body.message).toBe(UNCONFIRMED(o.id));
    });

    it('a strict read that finds no trade is answered 503 with the exact text, like an unreadable chain', async () => {
      const o = await seedDisputed();
      stellar.getTradeStatus.mockResolvedValue(null);
      stellar.getTradeStatusStrict.mockResolvedValue(null);
      const res = await send(lpKp, o.id, 'provider words');
      expect(res.status).toBe(503);
      expect(res.body.message).toBe(UNCONFIRMED(o.id));
      expect((await slots(o.id)).lp).toBeNull();
    });

    it('a chain answer without its dispute time is refused with 503 and the exact text', async () => {
      const o = await seedDisputed();
      setChain({ status: 'DISPUTED', settledAt: 0 });
      const res = await send(lpKp, o.id, 'provider words');
      expect(res.status).toBe(503);
      expect(res.body.message).toBe(UNCONFIRMED(o.id));
      expect((await slots(o.id)).lp).toBeNull();
    });
  });

  describe('B3 the row moves to another round between the chain read and the write', () => {
    it('with the dispute time set: 409, empty slot, file removed', async () => {
      const o = await seedOrder();
      await indexer.applyEvent(disputedEv(o, userKp.publicKey(), 1, T1));
      setChain(disputedChain(T1));
      const before = await keys();
      const spy = injectAtStore(async () => {
        setChain(settledChain('RELEASED', V1));
        await indexer.applyEvent(verdictEv(o, true, false, 2, V1));
        await indexer.applyEvent(disputedEv(o, userKp.publicKey(), 3, T2));
      });
      let res: any;
      try {
        res = await send(lpKp, o.id, 'provider words', true);
      } finally {
        spy.mockRestore();
      }
      expect(res.status).toBe(409);
      expect(res.body.message).toBe(ANOTHER_ROUND);
      expect(await row(o.id)).toMatchObject({ status: 'DISPUTED' });
      expect((await row(o.id)).disputeAt?.toISOString()).toBe(T2);
      expect(await slots(o.id)).toEqual(EMPTY_SLOTS);
      expect(await keys()).toEqual(before);
    });

    describe('with the dispute time null', () => {
      async function pageFirst() {
        const o = await seedOrder();
        stellar.getTradeStatus.mockResolvedValue({ status: 'DISPUTED', settledAt: 0 });
        stellar.getTradeStatusStrict.mockResolvedValue(disputedChain(T1));
        await status.refreshOrderStatus(o.id, await rowWithLp(o.id));
        expect(await row(o.id)).toMatchObject({ status: 'DISPUTED', disputeAt: null });
        expect(await prisma.notification.count({ where: { orderId: o.id, event: { startsWith: 'DISPUTED:' } } })).toBe(0);
        return o;
      }

      it('409, empty slot, file removed', async () => {
        const o = await pageFirst();
        const before = await keys();
        const spy = injectAtStore(async () => {
          setChain(settledChain('RELEASED', V1));
          await indexer.applyEvent(verdictEv(o, true, false, 1, V1));
          await indexer.applyEvent(disputedEv(o, userKp.publicKey(), 2, T2));
        });
        let res: any;
        try {
          res = await send(lpKp, o.id, 'provider words', true);
        } finally {
          spy.mockRestore();
        }
        expect(res.status).toBe(409);
        expect(res.body.message).toBe(ANOTHER_ROUND);
        expect((await row(o.id)).disputeAt?.toISOString()).toBe(T2);
        expect(await slots(o.id)).toEqual(EMPTY_SLOTS);
        expect(await keys()).toEqual(before);
      });

      it('control: a row with no dispute time is accepted and takes the chain time', async () => {
        const o = await pageFirst();
        await send(lpKp, o.id, 'provider words', true).expect(200);
        expect((await slots(o.id)).lp).toBe('provider words');
        expect((await row(o.id)).disputeAt).toEqual(new Date(T1));
        const saved = await slots(o.id);
        setChain(settledChain('RELEASED', V1));
        expect(await indexer.applyEvent(verdictEv(o, true, false, 1, V1))).toBe(1);
        expect(await slots(o.id)).toEqual(EMPTY_SLOTS);
        const closed = await audits(o.id);
        expect(closed).toHaveLength(1);
        expect(closed[0].before).toMatchObject({ disputeLpStatement: 'provider words', disputeLpStatementFile: saved.lpFile });
      });

      it('both sides sending at the same moment on a row with no dispute time both save', async () => {
        const o = await pageFirst();
        const [u, l] = await Promise.all([send(userKp, o.id, 'user words'), send(lpKp, o.id, 'provider words')]);
        expect([u.status, l.status]).toEqual([200, 200]);
        expect(await slots(o.id)).toMatchObject({ user: 'user words', lp: 'provider words' });
      });

      it('a statement sent after the page read stays when the event of that same dispute arrives', async () => {
        const o = await pageFirst();
        setChain(disputedChain(T1));
        await send(lpKp, o.id, 'provider words').expect(200);
        expect(await indexer.applyEvent(disputedEv(o, userKp.publicKey(), 1, T1))).toBe(1);
        expect((await slots(o.id)).lp).toBe('provider words');
        expect(await audits(o.id)).toHaveLength(0);
      });

      it('the event of the same dispute fills the time in between: the statement is still saved, with its file, because it is the same round', async () => {
        const o = await pageFirst();
        setChain(disputedChain(T1));
        const spy = injectAtStore(async () => {
          await indexer.applyEvent(disputedEv(o, userKp.publicKey(), 1, T1));
        });
        let res: any;
        try {
          res = await send(lpKp, o.id, 'provider words', true);
        } finally {
          spy.mockRestore();
        }
        expect(res.status).toBe(200);
        expect((await row(o.id)).disputeAt?.toISOString()).toBe(T1);
        const saved = await slots(o.id);
        expect(saved.lp).toBe('provider words');
        expect(saved.lpFile).toBeTruthy();
      });
    });

    it('only verdict 1 in between: 409, empty slot, file removed', async () => {
      const o = await seedOrder();
      await indexer.applyEvent(disputedEv(o, userKp.publicKey(), 1, T1));
      setChain(disputedChain(T1));
      const before = await keys();
      const spy = injectAtStore(async () => {
        setChain(settledChain('RELEASED', V1));
        await indexer.applyEvent(verdictEv(o, true, false, 2, V1));
      });
      let res: any;
      try {
        res = await send(lpKp, o.id, 'provider words', true);
      } finally {
        spy.mockRestore();
      }
      expect(res.status).toBe(409);
      expect(res.body.message).toBe(NO_LONGER);
      expect((await row(o.id)).status).toBe('RELEASED');
      expect(await slots(o.id)).toEqual(EMPTY_SLOTS);
      expect(await keys()).toEqual(before);
    });
  });

  it('B4 the write throws: the stored file stays in storage and nothing is saved', async () => {
    const o = await seedDisputed();
    setChain(disputedChain(T1));
    const before = await keys();
    const failing = failStatementWrites();
    let res: any;
    try {
      res = await send(lpKp, o.id, 'provider words', true);
    } finally {
      failing.restore();
    }
    expect(failing.hits()).toBeGreaterThan(0);
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(await slots(o.id)).toEqual(EMPTY_SLOTS);
    const after = await keys();
    expect(after.filter((k) => !before.includes(k))).toHaveLength(1);
  });

  it('B5 a statement saved in round 2 by a page that was first goes to the audit row when the late verdict closes round 1, and a second send works after dispute 2', async () => {
    const o = await seedOrder();
    await lateVerdictUntilDispute2(o);
    setChain(disputedChain(T2));
    await send(userKp, o.id, 'round two early', false).expect(200);
    expect((await slots(o.id)).user).toBe('round two early');

    await lateRoundOneEvents(o);
    expect(await slots(o.id)).toEqual(EMPTY_SLOTS);
    const closed = await audits(o.id);
    expect(closed).toHaveLength(1);
    expect(closed[0].before).toMatchObject({ disputeUserStatement: 'round two early' });

    expect(await indexer.applyEvent(disputedEv(o, lpKp.publicKey(), 4, T2))).toBe(1);
    setChain(disputedChain(T2));
    await send(userKp, o.id, 'round two again').expect(200);
    expect((await slots(o.id)).user).toBe('round two again');
  });

  it('B6 a lost verdict: dispute 2 moves both statements and both files into the audit row and clears all four columns', async () => {
    const o = await seedOrder();
    await request(app.getHttpServer())
      .post(`/orders/${o.id}/dispute`)
      .set(as(userKp))
      .send({ reason: 'OTHER', note: 'round one filing', evidenceUrl: await uploadEvidence(userKp, o.id) })
      .expect(200);
    await indexer.applyEvent(disputedEv(o, userKp.publicKey(), 1, T1));
    setChain(disputedChain(T1));
    await send(userKp, o.id, 'user statement', true).expect(200);
    await send(lpKp, o.id, 'provider statement', true).expect(200);
    const saved = await slots(o.id);
    expect(saved.userFile).not.toBeNull();
    expect(saved.lpFile).not.toBeNull();

    expect(await indexer.applyEvent(disputedEv(o, lpKp.publicKey(), 2, T2))).toBe(1);
    expect(await slots(o.id)).toEqual(EMPTY_SLOTS);
    const closed = await audits(o.id);
    expect(closed).toHaveLength(1);
    expect(closed[0].before).toMatchObject({
      disputeUserStatement: 'user statement',
      disputeUserStatementFile: saved.userFile,
      disputeLpStatement: 'provider statement',
      disputeLpStatementFile: saved.lpFile,
    });
    expect((await row(o.id)).onChainDisputedBy).toBe(lpKp.publicKey());
  });

  describe('B7 verdict 1 delivered again keeps a round 2 statement', () => {
    it('post-settlement arm', async () => {
      const o = await seedOrder();
      await lateVerdictUntilDispute2(o);
      await lateRoundOneEvents(o);
      await indexer.applyEvent(disputedEv(o, lpKp.publicKey(), 4, T2));
      setChain(disputedChain(T2));
      await send(userKp, o.id, 'round two words').expect(200);
      const before = await row(o.id);
      expect(await indexer.applyEvent(verdictEv(o, true, true, 3, V1))).toBe(0);
      const after = await row(o.id);
      expect(after.disputeUserStatement).toBe('round two words');
      expect(after).toMatchObject({ status: before.status, onChainDisputedBy: before.onChainDisputedBy });
      expect(after.eventPos).toBe(before.eventPos);
    });

    it('pre-settlement arm', async () => {
      const o = await seedOrder();
      await indexer.applyEvent(disputedEv(o, userKp.publicKey(), 1, T1));
      setChain(settledChain('RELEASED', V1));
      expect(await indexer.applyEvent(verdictEv(o, true, false, 2, V1))).toBe(1);
      await indexer.applyEvent(disputedEv(o, lpKp.publicKey(), 3, T2));
      setChain(disputedChain(T2));
      await send(userKp, o.id, 'round two words').expect(200);
      expect(await indexer.applyEvent(verdictEv(o, true, false, 2, V1))).toBe(0);
      const after = await row(o.id);
      expect(after.disputeUserStatement).toBe('round two words');
      expect(after.status).toBe('DISPUTED');
    });
  });

  it('B8 both slots filled in round 1 are empty and usable again in round 2', async () => {
    const o = await seedOrder();
    await indexer.applyEvent(disputedEv(o, userKp.publicKey(), 1, T1));
    setChain(disputedChain(T1));
    await send(userKp, o.id, 'user one', true).expect(200);
    await send(lpKp, o.id, 'provider one', true).expect(200);
    const saved = await slots(o.id);
    setChain(settledChain('RELEASED', V1));
    expect(await indexer.applyEvent(verdictEv(o, true, false, 2, V1))).toBe(1);
    expect(await slots(o.id)).toEqual(EMPTY_SLOTS);
    expect((await audits(o.id))[0].before).toMatchObject({
      disputeUserStatement: 'user one',
      disputeUserStatementFile: saved.userFile,
      disputeLpStatement: 'provider one',
      disputeLpStatementFile: saved.lpFile,
    });
    await indexer.applyEvent(disputedEv(o, lpKp.publicKey(), 3, T2));
    setChain(disputedChain(T2));
    await send(userKp, o.id, 'user two', true).expect(200);
    await send(lpKp, o.id, 'provider two', true).expect(200);
    expect(await slots(o.id)).toMatchObject({ user: 'user two', lp: 'provider two' });
  });

  describe('B9 the text', () => {
    it('500 hearts with variation marks are saved', async () => {
      const o = await seedDisputed();
      setChain(disputedChain(T1));
      const hearts = '\u2764\uFE0F'.repeat(500);
      await send(lpKp, o.id, hearts).expect(200);
      expect((await slots(o.id)).lp).toBe(hearts);
    });

    it.each([
      ['501 letters', 'a'.repeat(501), TOO_LONG],
      ['an empty text', '', EMPTY_TEXT],
      ['only spaces', '   ', EMPTY_TEXT],
      ['a control character', 'bad\u0007text', HIDDEN_CHAR],
    ])('%s: 400 with exactly its one sentence, and a file sent with it is not stored', async (_l, text, sentence) => {
      const o = await seedDisputed();
      setChain(disputedChain(T1));
      const before = await keys();
      const res = await send(lpKp, o.id, text, true);
      expect(res.status).toBe(400);
      expect(messagesOf(res.body)).toEqual([sentence]);
      expect(await slots(o.id)).toEqual(EMPTY_SLOTS);
      expect(await keys()).toEqual(before);
    });
  });

  describe('B10 who may send, and who may read', () => {
    it('a stranger gets 403 and nothing is saved', async () => {
      const o = await seedDisputed();
      setChain(disputedChain(T1));
      await send(strangerKp, o.id, 'not mine').expect(403);
      expect(await slots(o.id)).toEqual(EMPTY_SLOTS);
    });

    it.each(['SUSPENDED', 'REVOKED'] as const)('a %s provider can send its side', async (lpStatus) => {
      const who = await makeProvider(lpStatus);
      const o = await seedDisputed({}, who);
      setChain(disputedChain(T1));
      await send(who.kp, o.id, 'from a stood-down provider').expect(200);
      expect((await slots(o.id)).lp).toBe('from a stood-down provider');
    });

    it('a chain that does not say DISPUTED gives 409; an unreadable chain gives 503 with the exact text', async () => {
      const o = await seedDisputed();
      setChain(settledChain('RELEASED', V1));
      const stale = await send(lpKp, o.id, 'late');
      expect(stale.status).toBe(409);
      expect(stale.body.message).toBe(NO_LONGER);
      stellar.getTradeStatusStrict.mockRejectedValue(new Error('rpc down'));
      stellar.getTradeStatus.mockRejectedValue(new Error('rpc down'));
      const res = await send(lpKp, o.id, 'late');
      expect(res.status).toBe(503);
      expect(res.body.message).toBe(UNCONFIRMED(o.id));
      expect(await slots(o.id)).toEqual(EMPTY_SLOTS);
    });

    it('a second send is 409 and stores no file', async () => {
      const o = await seedDisputed();
      setChain(disputedChain(T1));
      await send(lpKp, o.id, 'first', true).expect(200);
      const put = jest.spyOn(storage, 'putObject');
      let res: any;
      try {
        res = await send(lpKp, o.id, 'second', true);
      } finally {
        const calls = put.mock.calls.length;
        put.mockRestore();
        expect(calls).toBe(0);
      }
      expect(res.status).toBe(409);
      expect(res.body.message).toBe(ALREADY_SAVED(o.id));
      expect((await slots(o.id)).lp).toBe('first');
    });

    it('two sends at once save exactly one', async () => {
      const o = await seedDisputed();
      setChain(disputedChain(T1));
      const keysBefore = await keys();
      const orig = storage.putObject.bind(storage);
      let arrived = 0;
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
        setTimeout(resolve, 8000);
      });
      const spy = jest.spyOn(storage, 'putObject').mockImplementation(async (...args: any[]) => {
        arrived += 1;
        if (arrived === 2) release();
        await gate;
        return (orig as any)(...args);
      });
      let results: any[];
      try {
        results = await Promise.all([send(lpKp, o.id, 'first', true), send(lpKp, o.id, 'second', true)]);
      } finally {
        spy.mockRestore();
      }
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const saved = await slots(o.id);
      expect(['first', 'second']).toContain(saved.lp);
      expect(saved.lpFile).not.toBeNull();
      expect(results.find((r) => r.status === 409).body.message).toBe(ALREADY_SAVED(o.id));
      expect((await keys()).filter((k) => !keysBefore.includes(k))).toEqual([saved.lpFile]);
    });

    it('the other party and the resolver read text and file; after the close the file gives 404', async () => {
      const o = await seedDisputed();
      setChain(disputedChain(T1));
      await send(lpKp, o.id, 'provider words', true).expect(200);
      const mine = await slots(o.id);
      const asUser = await get(userKp, `/orders/${o.id}`).expect(200);
      expect(asUser.body.dispute_lp_statement).toBe('provider words');
      expect(asUser.body.dispute_lp_statement_file).toBe(mine.lpFile);
      const asResolver = await resolverRow(o.id);
      expect(asResolver.dispute_lp_statement).toBe('provider words');
      await get(userKp, `/orders/${o.id}/dispute-evidence?statement=lp`).expect(200);
      await get(resolverKp, `/orders/${o.id}/dispute-evidence?statement=lp`).expect(200);

      setChain(settledChain('RELEASED', V1));
      expect(await indexer.applyEvent(verdictEv(o, true, false, 1, V1))).toBe(1);
      await get(userKp, `/orders/${o.id}/dispute-evidence?statement=lp`).expect(404);
      await get(resolverKp, `/orders/${o.id}/dispute-evidence?statement=lp`).expect(404);
    });

    it('the same the other way round: the provider and the resolver read the user\u2019s text and file, a stranger reads neither, and the close ends it', async () => {
      const o = await seedDisputed();
      setChain(disputedChain(T1));
      await send(userKp, o.id, 'user words', true).expect(200);
      const mine = await slots(o.id);
      const asLp = await get(lpKp, `/orders/${o.id}`).expect(200);
      expect(asLp.body.dispute_user_statement).toBe('user words');
      expect(asLp.body.dispute_user_statement_file).toBe(mine.userFile);
      expect((await resolverRow(o.id)).dispute_user_statement).toBe('user words');
      await get(lpKp, `/orders/${o.id}/dispute-evidence?statement=user`).expect(200);
      await get(resolverKp, `/orders/${o.id}/dispute-evidence?statement=user`).expect(200);
      await get(strangerKp, `/orders/${o.id}/dispute-evidence?statement=user`).expect(403);
      await get(strangerKp, `/orders/${o.id}/dispute-evidence?statement=lp`).expect(403);

      setChain(settledChain('RELEASED', V1));
      expect(await indexer.applyEvent(verdictEv(o, true, false, 1, V1))).toBe(1);
      await get(lpKp, `/orders/${o.id}/dispute-evidence?statement=user`).expect(404);
      await get(resolverKp, `/orders/${o.id}/dispute-evidence?statement=user`).expect(404);
    });
  });

  describe('B11 the holder of the USDC cannot open a dispute, on both routes', () => {
    const cases = [
      ['top-up released', 'TOP_UP', 'RELEASED', 'user'],
      ['top-up refunded', 'TOP_UP', 'REFUNDED', 'lp'],
      ['withdrawal released', 'WITHDRAW', 'RELEASED', 'lp'],
      ['withdrawal refunded', 'WITHDRAW', 'REFUNDED', 'user'],
    ] as const;

    it.each(cases)('%s', async (_l, flow, settled, holder) => {
      const holderKp = holder === 'user' ? userKp : lpKp;
      const otherKp = holder === 'user' ? lpKp : userKp;
      const base = { flow, status: settled, settledStatus: settled, settledAt: new Date(iso(5)), resolution: null, postSettleDeadline: BigInt(sec(iso(5)) + 3600) };
      stellar.getTradeStatusStrict.mockResolvedValue({ status: settled, settledAt: 0, postSettleDeadline: BigInt(sec(iso(5)) + 3600) });
      const held = await seedOrder(holder === 'lp' ? { ...base, disputeBy: 'user', disputeReason: 'OTHER', disputeNote: 'user wrote first' } : base);

      const post = await request(app.getHttpServer()).post(`/orders/${held.id}/dispute`).set(as(holderKp)).send({ reason: 'OTHER', note: 'let me in' });
      expect(post.status).toBe(409);
      expect(post.body.message).toBe(HOLDER(held.id));
      expect(post.body.message).not.toMatch(/Open dispute/);
      const tx = await get(holderKp, `/orders/${held.id}/tx/raise-dispute`);
      expect(tx.status).toBe(409);
      expect(tx.body.message).toBe(HOLDER(held.id));

      const open = await seedOrder(base);
      await request(app.getHttpServer()).post(`/orders/${open.id}/dispute`).set(as(otherKp)).send({ reason: 'OTHER', note: 'my dispute' }).expect(200);
      await get(otherKp, `/orders/${open.id}/tx/raise-dispute`).expect(200);
    });
  });

  it('B12 slash_deadline comes from the chain and is null when the chain cannot be read, whatever the column holds', async () => {
    const o = await seedOrder({
      status: 'RELEASED',
      settledStatus: 'RELEASED',
      settledAt: new Date(iso(5)),
      resolution: 'released',
      slashDeadline: 1_000_000n,
    });
    const onChain = sec(iso(-60));
    setChain(settledChain('RELEASED', iso(5), { slashDeadline: BigInt(onChain) }));
    const served = await get(userKp, `/orders/${o.id}`).expect(200);
    expect(served.body.slash_deadline).toBe(onChain);
    stellar.getTradeStatusStrict.mockRejectedValue(new Error('rpc down'));
    stellar.getTradeStatus.mockRejectedValue(new Error('rpc down'));
    const unreadable = await get(userKp, `/orders/${o.id}`).expect(200);
    expect(unreadable.body.slash_deadline).toBeNull();
  });

  describe('B13 GET /lp/assignments lists a disputed order and hides the other side\u2019s draft', () => {
    it.each(['APPROVED', 'SUSPENDED', 'REVOKED'] as const)('%s provider', async (lpStatus) => {
      const who = await makeProvider(lpStatus);
      const theirs = await seedDisputed(
        { onChainDisputedBy: who.kp.publicKey(), disputeBy: 'user', disputeReason: 'OTHER', disputeNote: 'user draft' },
        who,
      );
      const mine = await seedDisputed(
        { onChainDisputedBy: userKp.publicKey(), disputeBy: 'lp', disputeReason: 'OTHER', disputeNote: 'provider draft' },
        who,
      );
      const res = await get(who.kp, '/lp/assignments').expect(200);
      const list = res.body as any[];
      const hidden = list.find((a) => a.order.id === theirs.id);
      const shown = list.find((a) => a.order.id === mine.id);
      expect(hidden).toBeDefined();
      expect(shown).toBeDefined();
      expect(hidden.order.dispute_note).toBeNull();
      expect(shown.order.dispute_note).toBe('provider draft');
    });
  });

  it('B14 a file that cannot be stored gives 503 with its own sentence, saves nothing, and the next send works', async () => {
    const o = await seedDisputed();
    setChain(disputedChain(T1));
    const spy = jest.spyOn(storage, 'putObject').mockRejectedValueOnce(new Error('minio down'));
    let res: any;
    try {
      res = await send(lpKp, o.id, 'provider words', true);
    } finally {
      spy.mockRestore();
    }
    expect(res.status).toBe(503);
    expect(res.body.message).toBe(FILE_NOT_STORED);
    expect(await slots(o.id)).toEqual(EMPTY_SLOTS);
    await send(lpKp, o.id, 'provider words', true).expect(200);
    expect((await slots(o.id)).lp).toBe('provider words');
  });
});
