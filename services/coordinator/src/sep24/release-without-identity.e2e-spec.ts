import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Keypair } from '@stellar/stellar-sdk';
import { seedVerifiedProvider } from '../../test/e2e-provider';
import { bootAuthApp, anchorToken } from '../auth/auth-test-helpers';
import { PrismaService } from '../prisma/prisma.service';
import { PRICE_ADAPTER } from '../rate/rate.module';
import { StellarReadService } from '../stellar/stellar-read.service';

describe('a withdrawal the provider has paid can be released by a person with no identity on file', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let saved: string | undefined;
  let lpId: string;
  let lpAddress: string;
  const build = jest.fn(async () => ({ xdr: 'AAAA-release', networkPassphrase: 'Test SDF Network ; September 2015' }));

  beforeAll(async () => {
    saved = process.env.SEP24_WITHDRAW_ENABLED;
    process.env.SEP24_WITHDRAW_ENABLED = 'true';
    app = await bootAuthApp((b) =>
      b
        .overrideProvider(PRICE_ADAPTER)
        .useValue({ name: 'fake', fetchPrices: jest.fn().mockResolvedValue({ IDR: '16000' }) })
        .overrideProvider(StellarReadService)
        .useValue({
          isEligible: jest.fn().mockResolvedValue(true),
          getStakeInfo: jest.fn().mockResolvedValue({ staked: '1000000000000', unbonding: '0', unbond_available_at: 0, min_stake: '1', eligible: true }),
          getTradeStatus: jest.fn().mockResolvedValue(null),
          getTradeStatusStrict: jest.fn().mockResolvedValue(null),
          hasUsdcTrustline: jest.fn().mockResolvedValue(true),
          buildConfirmReleaseTx: build,
        }),
    );
    prisma = app.get(PrismaService);
    lpAddress = Keypair.random().publicKey();
    lpId = (await seedVerifiedProvider(prisma, { stellarAddress: lpAddress, contact: 'lp@release.test' })).id;
  });

  afterAll(async () => {
    if (saved === undefined) delete process.env.SEP24_WITHDRAW_ENABLED;
    else process.env.SEP24_WITHDRAW_ENABLED = saved;
    await app.close();
  });

  const http = () => request(app.getHttpServer());

  async function paidWithdrawal(standing: 'none' | 'refused') {
    const kp = Keypair.random();
    const jwt = await anchorToken(app, kp);
    const link = await prisma.walletLink.findUnique({ where: { stellarAddress: kp.publicKey() } });
    const opened = await http()
      .post('/sep24/transactions/withdraw/interactive')
      .set('Authorization', `Bearer ${jwt}`)
      .send({ asset_code: 'USDC' })
      .expect(200);
    const id = opened.body.id as string;
    const token = new URL(opened.body.url).searchParams.get('token')!;
    if (standing === 'refused') {
      await prisma.kycVerification.create({
        data: { customerRef: kp.publicKey(), personId: link!.personId, status: 'REJECTED', rejectionReason: 'sanctions or watchlist match' },
      });
    }
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 1800);
    const order = await prisma.order.create({
      data: {
        tradeId: `t-${id}`.slice(0, 64),
        userAddress: kp.publicKey(),
        personId: link!.personId,
        flow: 'WITHDRAW',
        rail: 'BANK',
        usdcAmount: 100_0000000n,
        fiatAmount: 16_000_000n,
        rateSnapshot: '16000',
        platformFeeBps: 30,
        lpFeeBps: 120,
        platformWallet: 'GPLATFORM',
        status: 'FIAT_PAID',
        payDeadline: deadline,
        confirmDeadline: deadline,
        disputeDeadline: deadline,
        expiresAt: new Date(Date.now() + 1_800_000),
        userPaymentDetails: 'BNI 111222333',
        lpId,
        lpWallet: lpAddress,
        ref: `LP-REF-${id.slice(0, 8)}`,
      },
    });
    await prisma.sep24Transaction.update({ where: { id }, data: { orderId: order.id } });
    const hop = await http().get(`/sep24/interactive/${id}?token=${token}`).expect(302);
    const cookie = ([] as string[]).concat(hop.headers['set-cookie'] ?? []).map((c) => c.split(';')[0]).join('; ');
    return { id, cookie, address: kp.publicKey() };
  }

  it.each(['none', 'refused'] as const)('shows the release button, serves the script and builds the transaction with %s on file', async (standing) => {
    const { id, cookie, address } = await paidWithdrawal(standing);
    const page = await http().get(`/sep24/interactive/${id}`).set('Cookie', cookie).expect(200);
    expect(page.text).toContain('Confirm your rupiah arrived');
    expect(page.text).toContain(`/sep24/interactive/${id}/release.js`);
    expect(page.text).not.toContain('Verify your identity');
    expect(page.text).not.toContain('Verification refused');
    await http().get(`/sep24/interactive/${id}/release.js`).set('Cookie', cookie).expect(200);
    const built = await http().get(`/sep24/interactive/${id}/release-tx`).set('Cookie', cookie).expect(200);
    expect(built.body.xdr).toBe('AAAA-release');
    expect(build).toHaveBeenLastCalledWith(expect.any(String), address, expect.any(String));

    const reload = await http().get(`/sep24/interactive/${id}`).set('Cookie', cookie).expect(200);
    expect(reload.text).toContain('Confirm your rupiah arrived');
    expect(reload.text).not.toContain('Verification refused');

    await prisma.order.updateMany({ where: { userAddress: address }, data: { status: 'RELEASED', settledStatus: 'RELEASED', settledAt: new Date() } });
    const ended = await http().get(`/sep24/interactive/${id}`).set('Cookie', cookie).expect(200);
    expect(ended.text).not.toContain('Verification refused');
    expect(ended.text).not.toContain('Verify your identity');
    expect(ended.text).not.toContain('Confirm your rupiah arrived');
  });
});
