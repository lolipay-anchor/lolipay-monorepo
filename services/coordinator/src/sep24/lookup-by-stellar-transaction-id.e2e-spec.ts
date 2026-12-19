import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Keypair } from '@stellar/stellar-sdk';
import { randomBytes } from 'node:crypto';
import { bootAuthApp, anchorToken } from '../auth/auth-test-helpers';
import { PrismaService } from '../prisma/prisma.service';

describe('finding a SEP-24 transaction by stellar_transaction_id, against the real database', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let saved: string | undefined;

  beforeAll(async () => {
    saved = process.env.SEP24_WITHDRAW_ENABLED;
    process.env.SEP24_WITHDRAW_ENABLED = 'true';
    app = await bootAuthApp();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    if (saved === undefined) delete process.env.SEP24_WITHDRAW_ENABLED;
    else process.env.SEP24_WITHDRAW_ENABLED = saved;
    await app.close();
  });

  const http = () => request(app.getHttpServer());
  const hash = () => randomBytes(32).toString('hex');

  async function transaction(flow: 'TOP_UP' | 'WITHDRAW', withOrder: boolean, recordedBeforeLockHash = false, over: { status: any; settledStatus: any } = { status: 'RELEASED', settledStatus: 'RELEASED' }) {
    const kp = Keypair.random();
    const jwt = await anchorToken(app, kp);
    const path = flow === 'WITHDRAW' ? 'withdraw' : 'deposit';
    const opened = await http()
      .post(`/sep24/transactions/${path}/interactive`)
      .set('Authorization', `Bearer ${jwt}`)
      .send({ asset_code: 'USDC' })
      .expect(200);
    const id = new URL(opened.body.url as string).pathname.split('/').pop() as string;
    const lock = hash();
    const settlement = hash();
    if (withOrder) {
      const link = await prisma.walletLink.findUnique({ where: { stellarAddress: kp.publicKey() } });
      const order = await prisma.order.create({
        data: {
          tradeId: randomBytes(32).toString('hex'),
          userAddress: kp.publicKey(),
          personId: link!.personId,
          flow,
          rail: 'BANK',
          usdcAmount: 1_000_0000000n,
          fiatAmount: 16_000_000n,
          rateSnapshot: '16000',
          platformFeeBps: 30,
          lpFeeBps: 0,
          platformWallet: 'GPLATFORM',
          lpPaymentDetails: 'BCA 999888777 THE PROVIDER',
          userPaymentDetails: 'BNI 111222333 THE USER',
          status: over.status,
          settledStatus: over.settledStatus,
          settledAt: new Date(),
          lockTxHash: recordedBeforeLockHash ? null : lock,
          settlementTxHash: settlement,
          payDeadline: 9_999_999_999n,
          confirmDeadline: 9_999_999_999n,
          disputeDeadline: 9_999_999_999n,
          expiresAt: new Date(Date.now() + 86_400_000),
        },
      });
      await prisma.sep24Transaction.update({ where: { id }, data: { orderId: order.id } });
    }
    const get = (query: string, token = jwt) => http().get(`/sep24/transaction?${query}`).set('Authorization', `Bearer ${token}`);
    return { id, jwt, lock, settlement, get };
  }

  it('finds a withdrawal by its lock hash and serves that hash as its id', async () => {
    const t = await transaction('WITHDRAW', true);
    const res = await t.get(`stellar_transaction_id=${t.lock}`).expect(200);
    expect(res.body.transaction.id).toBe(t.id);
    expect(res.body.transaction.stellar_transaction_id).toBe(t.lock);
  });

  it('does not find that withdrawal by its settlement hash', async () => {
    const t = await transaction('WITHDRAW', true);
    await t.get(`stellar_transaction_id=${t.settlement}`).expect(404);
  });

  it('finds a deposit by its settlement hash and not by its lock hash', async () => {
    const t = await transaction('TOP_UP', true);
    const res = await t.get(`stellar_transaction_id=${t.settlement}`).expect(200);
    expect(res.body.transaction.id).toBe(t.id);
    expect(res.body.transaction.stellar_transaction_id).toBe(t.settlement);
    await t.get(`stellar_transaction_id=${t.lock}`).expect(404);
  });

  it('does not find a refunded deposit by the hash that returned its escrow, and serves null for it by id', async () => {
    const t = await transaction('TOP_UP', true, false, { status: 'REFUNDED', settledStatus: 'REFUNDED' });
    await t.get(`stellar_transaction_id=${t.settlement}`).expect(404);
    const res = await t.get(`id=${t.id}`).expect(200);
    expect(res.body.transaction).toHaveProperty('stellar_transaction_id', null);
  });

  it('finds a refunded withdrawal by its lock hash, serves the return in refunds, and does not find it by the return hash', async () => {
    const t = await transaction('WITHDRAW', true, false, { status: 'REFUNDED', settledStatus: 'REFUNDED' });
    const res = await t.get(`stellar_transaction_id=${t.lock}`).expect(200);
    expect(res.body.transaction.id).toBe(t.id);
    expect(res.body.transaction.refunds.payments[0].id).toBe(t.settlement);
    await t.get(`stellar_transaction_id=${t.settlement}`).expect(404);
  });

  it.each([
    ['RELEASED', null],
    ['DISPUTED', 'RELEASED'],
  ])('still finds a deposit at %s settled as %s by its settlement hash', async (status, settledStatus) => {
    const t = await transaction('TOP_UP', true, false, { status, settledStatus });
    const res = await t.get(`stellar_transaction_id=${t.settlement}`).expect(200);
    expect(res.body.transaction.id).toBe(t.id);
  });

  it.each([
    ['DISPUTED', 'REFUNDED'],
    ['EXPIRED', null],
    ['CANCELLED', null],
  ])('does not find a deposit at %s settled as %s by a hash it does not serve', async (status, settledStatus) => {
    const t = await transaction('TOP_UP', true, false, { status, settledStatus });
    await t.get(`stellar_transaction_id=${t.settlement}`).expect(404);
  });

  it('answers 404 for any hash on a transaction that has no order yet, and still finds it by id', async () => {
    const t = await transaction('WITHDRAW', false);
    await t.get(`stellar_transaction_id=${hash()}`).expect(404);
    await t.get(`id=${t.id}`).expect(200);
  });

  it('does not find a withdrawal recorded before the lock hash was kept by its settlement hash, and serves null for it by id', async () => {
    const t = await transaction('WITHDRAW', true, true);
    await t.get(`stellar_transaction_id=${t.settlement}`).expect(404);
    const res = await t.get(`id=${t.id}`).expect(200);
    expect(res.body.transaction).toHaveProperty('stellar_transaction_id', null);
  });

  it('shows a stranger nothing when they name the transaction id together with a hash of their own', async () => {
    const owner = await transaction('WITHDRAW', true);
    const stranger = await transaction('WITHDRAW', true);
    const own = await owner.get(`id=${owner.id}&stellar_transaction_id=${stranger.lock}`).expect(200);
    expect(own.body.transaction.id).toBe(owner.id);
    await stranger.get(`id=${owner.id}&stellar_transaction_id=${stranger.lock}`).expect(404);
  });

  it.each(['WITHDRAW', 'TOP_UP'] as const)('shows another account nothing, whichever hash it names, on a %s', async (flow) => {
    const t = await transaction(flow, true);
    const stranger = await anchorToken(app, Keypair.random());
    await t.get(`stellar_transaction_id=${t.lock}`, stranger).expect(404);
    await t.get(`stellar_transaction_id=${t.settlement}`, stranger).expect(404);
  });
});
