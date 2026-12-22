import 'reflect-metadata';
import { Sep24Service } from './sep24.service';
import { serializeSep24 } from './sep24-transaction';

const ASSETS = { baseUrl: 'https://api.lolipay.app', usdcIssuer: 'GISSUER' };

const base = (status: string, over: Record<string, unknown> = {}) => ({
  status,
  usdcAmount: 25_0000000n,
  fiatAmount: 4_000_000n,
  fiatCurrency: 'IDR',
  platformFeeBps: 50,
  lpFeeBps: 100,
  lockTxHash: null,
  settlementTxHash: 'ab'.repeat(32),
  settledAt: new Date('2026-09-05T17:30:00.000Z'),
  ref: 'REF77',
  payDeadline: 4_000_000_000n,
  confirmDeadline: 4_000_003_600n,
  userClaimedPaidAt: null,
  ...over,
});

const wire = (status: string, o: { kycVerified?: boolean; kycRefused?: boolean; flow?: 'TOP_UP' | 'WITHDRAW'; order?: Record<string, unknown> } = {}) =>
  serializeSep24(
    { id: 'tx-1', stellarAccount: 'GABC', startedAt: new Date('2026-09-05T17:00:00.000Z'), kycVerified: o.kycVerified ?? false, kycRefused: o.kycRefused, flow: o.flow ?? 'TOP_UP', order: base(status, o.order) as any },
    ASSETS,
  );

describe('kyc_verified is not claimed for a transaction that has ended', () => {
  it.each([['RELEASED', 'completed'], ['REFUNDED', 'refunded'], ['EXPIRED', 'expired'], ['CANCELLED', 'expired']])('is absent at %s (%s), whoever is screened now', (status) => {
    expect(wire(status, { kycVerified: true })).not.toHaveProperty('kyc_verified');
    expect(wire(status, { kycVerified: false })).not.toHaveProperty('kyc_verified');
  });

  it('is absent on a completed withdrawal too', () => {
    expect(wire('RELEASED', { flow: 'WITHDRAW', kycVerified: true })).not.toHaveProperty('kyc_verified');
  });

  it.each(['MATCHED', 'FUNDED', 'DISPUTED', 'FIAT_PAID'])('is still reported at %s', (status) => {
    expect(wire(status, { kycVerified: true }).kyc_verified).toBe(true);
    expect(wire(status, { kycVerified: false }).kyc_verified).toBe(false);
  });

  it('is still reported when there is no order', () => {
    const json = serializeSep24({ id: 'tx-1', stellarAccount: 'GABC', startedAt: new Date(), kycVerified: true, flow: 'TOP_UP', order: null }, ASSETS);
    expect(json.kyc_verified).toBe(true);
  });

  it('keeps holding an unscreened FUNDED deposit even though the field is not the thing that holds it', () => {
    expect(wire('FUNDED', { kycVerified: false, order: { settledAt: null } }).status).toBe('pending_anchor');
  });
});

const HELD_REFUSED =
  'Do not send rupiah for this deposit. This anchor has refused the identity behind it, so it does not show you an account to pay. If you already sent the rupiah, do not send it again, keep your receipt and write to support@lolipay.app. This deposit runs to its own deadline, after which the escrow can be returned to the provider and it closes.';
const CLOSED_REFUSED = 'This deposit was closed. Do not send rupiah for it. If you already sent some, do not send it again, keep your receipt and write to support@lolipay.app.';
const REFUNDED_REFUSED =
  'This deposit closed without completing, so the escrow returned the USDC to the provider. Do not send rupiah for it. If you already sent some, do not send it again, keep your receipt and write to support@lolipay.app.';

describe('the wire message for a refused person', () => {
  it('replaces the held message at a FUNDED deposit', () => {
    expect(wire('FUNDED', { kycRefused: true, order: { settledAt: null } }).message).toBe(HELD_REFUSED);
  });
  it.each(['EXPIRED', 'CANCELLED'])('replaces the closed message at %s', (status) => {
    expect(wire(status, { kycRefused: true }).message).toBe(CLOSED_REFUSED);
  });
  it('replaces the refunded message', () => {
    expect(wire('REFUNDED', { kycRefused: true }).message).toBe(REFUNDED_REFUSED);
  });
  it('leaves the messages of a person who is not refused as they were', () => {
    expect(wire('FUNDED', { order: { settledAt: null } }).message).toContain('sign in with this same wallet at app.lolipay.app');
    expect(wire('EXPIRED').message).toContain('A deposit can open again');
    expect(wire('REFUNDED').message).toContain('app.lolipay.app');
  });
  it('never names the app on any status for a refused person', () => {
    for (const status of ['CREATED', 'MATCHED', 'AWAITING_ONCHAIN', 'FUNDED', 'FIAT_PAID', 'RELEASED', 'REFUNDED', 'DISPUTED', 'EXPIRED', 'CANCELLED']) {
      const m = wire(status, { kycRefused: true, order: { settledAt: null } }).message ?? '';
      expect(m).not.toContain('app.lolipay.app');
      expect(m).not.toContain('sign in');
    }
  });
});

