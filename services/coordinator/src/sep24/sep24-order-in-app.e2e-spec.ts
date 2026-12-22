import { unfundedSignerRead } from '../sep10/horizon.fake';
import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Account, Keypair, MuxedAccount, Networks, Transaction } from '@stellar/stellar-sdk';
import { seedVerifiedProvider } from '../../test/e2e-provider';
import { AppModule } from '../app.module';
import { AccountSignersService } from '../sep10/account-signers.service';
import { PrismaService } from '../prisma/prisma.service';
import { StellarReadService } from '../stellar/stellar-read.service';
import { PRICE_ADAPTER } from '../rate/rate.module';
import { ThrottlerStorage } from '@nestjs/throttler';
import { configureHttp } from '../http-setup';
import { anchorToken, sessionToken } from '../auth/auth-test-helpers';
import { KYC_PROVIDER } from '../kyc/kyc-provider';
import { StubKycProvider } from '../kyc/stub-kyc-provider';
import { invalidateAllConfigCaches } from '../config/config-cache';
import { onChainTradeFor } from '../order/test-helpers';

const noopStorage = {
  increment: async () => ({ totalHits: 0, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 }),
};

const PROVIDER_DETAILS = 'BCA 7770001 a/n Seam Provider';
const PROVIDER_LABEL = 'BCA-SEAM-LABEL';
const AMOUNT_OK = 302;

