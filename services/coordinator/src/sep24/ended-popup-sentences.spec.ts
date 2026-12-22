import 'reflect-metadata';
import { Sep24Service } from './sep24.service';
import { mintInteractiveToken } from './interactive-token';
import { serializeSep24 } from './sep24-transaction';

type Who = 'plain' | 'screened' | 'refused';

function build(opts: { who: Who; order: any; flow?: 'TOP_UP' | 'WITHDRAW'; rowPerson?: string }) {
  const flow = opts.flow ?? 'TOP_UP';
  const rowPerson = opts.rowPerson ?? 'person-1';
  const row = {
    id: 'tx-1',
    stellarAccount: 'GABC',
    personId: rowPerson,
    orderId: opts.order ? 'order-1' : null,
    startedAt: new Date('2026-09-05T17:00:00.000Z'),
    flow,
    order: opts.order,
  };
  const kyc = opts.who === 'refused'
    ? { status: 'REJECTED', providerRef: null, updatedAt: new Date(), screenedAt: null, deliveredAt: new Date(), verifiedAt: null, rejectionReason: null }
    : opts.who === 'screened'
      ? { status: 'ACCEPTED', providerRef: 'r', updatedAt: new Date(), screenedAt: new Date(), deliveredAt: new Date(), verifiedAt: new Date(), rejectionReason: null }
      : null;
  const prisma = {
    sep24Transaction: { findUnique: jest.fn(async () => row) },
    order: { findUnique: jest.fn(async () => opts.order) },
    kycVerification: {
      findUnique: jest.fn(async () => kyc),
      findFirst: jest.fn(async (args: any) =>
        args?.where?.status === 'REJECTED' ? (opts.who === 'refused' ? { customerRef: 'x' } : null) : opts.who === 'screened' ? { customerRef: 'x' } : null,
      ),
      findMany: jest.fn(async () =>
        opts.who === 'refused' ? [{ personId: rowPerson, status: 'REJECTED' }] : opts.who === 'screened' ? [{ personId: rowPerson, status: 'ACCEPTED' }] : [],
      ),
    },
  } as any;
  const cfg = {
    anchorBaseUrl: 'https://api.lolipay.app',
    usdcAssetCode: 'USDC',
    usdcAssetIssuer: 'GISSUER',
    networkPassphrase: 'Test SDF Network ; September 2015',
    jwtSecret: ['unit', 'test', 'key', '0123456789'].join('-'),
    jwtIssuer: 'https://lolipay.app',
    jwtAudience: 'lolipay-app',
    kycRequireAml: true,
  } as any;
  const people = { lookupPerson: jest.fn(async () => ({ id: rowPerson })) } as any;
  const orderStatus = { refreshOrderStatus: jest.fn(async (_i: string, o: any) => o) } as any;
  const svc = new Sep24Service(prisma, cfg, { put: jest.fn() } as any, {} as any, {} as any, people, {} as any, orderStatus, { isConfigured: false } as any);
  const token = mintInteractiveToken(cfg, 'tx-1', 'GABC');
  return { svc, token, row };
}

const order = (status: string, over: Record<string, unknown> = {}) => ({
  id: 'order-1',
  status,
  personId: 'person-1',
  settledAt: new Date('2026-09-05T17:30:00.000Z'),
  expiresAt: new Date(Date.now() + 3600_000),
  userClaimedPaidAt: null,
  usdcAmount: 25_0000000n,
  fiatAmount: 4_000_000n,
  fiatCurrency: 'IDR',
  platformFeeBps: 50,
  lpFeeBps: 100,
  spreadBps: 0,
  lockTxHash: null,
  settlementTxHash: null,
  ref: 'REF77',
  payDeadline: 4_000_000_000n,
  confirmDeadline: 4_000_003_600n,
  flow: 'TOP_UP',
  ...over,
});

const render = (who: Who, o: any, flow: 'TOP_UP' | 'WITHDRAW' = 'TOP_UP') => {
  const { svc, token } = build({ who, order: o, flow });
  return svc.renderInteractive('tx-1', token);
};

const CLOSE = '<p>You may close this window.</p>';
const DISPUTE_OPEN = '<p>A dispute is open on this deposit. It is reviewed and then decided, and we cannot tell you how long that takes.</p>';
const ESCROW_STAYS = '<p>The USDC stays in escrow until the dispute is decided.</p>';
const DISPUTE_KEEP = '<p>Do not send rupiah for this deposit. If you already sent some, keep your transfer receipt, the reference <strong>REF77</strong> and this transaction id: <strong>tx-1</strong>.</p>';
const DISPUTE_WHERE = '<p>To see where the dispute stands, sign in with this same wallet at <a href="https://app.lolipay.app" target="_blank" rel="noopener">app.lolipay.app</a>: the order appears there with its evidence.</p>';
const REFUSED_RELEASED = '<p>This deposit completed: the escrow released the USDC to this wallet. This refusal did not move it.</p>';
const REFUSED_DISPUTED = '<p>Separately from your identity, this deposit is in a dispute. Do not send rupiah for it. If you already sent some, keep your receipt, the reference <strong>REF77</strong> and this transaction id: <strong>tx-1</strong>, and write to support@lolipay.app.</p>';
const REFUSED_REFUNDED = '<p>This deposit closed without completing, so the escrow returned the USDC to the provider. Do not send rupiah for it. If you already sent some, do not send it again, keep your receipt and write to support@lolipay.app.</p>';
const REFUSED_RECEIPT = '<p>You already have an order for this deposit. Do not send rupiah for it now. If you already sent it, do not send it again, keep your receipt and write to support@lolipay.app.</p>';
const OLD_RECEIPT_TAIL = 'sign in with this same wallet at <a href="https://app.lolipay.app" target="_blank" rel="noopener">app.lolipay.app</a> to see the order.';

