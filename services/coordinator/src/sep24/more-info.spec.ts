import { Sep24Service } from './sep24.service';
import { mintInteractiveToken } from './interactive-token';
import { explorerTxUrl } from './explorer-url';

const FROZEN_MS = 1_790_000_000_000;
const TESTNET = 'Test SDF Network ; September 2015';
const HASH = 'ab'.repeat(32);

function service(order: Record<string, unknown>) {
  const prisma: any = {
    sep24Transaction: {
      findUnique: jest.fn(async () => ({
        id: 'tx-1',
        stellarAccount: 'GABC',
        personId: 'person-1',
        startedAt: new Date('2026-09-05T17:00:00.000Z'),
        flow: 'TOP_UP',
        order: { personId: 'person-1', ...order },
      })),
    },
    kycVerification: { findMany: jest.fn(async () => [{ personId: 'person-1', status: 'ACCEPTED' }]) },
  };
  const cfg = {
    anchorBaseUrl: 'https://api.lolipay.app',
    usdcAssetCode: 'USDC',
    usdcAssetIssuer: 'GISSUER',
    networkPassphrase: TESTNET,
    kycRequireAml: true,
  } as any;
  return new Sep24Service(prisma, cfg, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, { isConfigured: false } as any);
}

function popup(order: Record<string, unknown>) {
  const full = { id: 'order-1', personId: 'person-1', rail: 'BANK', lpPaymentLabel: null, userClaimedPaidAt: null, ...order };
  const row = { id: 'tx-1', orderId: 'order-1', stellarAccount: 'GABC', personId: 'person-1', startedAt: new Date('2026-09-05T17:00:00.000Z'), flow: 'TOP_UP', order: full };
  const accepted = { customerRef: 'GABC', personId: 'person-1', status: 'ACCEPTED', screenedAt: new Date(), deliveredAt: new Date() };
  const prisma: any = {
    sep24Transaction: { findUnique: jest.fn(async () => row) },
    order: { findUnique: jest.fn(async () => full) },
    kycVerification: { findUnique: jest.fn(async () => accepted), findFirst: jest.fn(async (a: any) => (a?.where?.status === 'REJECTED' ? null : accepted)) },
  };
  const cfg = {
    anchorBaseUrl: 'https://api.lolipay.app',
    usdcAssetCode: 'USDC',
    usdcAssetIssuer: 'GISSUER',
    networkPassphrase: TESTNET,
    kycRequireAml: true,
    jwtSecret: ['unit', 'test', 'key', '0123456789'].join('-'),
    jwtIssuer: 'https://lolipay.app',
    jwtAudience: 'lolipay-app',
  } as any;
  const svc = new Sep24Service(prisma, cfg, {} as any, {} as any, {} as any, { lookupPerson: async () => ({ id: 'person-1' }) } as any, {} as any, { refreshOrderStatus: async () => full } as any, { isConfigured: false } as any);
  return svc.renderInteractive('tx-1', mintInteractiveToken(cfg, 'tx-1', 'GABC'));
}

const baseOrder = {
  usdcAmount: 111700000n,
  fiatAmount: 200000n,
  fiatCurrency: 'IDR',
  platformFeeBps: 30,
  lpFeeBps: 120,
  ref: null,
  payDeadline: 1n,
  confirmDeadline: 2n,
  flow: 'TOP_UP',
};

describe('where a settlement can be seen', () => {
  it('points at stellar.expert on the network the anchor runs on, with the hash made safe for a URL', () => {
    expect(explorerTxUrl(TESTNET, 'abc')).toBe('https://stellar.expert/explorer/testnet/tx/abc');
    expect(explorerTxUrl('Public Global Stellar Network ; September 2015', 'abc')).toBe('https://stellar.expert/explorer/public/tx/abc');
    expect(explorerTxUrl(TESTNET, '<x>')).toBe('https://stellar.expert/explorer/testnet/tx/%3Cx%3E');
    expect(explorerTxUrl('Some Other Network ; 2030', 'abc')).toBeNull();
    expect(explorerTxUrl('toString', 'abc')).toBeNull();
  });
});

