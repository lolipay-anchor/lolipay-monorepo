import { Sep24Service } from './sep24.service';

const P1 = '<p>Do not send rupiah for this deposit now. This page has no account to show you at the moment. Open it again later to see if that has changed.</p>';
const P2 = '<p>If you already sent the rupiah, do not send it again, and keep your receipt. To see more about this order, sign in as described below.</p>';

const R1 = '<p>Do not send rupiah for this deposit. This page does not show an account to pay.</p>';
const R2 = '<p>If you already sent the rupiah, do not send it again, keep your receipt and write to support@lolipay.app.</p>';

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

describe('the public more-info page of a funded deposit shows the account only to a person whose identity is accepted', () => {
  it.each([
    ['refused', [{ personId: 'person-1', status: 'REJECTED' }]],
    ['refused under another wallet while accepted under this one', [{ personId: 'person-1', status: 'ACCEPTED' }, { personId: 'person-1', status: 'REJECTED' }]],
  ])('for a person who is %s it tells them to write to support and shows nothing about the account', async (_name, rows) => {
    const html = await service(rows).moreInfo('tx-1');
    expect(html).toContain(`${R1}${R2}`);
    expect(html).not.toContain(P1);
    expect(html).not.toContain('How to pay');
    expect(html).not.toContain('BCA 1234567890');
    expect(html).not.toContain('Send the rupiah to the provider account');
    expect(html).not.toContain('app.lolipay.app');
    expect(html).not.toMatch(/refus|identity|verif/i);
  });

  it.each([
    ['stuck or with no record', []],
  ])('for a person who is %s it gives the neutral text and nothing about the account or the reason', async (_name, rows) => {
    const html = await service(rows).moreInfo('tx-1');
    expect(html).toContain(`${P1}${P2}`);
    expect(html).not.toContain('How to pay');
    expect(html).not.toContain('BCA 1234567890');
    expect(html).not.toContain('Send the rupiah to the provider account');
    expect(html).not.toMatch(/refus|identity|verif/i);
  });

  it('for an accepted person it still shows the account', async () => {
    const html = await service([{ personId: 'person-1', status: 'ACCEPTED' }]).moreInfo('tx-1');
    expect(html).toContain('How to pay');
    expect(html).toContain('BCA 1234567890');
    expect(html).not.toContain(P1);
  });

  it('a deposit that is claimed or past its pay deadline is not given the neutral text, since no account was on offer', async () => {
    const claimed = await service([], { ...funded, userClaimedPaidAt: new Date('2026-09-25T00:00:00.000Z') }).moreInfo('tx-1');
    expect(claimed).not.toContain(P1);
    const late = await service([], { ...funded, payDeadline: 1n, confirmDeadline: 2n }).moreInfo('tx-1');
    expect(late).not.toContain(P1);
  });
});