describe('an ended deposit page renders only the order that belongs to the token holder', () => {
  it.each(['RELEASED', 'REFUNDED'])('shows nothing of a %s order that belongs to another person', async (status) => {
    for (const who of ['plain', 'screened', 'refused'] as Who[]) {
      const html = await render(who, order(status, { personId: 'person-OTHER', settlementTxHash: 'ab'.repeat(32) }));
      expect(html).not.toContain('REF77');
      expect(html).not.toContain('4.000.000');
      expect(html).not.toContain('abab');
      expect(html).not.toContain('closed without completing');
      expect(html).not.toContain('Status: <strong>completed');
      expect(html).not.toContain('This deposit completed');
    }
  });

  it('keeps showing an own RELEASED and an own REFUNDED order', async () => {
    expect(await render('plain', order('RELEASED'))).toContain('Status: <strong>completed</strong>');
    expect(await render('plain', order('REFUNDED'))).toContain('REF77');
  });
});

describe('the status the popup shows is the status the wire shows', () => {
  it.each(['RELEASED', 'EXPIRED', 'CANCELLED', 'DISPUTED'])('agrees at %s', async (status) => {
    const o = order(status);
    const wire = serializeSep24({ id: 'tx-1', stellarAccount: 'GABC', startedAt: new Date(), kycVerified: false, flow: 'TOP_UP', order: o as any }, { baseUrl: 'https://api.lolipay.app', usdcIssuer: 'GISSUER' });
    const html = await render('plain', o);
    expect(html).toContain(`Status: <strong>${wire.status}</strong>`);
  });
});

describe('a disputed deposit page, for a person who is not refused', () => {
  it('says a dispute is open, keeps the receipt facts and names the app, with the escrow line only while unsettled', async () => {
    const html = await render('plain', order('DISPUTED', { settledAt: null }));
    expect(html).toContain('Status: <strong>pending_anchor</strong>');
    expect(html).toContain(DISPUTE_OPEN);
    expect(html).toContain(ESCROW_STAYS);
    expect(html).toContain(DISPUTE_KEEP);
    expect(html).toContain(DISPUTE_WHERE);
    expect(html).not.toContain('Settled on Stellar');
    expect(html).not.toContain(CLOSE);
    expect(html).toContain('http-equiv="refresh"');
  });

  it('leaves the escrow line out once the order has settled, and never prints a settlement label', async () => {
    const html = await render('plain', order('DISPUTED', { settlementTxHash: 'cd'.repeat(32) }));
    expect(html).toContain(DISPUTE_OPEN);
    expect(html).not.toContain(ESCROW_STAYS);
    expect(html).not.toContain('Settled on Stellar');
    expect(html).not.toContain('Refunded on Stellar');
  });

  it('writes the receipt sentence without a reference when the order has none', async () => {
    const html = await render('plain', order('DISPUTED', { ref: null }));
    expect(html).toContain('keep your transfer receipt and this transaction id: <strong>tx-1</strong>.');
  });

  it('leaves a disputed withdrawal page as it was', async () => {
    const html = await render('plain', order('DISPUTED', { flow: 'WITHDRAW', settledAt: null }), 'WITHDRAW');
    expect(html).toContain('Status: <strong>pending_anchor</strong>');
    expect(html).not.toContain('A dispute is open on this deposit');
    expect(html).not.toContain(CLOSE);
  });
});

describe('the close line sits on the pages that end', () => {
  it.each(['RELEASED', 'EXPIRED'])('is on a deposit at %s', async (status) => {
    expect(await render('plain', order(status))).toContain(CLOSE);
  });
  it.each([['claimed', new Date()], ['unclaimed', null]])('is on the refunded page, %s', async (_n, claimed) => {
    expect(await render('plain', order('REFUNDED', { userClaimedPaidAt: claimed }))).toContain(CLOSE);
  });
  it('is on a settled withdrawal', async () => {
    expect(await render('plain', order('RELEASED', { flow: 'WITHDRAW' }), 'WITHDRAW')).toContain(CLOSE);
  });
  it('is not on a page that still refreshes', async () => {
    expect(await render('plain', order('DISPUTED'))).not.toContain(CLOSE);
  });
});

