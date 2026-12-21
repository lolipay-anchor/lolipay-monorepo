import 'reflect-metadata';
import { Sep24Service } from './sep24.service';
import { mintInteractiveToken } from './interactive-token';

const RECEIPT =
  '<p>You already have an order for this deposit. Do not send rupiah for it now. If you already sent it, keep your receipt and sign in with this same wallet at <a href="https://app.lolipay.app">app.lolipay.app</a> to see the order.</p>';

function render(flow: string, order: any) {
  const prisma = {
    sep24Transaction: {
      findUnique: jest.fn(async () => ({
        id: 'tx-1',
        stellarAccount: 'GABC',
        personId: 'person-1',
        orderId: order ? 'order-1' : null,
        startedAt: new Date(),
        flow,
        order,
      })),
    },
    order: { findUnique: jest.fn(async () => order) },
    kycVerification: {
      findUnique: jest.fn(async () => ({ status: 'REJECTED', rejectionReason: 'x', screenedAt: null, deliveredAt: new Date() })),
      findFirst: jest.fn(async () => ({ rejectionReason: 'x' })),
    },
  } as any;
  const cfg = {
    anchorBaseUrl: 'https://api.lolipay.app',
    usdcAssetCode: 'USDC',
    usdcAssetIssuer: 'GISSUER',
    jwtSecret: ['unit', 'test', 'key', '0123456789'].join('-'),
    jwtIssuer: 'https://lolipay.app',
    jwtAudience: 'lolipay-app',
    kycRequireAml: true,
  } as any;
  const people = { lookupPerson: jest.fn(async () => ({ id: 'person-1' })) } as any;
  const orderStatus = { refreshOrderStatus: jest.fn(async (_i: string, o: any) => o) } as any;
  const svc = new Sep24Service(prisma, cfg, {} as any, {} as any, {} as any, people, {} as any, orderStatus, { isConfigured: false } as any);
  return svc.renderInteractive('tx-1', mintInteractiveToken(cfg, 'tx-1', 'GABC'));
}

const order = (over: Record<string, unknown> = {}) => ({ id: 'order-1', status: 'FUNDED', personId: 'person-1', settledAt: null, expiresAt: new Date(Date.now() + 3600_000), ...over });

describe('a refused depositor whose deposit is already funded is told what to do about the money', () => {
  it('shows the receipt paragraph for a FUNDED deposit', async () => {
    const html = await render('TOP_UP', order());
    expect(html).toContain('Verification refused');
    expect(html).toContain(RECEIPT);
  });

  it.each(['DISPUTED', 'MATCHED', 'FUNDED'])('shows it for a deposit at %s', async (status) => {
    const html = await render('TOP_UP', order({ status }));
    expect(html).toContain(RECEIPT);
  });

  it.each([['no order', null], ['a deposit at RELEASED', order({ status: 'RELEASED' })], ['an order of another person', order({ personId: 'someone-else' })]])(
    'does not show it for %s',
    async (_n, o) => {
      const html = await render('TOP_UP', o);
      expect(html).toContain('Verification refused');
      expect(html).not.toContain('You already have an order');
    },
  );

  it('does not show it on a withdrawal', async () => {
    const html = await render('WITHDRAW', order());
    expect(html).not.toContain('You already have an order');
  });
});

const REFUNDED_PARAGRAPH =
  '<p>This deposit closed without completing, so the escrow returned the USDC to the provider. Do not send rupiah for it. If you did send the rupiah, keep your transfer receipt and sign in with this same wallet at <a href="https://app.lolipay.app">app.lolipay.app</a>: the order shows whether a dispute can still be opened and until when.</p>';
const CLOSED_PARAGRAPH =
  '<p>This deposit was closed. Do not send rupiah for it. If you already sent some, do not send it again, keep your receipt and write to support@lolipay.app.</p>';

describe('a refused depositor whose deposit has ended is told what that means for the money', () => {
  it('tells a refunded deposit the escrow returned the USDC and where a dispute is opened', async () => {
    const html = await render('TOP_UP', order({ status: 'REFUNDED' }));
    expect(html).toContain(REFUNDED_PARAGRAPH);
    expect(html).not.toContain(RECEIPT);
  });

  it.each(['EXPIRED', 'CANCELLED'])('tells a deposit at %s it was closed and to write to support', async (status) => {
    const html = await render('TOP_UP', order({ status }));
    expect(html).toContain(CLOSED_PARAGRAPH);
    expect(html).not.toContain(RECEIPT);
  });

  it.each(['REFUNDED', 'EXPIRED', 'CANCELLED'])('shows neither for a %s order that belongs to another person', async (status) => {
    const html = await render('TOP_UP', order({ status, personId: 'someone-else' }));
    expect(html).not.toContain(REFUNDED_PARAGRAPH);
    expect(html).not.toContain(CLOSED_PARAGRAPH);
    expect(html).not.toContain(RECEIPT);
  });
});

describe('a refused withdrawer is told the USDC is in escrow only for an order that is theirs', () => {
  it('shows the escrow paragraph for their own FUNDED withdrawal', async () => {
    const html = await render('WITHDRAW', order());
    expect(html).toContain('This refusal did not move the USDC you locked.');
  });

  it('shows nothing about escrow when the order belongs to another person', async () => {
    const html = await render('WITHDRAW', order({ personId: 'someone-else' }));
    expect(html).toContain('Verification refused');
    expect(html).not.toContain('did not move the USDC');
  });
});
