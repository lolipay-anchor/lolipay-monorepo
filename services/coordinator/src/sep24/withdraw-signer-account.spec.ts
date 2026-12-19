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

function render(flow: 'TOP_UP' | 'WITHDRAW', orderStatus: string | null, stellarAccount: string, refused = false, settledAt: Date | null = null) {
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
    settledAt,
  };
  const row = { id: 'tx-1', orderId: order ? 'order-1' : null, stellarAccount, personId: 'person-1', flow, order, startedAt: new Date('2026-12-01T00:00:00Z') };
  const accepted: any = refused
    ? { customerRef: stellarAccount, personId: 'person-1', status: 'REJECTED', rejectionReason: 'Document unreadable.' }
    : { customerRef: stellarAccount, personId: 'person-1', status: 'ACCEPTED', screenedAt: new Date(), deliveredAt: new Date() };
  const prisma: any = {
    sep24Transaction: { findUnique: async () => row },
    order: { findUnique: async () => order },
    kycVerification: {
      findUnique: async () => accepted,
      findMany: async () => [accepted],
      findFirst: async (a: any) => (a?.where?.status === 'REJECTED' && !refused ? null : accepted),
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
  '<p>You will sign in the Varial browser extension, formerly called Freighter, with the account above. This page signs only with Varial for now, so add that account to Varial in this browser before you continue.</p><p>Your first signature locks your USDC in escrow. Your second signature releases your USDC to the provider and cannot be undone. Give it only after you have seen the rupiah in your own bank account, even if this page says the provider has sent it.</p>';
const OUT = '<div id="out" role="status"><p>Checking for Varial in this browser. The button turns on when it answers.</p></div>';

describe('the withdrawal pages name the one account the wallet must sign with', () => {
  it('shows the lock screen the account in short form and hands the script the plain G account', async () => {
    const html = await render('WITHDRAW', 'MATCHED', M);
    expect(html).toContain(SIGN_LINE);
    expect(html).toContain(`<button id="go" data-account="${G}" disabled>`);
  });

  it('puts the status line directly under the heading and the button before the long explanation on the lock screen', async () => {
    const html = await render('WITHDRAW', 'MATCHED', G);
    const at = (t: string) => html.indexOf(t);
    expect(html).toContain(OUT);
    expect(at('<h1>')).toBeLessThan(at(OUT));
    expect(at(OUT)).toBeLessThan(at('approve moving'));
    expect(at('approve moving')).toBeLessThan(at('Sign before'));
    expect(at('Sign before')).toBeLessThan(at('<button id="go"'));
    expect(at('<button id="go"')).toBeLessThan(at('Rate: 1 USDC'));
    expect(at('<button id="go"')).toBeLessThan(at('can take the USDC back out of the escrow'));
  });

  it('keeps the warning about the rupiah above the button on the release screen', async () => {
    const html = await render('WITHDRAW', 'FIAT_PAID', G);
    expect(html).toContain(OUT);
    expect(html.indexOf('Only press this if that money is actually in that account')).toBeLessThan(html.indexOf('<button id="go"'));
    expect(html).toContain('Pressing it asks for your second signature, which releases your USDC to the provider and cannot be undone.');
  });

  it('shows the release screen the same line', async () => {
    const html = await render('WITHDRAW', 'FIAT_PAID', G);
    expect(html).toContain(SIGN_LINE);
    expect(html).toContain(`data-account="${G}"`);
  });

  it('tells the amount screen what the two signatures do, right after the account paragraph', async () => {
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
    expect(html.indexOf(sentence)).toBeGreaterThan(html.indexOf('Check your own bank account before you press it. It asks for your second signature, which releases your USDC to them.'));
  });

  it('does not promise a way back through app.lolipay.app until that route is proven', async () => {
    const html = await render('WITHDRAW', 'FUNDED', G);
    expect(html).not.toContain('app.lolipay.app');
  });
});

describe.each([['FUNDED', true], ['DISPUTED', true], ['MATCHED', false]] as Array<[string, boolean]>)(
  'a refused identity on a withdrawal at %s',
  (status, shown) => {
    const SENTENCE = 'This refusal did not move the USDC you locked. This page last saw it in escrow, and you can check this withdrawal on its <a href="/sep24/interactive/tx-1/more-info">status page</a>.';
    it(shown ? 'tells the person the lock was not touched and links the status page' : 'says nothing about escrow', async () => {
      const html = await render('WITHDRAW', status, G, true);
      expect(html).toContain('Verification refused');
      expect(html.includes(SENTENCE)).toBe(shown);
    });
  },
);

it('lets a refused person confirm a withdrawal the provider has paid, because the app door has no such check and the provider is already paid', async () => {
  const html = await render('WITHDRAW', 'FIAT_PAID', G, true);
  expect(html).toContain('Confirm your rupiah arrived');
  expect(html).not.toContain('Verification refused');
});

it.each(['RELEASED', 'REFUNDED'])('shows a refused person how a withdrawal ended at %s, the page a verified person sees', async (status) => {
  const refusedHtml = await render('WITHDRAW', status, G, true);
  const verifiedHtml = await render('WITHDRAW', status, G, false);
  expect(refusedHtml).not.toContain('Verification refused');
  expect(refusedHtml).toBe(verifiedHtml);
});

it.each(['EXPIRED', 'CANCELLED'])('tells a refused person at %s what to do if they already signed the lock, as the transaction record does', async (status) => {
  const html = await render('WITHDRAW', status, G, true);
  expect(html).not.toContain('Verification refused');
  expect(html).toContain('If you signed the lock, wait five minutes, then open this withdrawal');
});

it('does not say the USDC is in escrow once the order has settled, even when it is disputed afterwards', async () => {
  const html = await render('WITHDRAW', 'DISPUTED', G, true, new Date('2026-12-01T00:00:00Z'));
  expect(html).toContain('Verification refused');
  expect(html).not.toContain('did not move the USDC you locked');
});

it('does not add the escrow sentence to a refused deposit', async () => {
  const html = await render('TOP_UP', 'FUNDED', G, true);
  expect(html).toContain('Verification refused');
  expect(html).not.toContain('did not move the USDC you locked');
});
