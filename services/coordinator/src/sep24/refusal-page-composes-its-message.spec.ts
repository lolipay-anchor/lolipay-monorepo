import 'reflect-metadata';
import { Sep24Service } from './sep24.service';
import { IDENTITY_REFUSED_SENTENCE } from './interactive-sentence';
import { IDENTITY_TRY_AGAIN_SENTENCE } from '../kyc/sep12.service';

function harness(kycRow: any, refusedAnywhere: any) {
  const prisma = {
    sep24Transaction: {
      findUnique: jest.fn(async () => ({
        id: 'tx-1',
        stellarAccount: 'GABC',
        personId: 'person-1',
        orderId: null,
        startedAt: new Date(),
        flow: 'TOP_UP',
        order: null,
      })),
      updateMany: jest.fn(async () => ({ count: 0 })),
    },
    kycVerification: {
      findUnique: jest.fn(async () => kycRow),
      findFirst: jest.fn(async (args: any) => (args.where.status === 'REJECTED' ? refusedAnywhere : null)),
    },
    order: { updateMany: jest.fn(async () => ({ count: 1 })) },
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
  const svc = new Sep24Service(prisma, cfg, {} as any, {} as any, {} as any, people, {} as any, {} as any, { isConfigured: false } as any);
  return { svc, cfg };
}

describe('the refusal page composes its sentence and never copies an internal marker from a wallet row', () => {
  it('says only that the identity was refused when the person is refused under another wallet whose reason was erased, while this wallet carries the unreadable marker', async () => {
    const { svc, cfg } = harness(
      { status: 'NEEDS_INFO', rejectionReason: 'the screening could not be read', screenedAt: null, deliveredAt: new Date() },
      { rejectionReason: null },
    );
    const { mintInteractiveToken } = await import('./interactive-token');
    const html = await svc.renderInteractive('tx-1', mintInteractiveToken(cfg, 'tx-1', 'GABC'));
    expect(html).toContain('Verification refused');
    expect(html).toContain(IDENTITY_REFUSED_SENTENCE);
    expect(html).not.toContain('This identity was refused.');
    expect(html).not.toContain('the screening could not be read');
  });

  it('never shows the refusal reason the refused row itself carries, only the fixed sentence', async () => {
    const { svc, cfg } = harness(
      { status: 'REJECTED', rejectionReason: 'sanctions or watchlist match', screenedAt: null, deliveredAt: new Date() },
      { rejectionReason: 'sanctions or watchlist match' },
    );
    const { mintInteractiveToken } = await import('./interactive-token');
    const html = await svc.renderInteractive('tx-1', mintInteractiveToken(cfg, 'tx-1', 'GABC'));
    expect(html).toContain(IDENTITY_REFUSED_SENTENCE);
    expect(html).not.toContain('sanctions');
  });

  it('never shows the reason a refused wallet row carries, whether or not the sibling refusal has had its reason erased', async () => {
    const { svc, cfg } = harness(
      { status: 'REJECTED', rejectionReason: 'sanctions or watchlist match', screenedAt: null, deliveredAt: new Date() },
      { rejectionReason: null },
    );
    const { mintInteractiveToken } = await import('./interactive-token');
    const html = await svc.renderInteractive('tx-1', mintInteractiveToken(cfg, 'tx-1', 'GABC'));
    expect(html).toContain(IDENTITY_REFUSED_SENTENCE);
    expect(html).not.toContain('sanctions');
  });

  it('says the try-again sentence above the form for a check that does not count, whatever the stored cause', async () => {
    const { svc, cfg } = harness(
      { status: 'NEEDS_INFO', rejectionReason: 'the required screening could not be carried out', screenedAt: null, deliveredAt: new Date() },
      null,
    );
    const { mintInteractiveToken } = await import('./interactive-token');
    const html = await svc.renderInteractive('tx-1', mintInteractiveToken(cfg, 'tx-1', 'GABC'));
    expect(html).toContain(IDENTITY_TRY_AGAIN_SENTENCE);
    expect(html).toContain(
      'Your last identity check does not count at the moment. Send your details again to start a new one. ' +
        'Enter your name the way it is on the document. Do the face check in good light, with nothing covering your face.',
    );
    expect(html).not.toContain('screening');
  });

  it('says no try-again sentence for a row no delivery has touched', async () => {
    const { svc, cfg } = harness({ status: 'NEEDS_INFO', rejectionReason: null, screenedAt: null, deliveredAt: null }, null);
    const { mintInteractiveToken } = await import('./interactive-token');
    const html = await svc.renderInteractive('tx-1', mintInteractiveToken(cfg, 'tx-1', 'GABC'));
    expect(html).not.toContain(IDENTITY_TRY_AGAIN_SENTENCE);
  });
});
