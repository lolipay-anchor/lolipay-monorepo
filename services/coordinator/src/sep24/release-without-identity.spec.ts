import 'reflect-metadata';
import { Sep24Service } from './sep24.service';
import { mintInteractiveToken } from './interactive-token';

const ORDER = {
  id: 'order-1',
  personId: 'person-1',
  status: 'FIAT_PAID',
  fiatAmount: 16_000_000n,
  usdcAmount: 1_000_000_000n,
  fiatCurrency: 'IDR',
  userPaymentDetails: 'BNI 111222333',
  lpPaymentDetails: 'x',
  userClaimedPaidAt: null,
  expiresAt: new Date(Date.now() + 3600_000),
};

type Standing = 'none' | 'needs_info' | 'refused' | 'unscreened';

function harness(standing: Standing) {
  const kycRow =
    standing === 'none'
      ? null
      : standing === 'needs_info'
        ? { status: 'NEEDS_INFO', rejectionReason: null, screenedAt: null, deliveredAt: null }
        : standing === 'refused'
          ? { status: 'REJECTED', rejectionReason: 'sanctions or watchlist match', screenedAt: null, deliveredAt: new Date() }
          : { status: 'ACCEPTED', rejectionReason: null, screenedAt: null, deliveredAt: new Date() };
  const refusedAnywhere = standing === 'refused' ? { rejectionReason: 'sanctions or watchlist match' } : null;
  const prisma = {
    sep24Transaction: {
      findUnique: jest.fn(async () => ({
        id: 'tx-1',
        stellarAccount: 'GABC',
        personId: 'person-1',
        orderId: 'order-1',
        startedAt: new Date(),
        flow: 'WITHDRAW',
        order: ORDER,
      })),
    },
    order: { findUnique: jest.fn(async () => ORDER) },
    kycVerification: {
      findUnique: jest.fn(async () => kycRow),
      findFirst: jest.fn(async (args: any) => (args.where.status === 'REJECTED' ? refusedAnywhere : null)),
    },
    config: { findUnique: jest.fn(async () => null) },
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
  const orderTx = { buildConfirmReleaseTx: jest.fn(async () => ({ xdr: 'AAAA', networkPassphrase: 'Test' })) } as any;
  const orderStatus = { refreshOrderStatus: jest.fn(async () => ORDER) } as any;
  const svc = new Sep24Service(prisma, cfg, {} as any, {} as any, {} as any, people, orderTx, orderStatus, { isConfigured: false } as any);
  return { svc, cfg, orderTx };
}

describe.each<Standing>(['none', 'needs_info', 'unscreened', 'refused'])(
  'a withdrawal the provider has paid can be released with no identity on file (%s)',
  (standing) => {
    it('shows the release button and loads the release script, not the identity form or the refusal', async () => {
      const { svc, cfg } = harness(standing);
      const html = await svc.renderInteractive('tx-1', mintInteractiveToken(cfg, 'tx-1', 'GABC'));
      expect(html).toContain('Confirm your rupiah arrived');
      expect(html).toContain('/release.js');
      expect(html).not.toContain('Verify your identity');
      expect(html).not.toContain('Verification refused');
    });

    it('builds the release transaction for the person who opened it', async () => {
      const { svc, cfg, orderTx } = harness(standing);
      const out = await svc.releaseTx('tx-1', mintInteractiveToken(cfg, 'tx-1', 'GABC'));
      expect(out).toEqual({ xdr: 'AAAA', networkPassphrase: 'Test' });
      expect(orderTx.buildConfirmReleaseTx).toHaveBeenCalledWith('order-1', 'GABC');
    });

    it('counts as owing a signature, so the return-to-signing link works', async () => {
      const { svc, cfg } = harness(standing);
      expect(await svc.owesSignature('tx-1', mintInteractiveToken(cfg, 'tx-1', 'GABC'))).toBe(true);
    });
  },
);
