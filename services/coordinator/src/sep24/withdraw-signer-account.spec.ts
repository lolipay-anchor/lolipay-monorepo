import { Keypair, MuxedAccount, Account } from '@stellar/stellar-sdk';
import { Sep24Service } from './sep24.service';
import { mintInteractiveToken } from './interactive-token';

const cfg = {
  anchorBaseUrl: 'https://api.lolipay.app',
  usdcAssetCode: 'USDC',
  usdcAssetIssuer: 'GISSUER',
  networkPassphrase: 'Test SDF Network ; September 2015',
  kycRequireAml: true,
  jwtSecret: ['unit', 'test', 'key', '0123456789'].join('-'),
  jwtIssuer: 'https://lolipay.app',
  jwtAudience: 'lolipay-app',
} as any;

const G = Keypair.random().publicKey();
const M = new MuxedAccount(new Account(G, '0'), '42').accountId();
const SHORT = `${G.slice(0, 5)}…${G.slice(-5)}`;

function render(flow: 'TOP_UP' | 'WITHDRAW', orderStatus: string | null, stellarAccount: string) {
  const order = orderStatus && {
    id: 'order-1',
    status: orderStatus,
    personId: 'person-1',
    flow,
    usdcAmount: 111700000n,
    fiatAmount: 200000n,
    fiatCurrency: 'IDR',
    platformFeeBps: 30,
    lpFeeBps: 120,
    payDeadline: 4_000_000_000n,
    confirmDeadline: 4_000_010_000n,
    ref: 'LP-42',
    userPaymentDetails: 'BCA 1234567890',
    rail: 'BANK',
  };
  const row = { id: 'tx-1', orderId: order ? 'order-1' : null, stellarAccount, personId: 'person-1', flow, order };
  const accepted = { customerRef: stellarAccount, personId: 'person-1', status: 'ACCEPTED', screenedAt: new Date(), deliveredAt: new Date() };
  const prisma: any = {
    sep24Transaction: { findUnique: async () => row },
    order: { findUnique: async () => order },
    kycVerification: {
      findUnique: async () => accepted,
      findFirst: async (a: any) => (a?.where?.status === 'REJECTED' ? null : accepted),
    },
    config: { findUnique: async () => null },
  };
  const orderStatusService: any = { refreshOrderStatus: async () => order };
  const people: any = { lookupPerson: async () => ({ id: 'person-1' }) };
  const rate: any = { indicative: async () => null };
  const service = new Sep24Service(prisma, cfg, rate, {} as any, {} as any, people, {} as any, orderStatusService, { isConfigured: false } as any);
  return service.renderInteractive('tx-1', mintInteractiveToken(cfg, 'tx-1', stellarAccount));
}

const SIGN_LINE = `<p>Sign with the Varial browser extension, formerly called Freighter, using the account <code>${SHORT}</code>.</p>`;
const AMOUNT_NOTICE =
  '<p>You will sign this withdrawal twice in the Varial browser extension, formerly called Freighter, with the account above. This page signs only with Varial for now, so add that account to Varial in this browser before you continue.</p>';

describe('the withdrawal pages name the one account the wallet must sign with', () => {
  it('shows the lock screen the account in short form and hands the script the plain G account', async () => {
    const html = await render('WITHDRAW', 'MATCHED', M);
    expect(html).toContain(SIGN_LINE);
    expect(html).toContain(`<button id="go" data-account="${G}">`);
  });

  it('shows the release screen the same line', async () => {
    const html = await render('WITHDRAW', 'FIAT_PAID', G);
    expect(html).toContain(SIGN_LINE);
    expect(html).toContain(`data-account="${G}"`);
  });

  it('tells the amount screen the user will sign twice, right after the account paragraph', async () => {
    const html = await render('WITHDRAW', null, G);
    expect(html).toContain('How much would you like to withdraw?');
    expect(html).toContain(AMOUNT_NOTICE);
    expect(html.indexOf(AMOUNT_NOTICE)).toBeGreaterThan(html.indexOf('This withdrawal spends USDC from'));
  });

  it('says nothing about signing on a deposit amount screen', async () => {
    const html = await render('TOP_UP', null, G);
    expect(html).not.toContain('Varial');
  });
});

describe('the screen that waits for the provider tells the user to keep it open', () => {
  it('says so once, after the warning that the provider claim is not proof', async () => {
    const html = await render('WITHDRAW', 'FUNDED', G);
    const sentence = '<p>Keep this window open and your device awake. If it closes, the order carries on without it.</p>';
    expect(html.split(sentence)).toHaveLength(2);
    expect(html.indexOf(sentence)).toBeGreaterThan(html.indexOf('releases your USDC to them.'));
  });

  it('does not promise a way back through app.lolipay.app until that route is proven', async () => {
    const html = await render('WITHDRAW', 'FUNDED', G);
    expect(html).not.toContain('app.lolipay.app');
  });
});
