import { OrderService } from './order.service';
import { makeUserReputationStub, orderStatusFor, orderTxFor } from './test-helpers';
import { FakeObjectStorage } from '../storage/object-storage.fake';

describe('getOrder serves whether the provider app checked in only while the order is open', () => {
  const USER = 'GUSER';
  const LP = 'GLP';
  const NOW = Date.now();

  function make(status: string, lpId: string, onChain?: { status: string }) {
    const order: any = {
      id: 'order-1',
      tradeId: 'a'.repeat(64),
      contractId: 'CTEST',
      userAddress: USER,
      flow: 'WITHDRAW',
      status,
      fiatCurrency: 'IDR',
      usdcAmount: BigInt('100000000'),
      fiatAmount: BigInt('1600000'),
      rateSnapshot: '16000',
      platformFeeBps: 30,
      lpFeeBps: 120,
      platformWallet: 'GPLATFORM',
      lpWallet: LP,
      lpId,
      lp: {
        stellarAddress: LP,
        status: 'APPROVED',
        online: true,
        approvedAt: new Date(),
        createdAt: new Date(),
        lastHeartbeatAt: new Date(NOW - 10_000),
      },
      settledAt: null,
      disputeBy: null,
      resolution: null,
      payDeadline: BigInt(Math.floor(NOW / 1000) + 1800),
      confirmDeadline: BigInt(Math.floor(NOW / 1000) + 3600),
      disputeDeadline: BigInt(Math.floor(NOW / 1000) + 7200),
      rail: 'BANK',
      expiresAt: new Date(),
      createdAt: new Date(),
    };
    const prisma = {
      order: {
        findUnique: jest.fn().mockResolvedValueOnce(order).mockResolvedValue(onChain ? { ...order, status: onChain.status } : order),
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
        updateMany: jest.fn().mockResolvedValue({ count: onChain ? 1 : 0 }),
      },
      config: { upsert: jest.fn().mockResolvedValue({ postSettleDisputeWindowSecs: 3600, requireProof: false }) },
      lp: { findUnique: jest.fn() },
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
    } as any;
    const stellar = { getTradeStatus: jest.fn().mockResolvedValue(onChain ?? null), getTradeStatusStrict: jest.fn().mockResolvedValue(null) } as any;
    const cfg = { platformWallet: 'GPLATFORM', escrowContractId: 'CENV', adminAddresses: [] } as any;
    return new OrderService(
      prisma, stellar, { pickLp: jest.fn() } as any, cfg, {} as any, { notifyOrderStatus: jest.fn(), emitOrderStatus: jest.fn() } as any,
      new FakeObjectStorage() as any, makeUserReputationStub(),
      orderStatusFor(prisma, stellar, cfg), orderTxFor(prisma, stellar, cfg),
    );
  }

  it.each(['CREATED', 'MATCHED', 'AWAITING_ONCHAIN', 'FUNDED', 'FIAT_PAID', 'DISPUTED'])('%s: here_now is present', async (status) => {
    const result = await make(status, `lp-open-${status}`).getOrder('order-1', USER);
    expect(result.lp_reputation.here_now).toBe(true);
  });

  it.each(['RELEASED', 'REFUNDED', 'EXPIRED', 'CANCELLED'])('%s: the key is missing and the counts stay', async (status) => {
    const result = await make(status, `lp-done-${status}`).getOrder('order-1', USER);
    expect(result.lp_reputation).not.toHaveProperty('here_now');
    expect(result.lp_reputation.completed_trades).toBe(0);
  });

  it('FIAT_PAID in the database and RELEASED on chain: the status read after the refresh decides, so the key is missing', async () => {
    const svc = make('FIAT_PAID', 'lp-chain', { status: 'RELEASED' });
    const result = await svc.getOrder('order-1', USER);
    expect(result.status).toBe('RELEASED');
    expect(result.lp_reputation).not.toHaveProperty('here_now');
  })

  it('removing the key on a finished order does not remove it from the cached answer of an open one', async () => {
    const svc = make('RELEASED', 'lp-shared');
    await svc.getOrder('order-1', USER);
    const again = await svc.getLpReputation('lp-shared', { online: true, approvedAt: new Date(), createdAt: new Date(), lastHeartbeatAt: new Date(NOW - 10_000) });
    expect(again.here_now).toBe(true);
  });
});