describe('a deposit opened through SEP-24 is readable in the app by the base account behind the subject that opened it', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let stellar: any;
  const lpKp = Keypair.random();

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AccountSignersService)
      .useValue(unfundedSignerRead())
      .overrideProvider(PRICE_ADAPTER)
      .useValue({ name: 'fake', fetchPrices: jest.fn().mockResolvedValue({ IDR: '16000' }) })
      .overrideProvider(StellarReadService)
      .useValue({
        isEligible: jest.fn().mockResolvedValue(true),
        getStakeInfo: jest.fn().mockResolvedValue({
          staked: '1000000000000', unbonding: '0', unbond_available_at: 0, min_stake: '1', eligible: true,
        }),
        getTradeStatus: jest.fn().mockResolvedValue(null),
        getTradeStatusStrict: jest.fn().mockResolvedValue(null),
        hasUsdcTrustline: jest.fn().mockResolvedValue(true),
      })
      .overrideProvider(ThrottlerStorage)
      .useValue(noopStorage)
      .overrideProvider(KYC_PROVIDER)
      .useValue(new StubKycProvider())
      .compile();

    app = mod.createNestApplication();
    configureHttp(app);
    await app.init();
    prisma = mod.get(PrismaService);
    stellar = mod.get(StellarReadService);

    const settings = {
      spreadBps: 150, platformFeeBps: 30, lpFeeBps: 120,
      minOrder: 50_000_000n, maxOrder: 10_000_000_000n, paused: false,
      dailyLimitByTier: { BRONZE: 1000000, SILVER: 1000000, TRUSTED: 1000000, GOLD: 1000000 },
      payWindowSecs: 1800, confirmWindowSecs: 1800, disputeWindowSecs: 7200,
      platformWallet: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
    };
    await prisma.config.upsert({ where: { id: 1 }, update: settings, create: { id: 1, ...settings } });
    invalidateAllConfigCaches();

    await prisma.order.deleteMany({});
    await prisma.paymentMethod.deleteMany({});
    await prisma.lp.deleteMany({});
    const lp = await seedVerifiedProvider(prisma, {
      stellarAddress: lpKp.publicKey(),
      contact: 'lp@seam.test',
    });
    await prisma.paymentMethod.create({
      data: { lpId: lp.id, rail: 'BANK', label: PROVIDER_LABEL, details: PROVIDER_DETAILS, active: true },
    });
  });

  afterAll(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());

  async function anchorTokenFor(kp: Keypair, account: string): Promise<string> {
    const ch = await http().get(`/auth?account=${account}`).expect(200);
    const tx = new Transaction(ch.body.transaction, Networks.TESTNET);
    tx.sign(kp);
    const res = await http().post('/auth').send({ transaction: tx.toXdr() }).expect(200);
    return res.body.token as string;
  }

  async function openedDepositFor(kp: Keypair, subjectToken: string) {
    const opened = await http()
      .post('/sep24/transactions/deposit/interactive')
      .set('Authorization', `Bearer ${subjectToken}`)
      .send({ asset_code: 'USDC' })
      .expect(200);
    const url = new URL(opened.body.url as string);
    const id = url.pathname.split('/').pop() as string;
    const token = url.searchParams.get('token') as string;

    const link = await prisma.walletLink.findUniqueOrThrow({ where: { stellarAddress: kp.publicKey() } });
    const opening = await prisma.sep24Transaction.findUniqueOrThrow({ where: { id } });
    await prisma.kycVerification.create({
      data: {
        customerRef: opening.stellarAccount,
        personId: link.personId,
        status: 'ACCEPTED',
        screenedAt: new Date(),
        verifiedAt: new Date(),
      },
    });

    const first = await http().get(`/sep24/interactive/${id}?token=${token}`);
    const cookie = (first.headers['set-cookie'] as unknown as string[]) ?? [];
    const amount = await http()
      .post(`/sep24/interactive/${id}/amount`)
      .set('Cookie', cookie)
      .set('Origin', 'https://api.lolipay.app')
      .send('fiat_amount=1600000');
    expect(amount.status).toBe(AMOUNT_OK);

    const row = await prisma.sep24Transaction.findUniqueOrThrow({ where: { id } });
    expect(row.orderId).not.toBeNull();
    const order = await prisma.order.findUniqueOrThrow({ where: { id: row.orderId as string } });
    stellar.getTradeStatus = jest.fn(async () => null);
    const fund = () => {
      stellar.getTradeStatus = jest.fn(async () => onChainTradeFor(order, 'FUNDED'));
    };
    return { subject: row.stellarAccount, order, fund, id, cookie };
  }

  async function fundedDepositFor(kp: Keypair, subjectToken: string) {
    const opened = await openedDepositFor(kp, subjectToken);
    opened.fund();
    return opened;
  }

  const read = (orderId: string, jwt: string) =>
    http().get(`/orders/${orderId}`).set('Authorization', `Bearer ${jwt}`);

  it('shows the provider details to the plain account whose SEP-24 deposit it is, once the order is funded', async () => {
    const kp = Keypair.random();
    const { subject, order, fund } = await openedDepositFor(kp, await anchorToken(app, kp));
    expect(subject).toBe(kp.publicKey());
    expect(order.flow).toBe('TOP_UP');
    expect(order.userAddress).toBe(kp.publicKey());
    const session = await sessionToken(app, kp);

    const before = await read(order.id, session).expect(200);
    expect(before.body.status).toBe('MATCHED');
    expect(before.body.payment_instructions).toBeUndefined();
    expect(before.body.payment_instructions_withheld).toBeUndefined();
    expect(before.body.payment_institution).toBeUndefined();
    expect(JSON.stringify(before.body)).not.toContain(PROVIDER_DETAILS);
    expect(JSON.stringify(before.body)).not.toContain(PROVIDER_LABEL);

    fund();
    const res = await read(order.id, session).expect(200);
    expect(res.body.status).toBe('FUNDED');
    expect(res.body.payment_instructions).toBe(PROVIDER_DETAILS);
    expect(res.body.payment_institution).toBe(PROVIDER_LABEL);
  }, 30_000);

  it('withholds the account and the label from the depositor once they press the popup claim, and says they claimed', async () => {
    const kp = Keypair.random();
    const { order, id, cookie } = await fundedDepositFor(kp, await anchorToken(app, kp));
    const session = await sessionToken(app, kp);

    const unclaimed = await read(order.id, session).expect(200);
    expect(unclaimed.body.status).toBe('FUNDED');
    expect(unclaimed.body.payment_instructions).toBe(PROVIDER_DETAILS);
    expect(unclaimed.body.user_claimed_paid_at).toBeNull();
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('FUNDED');

    await http()
      .post(`/sep24/interactive/${id}/paid`)
      .set('Cookie', cookie)
      .set('Origin', 'https://api.lolipay.app')
      .expect(302);
    const stored = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(stored.userClaimedPaidAt).not.toBeNull();

    const claimedRead = await read(order.id, session).expect(200);
    expect(claimedRead.body.status).toBe('FUNDED');
    expect(claimedRead.body.payment_instructions).toBeUndefined();
    expect(claimedRead.body.payment_institution).toBeUndefined();
    expect(claimedRead.body.payment_instructions_withheld).toBeUndefined();
    expect(JSON.stringify(claimedRead.body)).not.toContain(PROVIDER_DETAILS);
    expect(JSON.stringify(claimedRead.body)).not.toContain(PROVIDER_LABEL);
    expect(claimedRead.body.user_claimed_paid_at).toBe((stored.userClaimedPaidAt as Date).toISOString());

    const providerRead = await read(order.id, await sessionToken(app, lpKp)).expect(200);
    expect(providerRead.body).not.toHaveProperty('user_claimed_paid_at');
    expect(JSON.stringify(providerRead.body)).not.toContain(PROVIDER_LABEL);
  }, 30_000);

  it('refuses an account that is neither the depositor nor the provider with 403, naming no details', async () => {
    const kp = Keypair.random();
    const { order } = await fundedDepositFor(kp, await anchorToken(app, kp));

    const stranger = Keypair.random();
    const res = await read(order.id, await sessionToken(app, stranger));
    expect(res.status).toBe(403);
    expect(res.body.message).toBe('not your order');
    expect(JSON.stringify(res.body)).not.toContain(PROVIDER_DETAILS);
    expect(JSON.stringify(res.body)).not.toContain(PROVIDER_LABEL);
  }, 30_000);

  it('lets the provider read the funded order, and gives the provider no payment details, because it is the one being paid', async () => {
    const kp = Keypair.random();
    const { order } = await fundedDepositFor(kp, await anchorToken(app, kp));

    const res = await read(order.id, await sessionToken(app, lpKp)).expect(200);
    expect(res.body.status).toBe('FUNDED');
    expect(res.body.payment_instructions).toBeUndefined();
    expect(res.body.payment_instructions_withheld).toBeUndefined();
    expect(res.body.payment_institution).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain(PROVIDER_DETAILS);
    expect(JSON.stringify(res.body)).not.toContain(PROVIDER_LABEL);
  }, 30_000);

  it('withholds the details from the depositor once their verification is gone, rather than revealing them', async () => {
    const kp = Keypair.random();
    const { order, subject } = await fundedDepositFor(kp, await anchorToken(app, kp));
    await prisma.kycVerification.deleteMany({ where: { customerRef: subject } });

    const res = await read(order.id, await sessionToken(app, kp)).expect(200);
    expect(res.body.payment_instructions).toBeUndefined();
    expect(res.body.payment_instructions_withheld).toBe('kyc_required');
    expect(res.body.payment_institution).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain(PROVIDER_DETAILS);
    expect(JSON.stringify(res.body)).not.toContain(PROVIDER_LABEL);
  }, 30_000);

  it('withholds the details from the depositor once a verification is rejected after funding', async () => {
    const kp = Keypair.random();
    const { order } = await fundedDepositFor(kp, await anchorToken(app, kp));
    const link = await prisma.walletLink.findUniqueOrThrow({ where: { stellarAddress: kp.publicKey() } });
    await prisma.kycVerification.create({
      data: { customerRef: `${kp.publicKey()}-rejected`, personId: link.personId, status: 'REJECTED' },
    });

    const res = await read(order.id, await sessionToken(app, kp)).expect(200);
    expect(res.body.payment_instructions).toBeUndefined();
    expect(res.body.payment_instructions_withheld).toBe('kyc_required');
    expect(res.body.payment_institution).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain(PROVIDER_DETAILS);
    expect(JSON.stringify(res.body)).not.toContain(PROVIDER_LABEL);
  }, 30_000);

  it('keeps a muxed subject on the SEP-24 row, opens the order against its base account, and the base account reads it with its own session', async () => {
    const kp = Keypair.random();
    const muxed = new MuxedAccount(new Account(kp.publicKey(), '0'), '9').accountId();
    const { subject, order } = await fundedDepositFor(kp, await anchorTokenFor(kp, muxed));
    expect(subject).toBe(muxed);
    expect(order.userAddress).toBe(kp.publicKey());

    const res = await read(order.id, await sessionToken(app, kp)).expect(200);
    expect(res.body.payment_instructions).toBe(PROVIDER_DETAILS);
    expect(res.body.payment_institution).toBe(PROVIDER_LABEL);
  }, 30_000);

  it('keeps a G:memo subject on the SEP-24 row, opens the order against base G, and base G reads it', async () => {
    const kp = Keypair.random();
    const { subject, order } = await fundedDepositFor(kp, await anchorToken(app, kp, '42'));
    expect(subject).toBe(`${kp.publicKey()}:42`);
    expect(order.userAddress).toBe(kp.publicKey());

    const res = await read(order.id, await sessionToken(app, kp)).expect(200);
    expect(res.body.payment_instructions).toBe(PROVIDER_DETAILS);
    expect(res.body.payment_institution).toBe(PROVIDER_LABEL);
  }, 30_000);
});