describe('the more-info page of a deposit', () => {
  let clock: jest.SpyInstance;
  beforeEach(() => {
    clock = jest.spyOn(Date, 'now').mockReturnValue(FROZEN_MS);
  });
  afterEach(() => clock.mockRestore());

  it('links a completed deposit to its settlement on stellar.expert', async () => {
    const html = await service({ ...baseOrder, status: 'RELEASED', settlementTxHash: HASH, settledAt: new Date('2026-09-05T17:30:00.000Z') }).moreInfo('tx-1');
    expect(html).toContain('Settled on Stellar');
    expect(html).toContain(`href="https://stellar.expert/explorer/testnet/tx/${HASH}"`);
    expect(html).toContain(`>${HASH}</a>`);
  });

  it('shows no settlement while the deposit is still funded', async () => {
    const html = await service({ ...baseOrder, status: 'FUNDED', settlementTxHash: null, settledAt: null }).moreInfo('tx-1');
    expect(html).not.toContain('Settled on Stellar');
    expect(html).not.toContain('stellar.expert');
  });

  it('tells a funded depositor, in the popup screen, where to send the rupiah, with the amount, the reference and the deadline', async () => {
    const html = await popup({
      ...baseOrder,
      status: 'FUNDED',
      settlementTxHash: null,
      settledAt: null,
      lpPaymentDetails: 'BCA 1234567890 a.n. Budi <Santoso>',
      ref: 'LP-42',
      payDeadline: 1_800_000_000n,
    });
    expect(html).toContain('Send <strong>200.000</strong> IDR to:');
    expect(html).toContain('<pre dir="ltr">BCA 1234567890 a.n. Budi &lt;Santoso&gt;</pre>');
    expect(html).toContain('Reference: <strong>LP-42</strong>');
    expect(html).toContain('<strong>Send it before <time datetime="2027-01-15T08:00:00.000Z">15 January 2027 at 15:00 WIB</time>.</strong>');
  });

  it('shows the same funded depositor no account, amount, reference or deadline on the public page, and no status line', async () => {
    const html = await service({
      ...baseOrder,
      status: 'FUNDED',
      settlementTxHash: null,
      settledAt: null,
      lpPaymentDetails: 'BCA 1234567890 a.n. Budi <Santoso>',
      ref: 'LP-42',
      payDeadline: 4_000_000_000n,
    }).moreInfo('tx-1');
    for (const gone of ['How to pay', 'BCA', 'Santoso', 'LP-42', 'Send <strong>', 'Send it before', 'Status:']) expect(html).not.toContain(gone);
    expect(html).toContain('href="/sep24/interactive/tx-1"');
  });

  it('tells a depositor to put the reference in the transfer note, on the line after the reference itself, because the provider recognises the payment by it', async () => {
    const funded = {
      ...baseOrder,
      status: 'FUNDED',
      settlementTxHash: null,
      settledAt: null,
      lpPaymentDetails: 'BCA 1234567890',
      ref: 'LP-42',
      payDeadline: 1_800_000_000n,
    };
    const html = await popup(funded);
    expect(html).toContain('<p>Reference: <strong>LP-42</strong></p><p>Put this reference in the transfer note.</p>');
    expect(html.indexOf('Put this reference in the transfer note.')).toBeGreaterThan(html.indexOf('Reference: <strong>LP-42</strong>'));
  });

  it('gives no instruction about a reference when the order has none, because an instruction to include a reference that is not shown would be false', async () => {
    const funded = {
      ...baseOrder,
      status: 'FUNDED',
      settlementTxHash: null,
      settledAt: null,
      lpPaymentDetails: 'BCA 1234567890',
      ref: null,
      payDeadline: 1_800_000_000n,
    };
    const html = await popup(funded);
    expect(html).toContain('How to pay');
    expect(html).not.toContain('Put this reference in the transfer note.');
    expect(html).not.toContain('Reference:');
  });

  it('stops telling a depositor how to pay once they have said they paid, on the one page that has no session guard, and never offers the claim control there', async () => {
    const funded = {
      ...baseOrder,
      status: 'FUNDED',
      settlementTxHash: null,
      settledAt: null,
      lpPaymentDetails: 'BCA 1234567890',
      ref: 'LP-42',
      payDeadline: 1_800_000_000n,
      confirmDeadline: 1_800_001_800n,
    };
    const unclaimedPopup = await popup({ ...funded, userClaimedPaidAt: null });
    expect(unclaimedPopup).toContain('How to pay');
    expect(unclaimedPopup).toContain('BCA 1234567890');
    expect(unclaimedPopup).toContain('Send it before');
    const unclaimed = await service({ ...funded, userClaimedPaidAt: null }).moreInfo('tx-1');
    expect(unclaimed).not.toContain('Status:');
    expect(unclaimed).not.toContain('How to pay');
    expect(unclaimed).not.toContain('BCA 1234567890');
    expect(unclaimed).not.toContain('Send it before');
    expect(unclaimed).not.toContain('/paid');

    const claimed = await service({ ...funded, userClaimedPaidAt: new Date('2026-09-25T00:00:00.000Z') }).moreInfo('tx-1');
    expect(claimed).toContain('Status: <strong>pending_anchor</strong>');
    expect(claimed).not.toContain('How to pay');
    expect(claimed).not.toContain('BCA 1234567890');
    expect(claimed).not.toContain('Send it before');
    expect(claimed).toContain('You told this anchor you sent the rupiah');
    expect(claimed).not.toContain('/paid');
  });

  it('stops telling a depositor to send rupiah once the pay window has closed, and says what the transaction JSON says instead', async () => {
    const past = BigInt(Math.floor(Date.now() / 1000) - 600);
    const html = await service({ ...baseOrder, status: 'FUNDED', settlementTxHash: null, settledAt: null, lpPaymentDetails: 'BCA 1234567890', ref: 'LP-42', payDeadline: past, confirmDeadline: past + 3600n }).moreInfo('tx-1');
    expect(html).not.toContain('Send <strong>');
    expect(html).not.toContain('BCA 1234567890');
    expect(html).toContain('Do not start a transfer now');
  });

  it('shows no bank details when the order on the row belongs to another person, the same guard the status line already applies', async () => {
    const svc = service({ ...baseOrder, status: 'FUNDED', settlementTxHash: null, settledAt: null, lpPaymentDetails: 'BCA 1234567890', ref: 'LP-42', payDeadline: 4_000_000_000n });
    (svc as any).prisma.sep24Transaction.findUnique = jest.fn(async () => ({
      id: 'tx-1', stellarAccount: 'GABC', personId: 'person-1', startedAt: new Date('2026-09-05T17:00:00.000Z'), flow: 'TOP_UP',
      order: { personId: 'person-OTHER', ...baseOrder, status: 'FUNDED', settlementTxHash: null, settledAt: null, lpPaymentDetails: 'BCA 1234567890', ref: 'LP-42', payDeadline: 4_000_000_000n },
    }));
    const html = await svc.moreInfo('tx-1');
    expect(html).not.toContain('BCA 1234567890');
    expect(html).toContain('Status: <strong>incomplete</strong>');
  });

  it('is rendered through the same page shell as the popup, so the bank details wrap on a phone', async () => {
    const html = await service({ ...baseOrder, status: 'FUNDED', settlementTxHash: null, settledAt: null, lpPaymentDetails: 'BCA 1234567890', ref: 'LP-42', payDeadline: 4_000_000_000n }).moreInfo('tx-1');
    expect(html).toContain('<meta name="viewport" content="width=device-width,initial-scale=1">');
    expect(html).toContain('pre,code{white-space:pre-wrap;overflow-wrap:break-word;overflow-wrap:anywhere}');
    expect(html).toContain('<h1>lolipay deposit</h1>');
  });

  it('shows no bank details once the deposit has left FUNDED, and never for a withdrawal', async () => {
    const released = await service({ ...baseOrder, status: 'RELEASED', settlementTxHash: HASH, settledAt: new Date(), lpPaymentDetails: 'BCA 1234567890', payDeadline: 4_000_000_000n }).moreInfo('tx-1');
    expect(released).not.toContain('BCA 1234567890');
    expect(released).not.toContain('Send <strong>');
    const withdrawal = service({ ...baseOrder, status: 'FUNDED', settlementTxHash: null, settledAt: null, lpPaymentDetails: 'BCA 1234567890', flow: 'WITHDRAW', payDeadline: 4_000_000_000n });
    (withdrawal as any).prisma.sep24Transaction.findUnique = jest.fn(async () => ({
      id: 'tx-1', stellarAccount: 'GABC', personId: 'person-1', startedAt: new Date('2026-09-05T17:00:00.000Z'), flow: 'WITHDRAW',
      order: { personId: 'person-1', ...baseOrder, status: 'FUNDED', settlementTxHash: null, settledAt: null, lpPaymentDetails: 'BCA 1234567890', flow: 'WITHDRAW', payDeadline: 4_000_000_000n },
    }));
    const html = await withdrawal.moreInfo('tx-1');
    expect(html).not.toContain('BCA 1234567890');
  });

  it('asks for no money when the order carries no pay deadline at all, because the JSON already says the time has passed', async () => {
    const html = await service({ ...baseOrder, status: 'FUNDED', settlementTxHash: null, settledAt: null, lpPaymentDetails: 'BCA 1234567890', ref: 'LP-42', payDeadline: 0n }).moreInfo('tx-1');
    expect(html).not.toContain('BCA 1234567890');
    expect(html).not.toContain('Send <strong>');
    expect(html).toContain('The time to send the rupiah has passed');
  });

  it('shows the hash without a link on a network it does not know', async () => {
    const svc = service({ ...baseOrder, status: 'RELEASED', settlementTxHash: HASH, settledAt: new Date() });
    (svc as any).cfg.networkPassphrase = 'Standalone Network ; February 2017';
    const html = await svc.moreInfo('tx-1');
    expect(html).toContain('Settled on Stellar');
    expect(html).toContain(HASH);
    expect(html).not.toContain('stellar.expert');
  });

  it('calls a refund what it is', async () => {
    const html = await service({ ...baseOrder, status: 'REFUNDED', settlementTxHash: HASH, settledAt: new Date('2026-09-05T17:30:00.000Z') }).moreInfo('tx-1');
    expect(html).toContain('Refunded on Stellar');
    expect(html).not.toContain('Settled on Stellar');
  });

  it('never lets a hash reach the page unescaped', async () => {
    const html = await service({ ...baseOrder, status: 'RELEASED', settlementTxHash: '<x>', settledAt: new Date() }).moreInfo('tx-1');
    expect(html).not.toContain('<x>');
    expect(html).toContain('%3Cx%3E');
    expect(html).toContain('&lt;x&gt;');
  });
});