function moreInfoService(who: 'plain' | 'screened' | 'refused', order: Record<string, unknown>, flow: 'TOP_UP' | 'WITHDRAW' = 'TOP_UP') {
  const prisma: any = {
    sep24Transaction: {
      findUnique: jest.fn(async () => ({
        id: 'tx-1',
        stellarAccount: 'GABC',
        personId: 'person-1',
        startedAt: new Date('2026-09-05T17:00:00.000Z'),
        flow,
        order: { personId: 'person-1', rail: 'BANK', lpPaymentLabel: 'BCA', lpPaymentDetails: 'ACCT-SECRET-999', flow, ...order },
      })),
    },
    kycVerification: {
      findMany: jest.fn(async () =>
        who === 'refused' ? [{ personId: 'person-1', status: 'REJECTED' }] : who === 'screened' ? [{ personId: 'person-1', status: 'ACCEPTED' }] : [],
      ),
    },
  };
  const cfg = { anchorBaseUrl: 'https://api.lolipay.app', usdcAssetCode: 'USDC', usdcAssetIssuer: 'GISSUER', networkPassphrase: 'Test SDF Network ; September 2015', kycRequireAml: true } as any;
  return new Sep24Service(prisma, cfg, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, { isConfigured: false } as any);
}

const MI_AWAITING =
  '<p>This page shows no payment details, whoever opens it. The screen for this deposit is in the window the wallet opened for it. The link below can show that screen here, but only in the browser that showed that window, and only for a limited time.</p><p><a href="/sep24/interactive/tx-1">Open the screen for this deposit (only in the browser that showed its window)</a></p><p>If you already sent the rupiah, do not send it again, keep your receipt and write to support@lolipay.app.</p>';
const FOOTER = '<p>If something is wrong with this deposit, write to support@lolipay.app.</p>';

describe('the more-info page for a refused depositor', () => {
  it('hides the account and tells them to write to support', async () => {
    const html = await moreInfoService('refused', base('FUNDED', { settledAt: null })).moreInfo('tx-1');
    expect(html).toContain(MI_AWAITING);
    expect(html).not.toContain('ACCT-SECRET-999');
    expect(html).not.toContain('sign in as described below');
    expect(html).not.toMatch(/refus|identity|verif/i);
  });

  it('ends with support, not the app, on every deposit status', async () => {
    for (const status of ['MATCHED', 'FUNDED', 'RELEASED', 'REFUNDED', 'DISPUTED', 'EXPIRED', 'CANCELLED']) {
      const html = await moreInfoService('refused', base(status, { settledAt: null })).moreInfo('tx-1');
      expect(html).toContain(FOOTER);
      expect(html).not.toContain('app.lolipay.app');
      expect(html).not.toContain('sign in');
      expect(html).not.toMatch(/refus|identity|verif/i);
    }
  });

  it('gives a person who is not refused the same page-owned text and the same support footer', async () => {
    const html = await moreInfoService('plain', base('FUNDED', { settledAt: null })).moreInfo('tx-1');
    expect(html).toContain(MI_AWAITING);
    expect(html).toContain(FOOTER);
    expect(html).not.toContain('app.lolipay.app');
  });

  it('a screened person no longer sees the account on this page, and gets the page everyone gets', async () => {
    const html = await moreInfoService('screened', base('FUNDED', { settledAt: null })).moreInfo('tx-1');
    expect(html).not.toContain('ACCT-SECRET-999');
    expect(html).toBe(await moreInfoService('refused', base('FUNDED', { settledAt: null })).moreInfo('tx-1'));
  });

  it('leaves a refused withdrawer\'s footer as it was', async () => {
    const html = await moreInfoService('refused', base('FUNDED', { settledAt: null }), 'WITHDRAW').moreInfo('tx-1');
    expect(html).not.toContain(FOOTER);
  });
});