describe('a refused depositor', () => {
  it('is told a released deposit completed', async () => {
    const html = await render('refused', order('RELEASED', { settlementTxHash: 'ab'.repeat(32) }));
    expect(html).toContain(REFUSED_RELEASED);
    expect(html).toContain('Settled on Stellar');
    expect(html).toContain(CLOSE);
  });

  it('is told a deposit in dispute is separate from the identity decision, with support and no app', async () => {
    const html = await render('refused', order('DISPUTED', { settledAt: null }));
    expect(html).toContain(REFUSED_DISPUTED);
    expect(html).not.toContain(DISPUTE_WHERE);
    expect(html).not.toContain('app.lolipay.app');
    expect(html).toContain(CLOSE);
  });

  it('gets the replacement refunded sentence', async () => {
    const html = await render('refused', order('REFUNDED'));
    expect(html).toContain(REFUSED_REFUNDED);
    expect(html).not.toContain('dispute can still be opened');
  });

  it.each(['FUNDED', 'MATCHED'])('gets the receipt sentence that ends in support, at %s', async (status) => {
    const html = await render('refused', order(status, { settledAt: null }));
    expect(html).toContain(REFUSED_RECEIPT);
    expect(html).not.toContain(OLD_RECEIPT_TAIL);
  });

  it('is not told to close a refused withdrawal that still holds USDC in escrow', async () => {
    const html = await render('refused', order('FUNDED', { flow: 'WITHDRAW', settledAt: null }), 'WITHDRAW');
    expect(html).toContain('This refusal did not move the USDC you locked.');
    expect(html).not.toContain(CLOSE);
  });

  it('is told to close a refused page with nothing more to wait for', async () => {
    expect(await render('refused', order('EXPIRED'))).toContain(CLOSE);
    expect(await render('refused', null)).toContain(CLOSE);
  });

  it('is never pointed at the app on any deposit status', async () => {
    for (const status of ['CREATED', 'MATCHED', 'AWAITING_ONCHAIN', 'FUNDED', 'FIAT_PAID', 'RELEASED', 'REFUNDED', 'DISPUTED', 'EXPIRED', 'CANCELLED']) {
      const html = await render('refused', order(status, { settledAt: status === 'FUNDED' ? null : new Date() }));
      expect(html).not.toContain('app.lolipay.app');
      expect(html).not.toContain('sign in');
    }
  });

  it('positive control: a person who is not refused is pointed at the app on a refunded deposit', async () => {
    expect(await render('screened', order('REFUNDED'))).toContain('app.lolipay.app');
  });

  it('is shown nothing of an order that is another person\'s', async () => {
    const html = await render('refused', order('DISPUTED', { personId: 'person-OTHER' }));
    expect(html).not.toContain('REF77');
    expect(html).not.toContain('in a dispute');
  });
});

describe('a signing or paying page never prints an order that belongs to another person', () => {
  it('sign_release does not show the payout destination of a foreign order', async () => {
    const html = await render('screened', order('FIAT_PAID', { personId: 'person-OTHER', flow: 'WITHDRAW', settledAt: null, userPaymentDetails: 'BNI-SECRET-111' }), 'WITHDRAW');
    expect(html).not.toContain('BNI-SECRET-111');
    expect(html).not.toContain('Confirm your rupiah arrived');
  });

  it.each(['FIAT_PAID', 'RELEASED'])('a refused withdrawal holder whose row points at another person\'s %s order is shown the refused page, never an error and never that order', async (status) => {
    const html = await render('refused', order(status, { personId: 'person-OTHER', flow: 'WITHDRAW', settledAt: null, userPaymentDetails: 'BNI-SECRET-111' }), 'WITHDRAW');
    expect(html).toContain('Verification refused');
    expect(html).not.toContain('BNI-SECRET-111');
    expect(html).not.toContain('Confirm your rupiah arrived');
    expect(html).toContain(CLOSE);
  });

  it('instructions does not show the account of a foreign order', async () => {
    const html = await render('screened', order('FUNDED', { personId: 'person-OTHER', settledAt: null, lpPaymentDetails: 'ACCT-SECRET-999', lpPaymentLabel: 'BCA', rail: 'BANK' }));
    expect(html).not.toContain('ACCT-SECRET-999');
    expect(html).not.toContain('Send your rupiah');
  });

  it('positive control: the same pages show them for the holder\'s own order', async () => {
    expect(await render('screened', order('FIAT_PAID', { flow: 'WITHDRAW', settledAt: null, userPaymentDetails: 'BNI-SECRET-111' }), 'WITHDRAW')).toContain('BNI-SECRET-111');
    expect(await render('screened', order('FUNDED', { settledAt: null, lpPaymentDetails: 'ACCT-SECRET-999', lpPaymentLabel: 'BCA', rail: 'BANK' }))).toContain('ACCT-SECRET-999');
  });
});
