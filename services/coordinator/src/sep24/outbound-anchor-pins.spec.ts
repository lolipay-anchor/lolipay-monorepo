import 'reflect-metadata';
import { Sep24Service } from './sep24.service';
import { mintInteractiveToken } from './interactive-token';

const NOW_S = BigInt(Math.floor(Date.now() / 1000));
const DIDIT_ANCHOR = '<a class="btn" href="https://verify.didit.me/u/abc" target="_blank" rel="noopener">Open Didit verification</a>';
const WITHDRAWAL_FOOTER =
  '<p>If something is wrong with this withdrawal, sign in with the same wallet at <a href="https://app.lolipay.app" target="_blank" rel="noopener">app.lolipay.app</a>: the order appears there with its evidence, and it shows whether a dispute can still be opened and until when.</p>';

function cfg() {
  return {
    anchorBaseUrl: 'https://api.lolipay.app',
    usdcAssetCode: 'USDC',
    usdcAssetIssuer: 'GISSUER',
    networkPassphrase: 'Test SDF Network ; September 2015',
    jwtSecret: ['unit', 'test', 'key', '0123456789'].join('-'),
    jwtIssuer: 'https://lolipay.app',
    jwtAudience: 'lolipay-app',
    kycRequireAml: true,
    diditEnvironment: 'sandbox',
  } as any;
}

async function diditScreen(): Promise<string> {
  const stored = { customerRef: 'GREF', personId: 'person-1', status: 'PROCESSING', providerRef: 'sess-1', updatedAt: new Date(), verifiedAt: null, deliveredAt: null, screenedAt: null, verificationUrl: 'https://verify.didit.me/u/abc' };
  const tx = { id: 'tx-1', stellarAccount: 'GREF', personId: 'person-1', orderId: null, startedAt: new Date(), flow: 'TOP_UP', order: null };
  const prisma: any = {
    person: { update: async () => ({}) },
    kycVerification: { findUnique: async ({ where }: any) => (where.status === undefined || where.status === stored.status ? stored : null), findFirst: async ({ where }: any) => (where.status === undefined || where.status === stored.status ? stored : null) },
    sep24Transaction: { findUnique: async () => tx },
  };
  const c = cfg();
  const svc = new Sep24Service(prisma, c, {} as any, {} as any, {} as any, { lookupPerson: async () => ({ id: 'person-1' }) } as any, {} as any, {} as any, { isConfigured: false } as any);
  return svc.renderInteractive('tx-1', mintInteractiveToken(c, 'tx-1', 'GREF'));
}

async function withdrawalMoreInfo(): Promise<string> {
  const order = {
    id: 'order-1', personId: 'person-1', status: 'FUNDED', usdcAmount: 25_0000000n, fiatAmount: 4_000_000n, fiatCurrency: 'IDR',
    platformFeeBps: 50, lpFeeBps: 100, lockTxHash: null, settlementTxHash: null, settledAt: null, ref: 'REF77', userClaimedPaidAt: null,
    rail: 'BANK', lpPaymentLabel: 'BCA', lpPaymentDetails: 'ACCT-SECRET-999', flow: 'WITHDRAW', payDeadline: NOW_S + 3600n, confirmDeadline: NOW_S + 7200n,
  };
  const row = { id: 'tx-1', stellarAccount: 'GABC', personId: 'person-1', orderId: 'order-1', startedAt: new Date(), flow: 'WITHDRAW', order };
  const prisma: any = {
    sep24Transaction: { findUnique: async () => row, findFirst: async () => row, findMany: async () => [row] },
    kycVerification: { findMany: async () => [], findFirst: async () => null, findUnique: async () => null },
  };
  const svc = new Sep24Service(prisma, cfg(), {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, { isConfigured: false } as any);
  return svc.moreInfo('tx-1');
}

describe('the rendered outbound anchors carry their exact attribute strings', () => {
  it('renders the Didit anchor tag, text included, character for character', async () => {
    expect(await diditScreen()).toContain(DIDIT_ANCHOR);
  });

  it('renders the withdrawal footer sentence with its anchor, character for character', async () => {
    expect(await withdrawalMoreInfo()).toContain(WITHDRAWAL_FOOTER);
  });
});
