import { OrderService } from './order.service';
import { makeUserReputationStub, orderStatusFor, orderTxFor } from './test-helpers';

describe('sending the same filing again', () => {
  const USER = 'GUSER_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  const LP = 'GLP_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
  const now = Math.floor(Date.now() / 1000);

  function build() {
    let current: Record<string, any> = {
      id: 'o1',
      tradeId: 'b'.repeat(64),
      contractId: 'CTEST',
      userAddress: USER,
      lpWallet: LP,
      lpId: 'lp1',
      flow: 'WITHDRAW',
      status: 'FIAT_PAID',
      settledAt: null,
      disputeBy: 'user',
      disputeReason: 'WRONG_AMOUNT',
      disputeNote: 'the same words',
      disputeEvidenceUrl: null,
      disputeAt: null,
      onChainDisputedBy: null,
      resolution: null,
      payDeadline: BigInt(now + 1800),
      confirmDeadline: BigInt(now + 3600),
      disputeDeadline: BigInt(now + 7200),
      rail: 'BANK',
      expiresAt: new Date(),
      createdAt: new Date(),
    };
    const audit = jest.fn().mockResolvedValue({});
    const order = {
      findUnique: jest.fn().mockImplementation(() => Promise.resolve({ ...current, lp: { stellarAddress: LP } })),
      updateMany: jest.fn().mockImplementation(({ where, data }: any) => {
        for (const k of Object.keys(where)) {
          if (k === 'id' || k === 'OR') continue;
          if (current[k] !== where[k]) return Promise.resolve({ count: 0 });
        }
        current = { ...current, ...data };
        return Promise.resolve({ count: 1 });
      }),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    };
    const prisma = {
      order,
      quote: {},
      config: { upsert: jest.fn().mockResolvedValue({ postSettleDisputeWindowSecs: 3600, requireProof: false }) },
      lp: { findUnique: jest.fn() },
      adminAudit: { create: audit },
      $transaction: jest.fn(),
    } as any;
    prisma.$transaction.mockImplementation((fn: any) => fn(prisma));
    const stellar = {
      buildRaiseDisputeTx: jest.fn().mockResolvedValue({ xdr: 'X', networkPassphrase: 'p' }),
      getTradeStatus: jest.fn().mockResolvedValue(null),
      getTradeStatusStrict: jest.fn().mockResolvedValue({ status: 'FIAT_PAID', settledAt: 0 }),
    } as any;
    const cfg = { platformWallet: 'GP', escrowContractId: 'CTEST', escrowContractIdsExtra: [], adminAddresses: [] } as any;
    const markets = { getEnabled: jest.fn().mockResolvedValue({ code: 'IDR', enabled: true }) } as any;
    const notifications = { notifyOrderStatus: jest.fn() } as any;
    const svc = new OrderService(prisma, stellar, { pickLp: jest.fn() } as any, cfg, markets, notifications, {} as any, makeUserReputationStub(), orderStatusFor(prisma, stellar, cfg), orderTxFor(prisma, stellar, cfg));
    return { svc, audit };
  }

  it('writes no replaced-filing audit row when nothing changed', async () => {
    const { svc, audit } = build();
    await svc.postDispute('o1', USER, 'WRONG_AMOUNT', 'the same words', undefined);
    expect(audit).not.toHaveBeenCalled();
  });

  it('writes one when the reason changed, even with no file', async () => {
    const { svc, audit } = build();
    await svc.postDispute('o1', USER, 'PAYMENT_NOT_RECEIVED', 'the same words', undefined);
    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit.mock.calls[0][0].data.action).toBe('order.disputeFilingReplaced');
  });
});
