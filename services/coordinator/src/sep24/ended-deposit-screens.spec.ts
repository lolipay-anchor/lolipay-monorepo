import 'reflect-metadata';
import { Sep24Service } from './sep24.service';
import { mintInteractiveToken } from './interactive-token';

function build(kyc: any, order: any) {
  const prisma = {
    sep24Transaction: {
      findUnique: jest.fn(async () => ({
        id: 'tx-1',
        stellarAccount: 'GABC',
        personId: 'person-1',
        orderId: 'order-1',
        startedAt: new Date(),
        flow: 'TOP_UP',
        order,
      })),
    },
    order: { findUnique: jest.fn(async () => order) },
    kycVerification: {
      findUnique: jest.fn(async () => kyc),
      findFirst: jest.fn(async () => null),
      findMany: jest.fn(async () => []),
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
  const sep12 = { put: jest.fn(async () => undefined) } as any;
  const svc = new Sep24Service(prisma, cfg, sep12, {} as any, {} as any, people, {} as any, orderStatus, { isConfigured: false } as any);
  const token = mintInteractiveToken(cfg, 'tx-1', 'GABC');
  return { svc, token, sep12 };
}

const order = (status: string) => ({
  id: 'order-1',
  status,
  personId: 'person-1',
  settledAt: new Date(),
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
  ref: null,
  payDeadline: 4_000_000_000n,
  confirmDeadline: 4_000_003_600n,
});

const kycShapes: [string, any][] = [
  ['no record', null],
  ['NEEDS_INFO', { status: 'NEEDS_INFO', providerRef: null, updatedAt: new Date(), screenedAt: null, deliveredAt: null, verifiedAt: null, rejectionReason: null }],
  ['PROCESSING and not screened', { status: 'PROCESSING', providerRef: 'r', updatedAt: new Date(), screenedAt: null, deliveredAt: new Date(), verifiedAt: null, rejectionReason: null }],
];

describe.each(kycShapes)('an ended deposit for a person with %s', (_name, kyc) => {
  it.each(['RELEASED', 'EXPIRED', 'CANCELLED', 'DISPUTED'])('renders the status page at %s, not a form', async (status) => {
    const { svc, token } = build(kyc, order(status));
    const html = await svc.renderInteractive('tx-1', token);
    expect(html).toContain('Deposit status');
    expect(html).not.toContain('Verify your identity');
    expect(html).not.toContain('Checking your identity');
    expect(html).not.toContain('<form');
  });

  it('renders the refunded screen at REFUNDED', async () => {
    const { svc, token } = build(kyc, order('REFUNDED'));
    const html = await svc.renderInteractive('tx-1', token);
    expect(html).toContain('This deposit closed without completing');
    expect(html).not.toContain('<form');
  });

  it.each(['RELEASED', 'REFUNDED', 'EXPIRED', 'CANCELLED', 'DISPUTED'])('never calls sep12.put for a submission at %s', async (status) => {
    const { svc, token, sep12 } = build(kyc, order(status));
    await svc.submitIdentity('tx-1', token, { first_name: 'A' });
    expect(sep12.put).not.toHaveBeenCalled();
  });
});

describe('an open deposit at NEEDS_INFO', () => {
  it('still gets the form and the submission still reaches sep12', async () => {
    const [, kyc] = kycShapes[1];
    const { svc, token, sep12 } = build(kyc, { ...order('FUNDED'), settledAt: null });
    expect(await svc.renderInteractive('tx-1', token)).toContain('Verify your identity');
    await svc.submitIdentity('tx-1', token, { first_name: 'A' });
    expect(sep12.put).toHaveBeenCalledTimes(1);
  });
});
