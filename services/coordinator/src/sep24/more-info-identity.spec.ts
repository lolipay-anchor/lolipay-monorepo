import { Sep24Service } from './sep24.service';

const R1 = '<p>Do not send rupiah for this deposit. This page does not show an account to pay.</p>';
const AWAITING =
  '<p>This page shows no payment details, whoever opens it. The screen for this deposit is in the window the wallet opened for it. The link below can show that screen here, but only in the browser that showed that window, and only for a limited time.</p><p><a href="/sep24/interactive/tx-1">Open the screen for this deposit (only in the browser that showed its window)</a></p><p>If you already sent the rupiah, do not send it again, keep your receipt and write to support@lolipay.app.</p>';

const funded = {
  personId: 'person-1',
  status: 'FUNDED',
  usdcAmount: 111700000n,
  fiatAmount: 200000n,
  fiatCurrency: 'IDR',
  platformFeeBps: 30,
  lpFeeBps: 120,
  settlementTxHash: null,
  settledAt: null,
  lpPaymentDetails: 'BCA 1234567890',
  lpPaymentLabel: null,
  rail: 'BANK',
  ref: 'LP-42',
  payDeadline: 4_000_000_000n,
  confirmDeadline: 4_000_001_800n,
  userClaimedPaidAt: null,
  flow: 'TOP_UP',
};

function service(kycRows: { personId: string; status: string }[], order: Record<string, unknown> = funded) {
  const prisma: any = {
    sep24Transaction: {
      findUnique: jest.fn(async () => ({
        id: 'tx-1',
        stellarAccount: 'GABC',
        personId: 'person-1',
        startedAt: new Date('2026-09-05T17:00:00.000Z'),
        flow: 'TOP_UP',
        order,
      })),
    },
    kycVerification: { findMany: jest.fn(async () => kycRows) },
  };
  const cfg = { anchorBaseUrl: 'https://api.lolipay.app', usdcAssetCode: 'USDC', usdcAssetIssuer: 'GISSUER', kycRequireAml: true } as any;
  return new Sep24Service(prisma, cfg, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, { isConfigured: false } as any);
}

describe('the public more-info page of a funded deposit shows the account to no one, and does not look the person up', () => {
  it.each([
    ['refused', [{ personId: 'person-1', status: 'REJECTED' }]],
    ['refused under another wallet while accepted under this one', [{ personId: 'person-1', status: 'ACCEPTED' }, { personId: 'person-1', status: 'REJECTED' }]],
  ])('for a person who is %s it gives the page-owned text and shows nothing about the account', async (_name, rows) => {
    const html = await service(rows).moreInfo('tx-1');
    expect(html).toContain(AWAITING);
    expect(html).not.toContain(R1);
    expect(html).not.toContain('at the moment');
    expect(html).not.toContain('How to pay');
    expect(html).not.toContain('BCA 1234567890');
    expect(html).not.toContain('Send the rupiah to the provider account');
    expect(html).not.toContain('app.lolipay.app');
    expect(html).not.toMatch(/refus|identity|verif/i);
  });

  it.each([
    ['stuck or with no record', []],
  ])('for a person who is %s it gives the same page-owned text and nothing about the account or the reason', async (_name, rows) => {
    const html = await service(rows).moreInfo('tx-1');
    expect(html).toContain(AWAITING);
    expect(html).not.toContain(R1);
    expect(html).not.toContain('app.lolipay.app');
    expect(html).not.toContain('How to pay');
    expect(html).not.toContain('BCA 1234567890');
    expect(html).not.toContain('Send the rupiah to the provider account');
    expect(html).not.toMatch(/refus|identity|verif/i);
  });

  it('for an accepted person it no longer shows the account, and gives the page every other reader gets', async () => {
    const html = await service([{ personId: 'person-1', status: 'ACCEPTED' }]).moreInfo('tx-1');
    expect(html).toContain(AWAITING);
    expect(html).not.toContain('How to pay');
    expect(html).not.toContain('BCA 1234567890');
    expect(html).not.toContain('Status:');
    expect(html).toBe(await service([]).moreInfo('tx-1'));
  });

  it('a deposit that is claimed or past its pay deadline is not given the neutral text, since no transfer is awaited', async () => {
    const claimed = await service([], { ...funded, userClaimedPaidAt: new Date('2026-09-25T00:00:00.000Z') }).moreInfo('tx-1');
    expect(claimed).not.toContain(AWAITING);
    const late = await service([], { ...funded, payDeadline: 1n, confirmDeadline: 2n }).moreInfo('tx-1');
    expect(late).not.toContain(AWAITING);
  });
});
