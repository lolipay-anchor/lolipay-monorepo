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

function build(userClaimedPaidAt: Date | null, payOffset = 1_800) {
  const now = Math.floor(Date.now() / 1000);
  const order = {
    id: 'order-1',
    status: 'FUNDED',
    personId: 'person-1',
    flow: 'TOP_UP',
    usdcAmount: 111700000n,
    fiatAmount: 200000n,
    fiatCurrency: 'IDR',
    platformFeeBps: 30,
    lpFeeBps: 120,
    payDeadline: BigInt(now + payOffset),
    confirmDeadline: BigInt(now + 3_600),
    ref: 'LP-42',
    lpPaymentLabel: 'BCA',
    lpPaymentDetails: '1231231231',
    rail: 'BANK',
    userClaimedPaidAt,
  };
  const row = { id: 'tx-1', startedAt: new Date(), kycVerified: true, orderId: 'order-1', stellarAccount: 'GUSER', personId: 'person-1', flow: 'TOP_UP', order };
  const accepted = { customerRef: 'GUSER', personId: 'person-1', status: 'ACCEPTED', screenedAt: new Date(), deliveredAt: new Date() };
  const prisma: any = {
    sep24Transaction: { findUnique: async () => row },
    order: { findUnique: async () => order },
    kycVerification: {
      findUnique: async () => accepted,
      findMany: async () => [accepted],
      findFirst: async (a: any) => (a?.where?.status === 'REJECTED' ? null : accepted),
    },
  };
  const orderStatusService: any = { refreshOrderStatus: async () => order };
  const people: any = { lookupPerson: async () => ({ id: 'person-1' }) };
  const service = new Sep24Service(prisma, cfg, {} as any, {} as any, {} as any, people, {} as any, orderStatusService, { isConfigured: false } as any);
  return service;
}

function renderDeposit(userClaimedPaidAt: Date | null, payOffset = 1_800) {
  return build(userClaimedPaidAt, payOffset).renderInteractive('tx-1', mintInteractiveToken(cfg, 'tx-1', 'GUSER'));
}

const KEEP_OPEN_BEFORE_DEADLINE =
  '<p>Keep this window open: it updates itself until the deposit completes or closes. If it is closed, your wallet may stop following this deposit. The deposit itself carries on either way.</p>';

const COPY_AND_SIGN_IN =
  '<p>Copy or write down the payment details above before you close this window: you may not be able to open this screen again. If you can sign in with this same wallet at <a href="https://app.lolipay.app" target="_blank" rel="noopener">app.lolipay.app</a>, the account is shown there too while this deposit is waiting for your transfer. Signing in needs a wallet the app can connect to, such as Varial (formerly called Freighter), and a key that can send funds from this account on its own.</p>';

describe('the popup tells the depositor to keep it open, because the reference wallet stops polling once it is closed', () => {
  it('on the claim_received screen, where it replaces the invitation to close it, ends with the sign-in requirement sentence and no longer promises evidence', async () => {
    const html = await renderDeposit(new Date());
    expect(html).toContain('That is recorded on this deposit.');
    expect(html).toContain(
      '<p>Keep this window open: it updates itself until the deposit completes or closes. If it is closed, your wallet may stop following this deposit. That changes nothing about the deposit itself. To check on it later, sign in with this same wallet at <a href="https://app.lolipay.app" target="_blank" rel="noopener">app.lolipay.app</a>: the order appears there. Signing in needs a wallet the app can connect to, such as Varial (formerly called Freighter), and a key that can send funds from this account on its own.</p>',
    );
    expect(html).not.toMatch(/with its evidence/i);
    expect(html).not.toMatch(/you may close it|will show the deposit/i);
  });

  it('in the claim control before the pay deadline, where it replaces the promise that the wallet will show the deposit', async () => {
    const html = await renderDeposit(null);
    expect(html).toContain('<h2>Already sent it?</h2>');
    expect(html).toContain(KEEP_OPEN_BEFORE_DEADLINE);
    expect(html).not.toMatch(/you may close it|will show the deposit/i);
  });
});

describe('the payment-account warning before the pay deadline', () => {
  it('follows the keep-open paragraph with the copy-down sentence, the sign-in clause and the requirement, as one paragraph', async () => {
    const html = await renderDeposit(null);
    expect(html).toContain(KEEP_OPEN_BEFORE_DEADLINE + COPY_AND_SIGN_IN);
  });

  it('is on the screen that shows the account, and not on the deadline-passed, claim_received or more-info screens', async () => {
    const needles = ['Copy or write down', 'If you can sign in with this same wallet at'];
    const before = await renderDeposit(null);
    for (const n of needles) expect(before).toContain(n);

    const passed = await renderDeposit(null, -60);
    expect(passed).toContain('The time to pay has passed');
    expect(passed).toContain('<h2>Did you already send it?</h2>');
    for (const n of needles) expect(passed).not.toContain(n);

    const claimed = await renderDeposit(new Date());
    expect(claimed).toContain('That is recorded on this deposit.');
    for (const n of needles) expect(claimed).not.toContain(n);

    const more = await build(null).moreInfo('tx-1');
    expect(more).toContain('This page shows no payment details');
    for (const n of needles) expect(more).not.toContain(n);
  });
});
