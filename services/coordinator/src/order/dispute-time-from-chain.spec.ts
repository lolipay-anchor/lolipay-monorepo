import { OrderService } from './order.service';
import { OrderStatusService } from './order-status.service';
import { StellarReadService } from '../stellar/stellar-read.service';
import { RESOLVER_WINDOW_SECS } from '../config/contract-limits';
import { makeUserReputationStub, onChainTradeFor, orderStatusFor, orderTxFor, verifiedCustomerStub } from './test-helpers';

const NOW = Math.floor(Date.now() / 1000);
const RAISED_AT = NOW - 7200;
const RESOLVER_DEADLINE = BigInt(RAISED_AT + RESOLVER_WINDOW_SECS);
const STALE_ROUND_ONE = new Date('2026-01-01T00:00:00.000Z');

function orderRow(overrides: Record<string, any> = {}): any {
  return {
    id: 'order-1',
    tradeId: 'd'.repeat(64),
    contractId: 'CESCROW',
    userAddress: 'GUSER',
    personId: 'person-test',
    flow: 'TOP_UP',
    status: 'FIAT_PAID',
    fiatCurrency: 'IDR',
    usdcAmount: 100_000_000n,
    fiatAmount: 1_600_000n,
    platformFeeBps: 30,
    lpFeeBps: 120,
    platformWallet: 'GPLATFORM',
    lpWallet: 'GLP',
    lpId: 'lp-1',
    payDeadline: BigInt(NOW + 1800),
    confirmDeadline: BigInt(NOW + 3600),
    disputeDeadline: BigInt(NOW + 7200),
    settledAt: null,
    disputeAt: null,
    lp: { id: 'lp-1', stellarAddress: 'GLP' },
    ...overrides,
  };
}

function prismaFor(seed: any) {
  let current = { ...seed };
  const prisma: any = {
    kycVerification: verifiedCustomerStub(),
    $transaction: jest.fn(async (fn: any) => fn(prisma)),
    order: {
      findUnique: jest.fn().mockImplementation(async () => current),
      updateMany: jest.fn().mockImplementation(async ({ where, data }: any) => {
        if (where.status !== undefined && where.status !== current.status) return { count: 0 };
        current = { ...current, ...data };
        return { count: 1 };
      }),
    },
    row: () => current,
  };
  return prisma;
}

describe('a dispute the page or a cancel sees first is dated by the chain, never by the server clock (row 721, 601-jm)', () => {
  it.each([
    ['empty', null],
    ['still holding an earlier round', STALE_ROUND_ONE],
  ])('refreshOrderStatus writes the raise time from the trade when disputeAt is %s', async (_l, existing) => {
    const order = orderRow({ disputeAt: existing });
    const prisma = prismaFor(order);
    const stellar: any = {
      getTradeStatus: jest.fn().mockResolvedValue(onChainTradeFor(order, 'DISPUTED', { resolverDeadline: RESOLVER_DEADLINE })),
    };
    const svc = new OrderStatusService(prisma, stellar, { escrowContractId: 'CESCROW' } as any);

    await svc.refreshOrderStatus('order-1', order);

    expect(prisma.row().status).toBe('DISPUTED');
    expect(prisma.row().disputeAt).toEqual(new Date(RAISED_AT * 1000));
  });

  it('refreshOrderStatus stores settledAt when the chain says DISPUTED after a settlement (601-pd point 4)', async () => {
    const settledAt = NOW - 3600;
    const order = orderRow();
    const prisma = prismaFor(order);
    const stellar: any = {
      getTradeStatus: jest.fn().mockResolvedValue(onChainTradeFor(order, 'DISPUTED', { resolverDeadline: RESOLVER_DEADLINE, settledAt })),
    };
    const svc = new OrderStatusService(prisma, stellar, { escrowContractId: 'CESCROW' } as any);

    await svc.refreshOrderStatus('order-1', order);

    expect(prisma.row().status).toBe('DISPUTED');
    expect(prisma.row().settledAt).toEqual(new Date(settledAt * 1000));
    expect(prisma.row().settledStatus).toBeUndefined();
  });

  it('refreshOrderStatus leaves settledAt empty when the chain says DISPUTED and never settled', async () => {
    const order = orderRow();
    const prisma = prismaFor(order);
    const stellar: any = {
      getTradeStatus: jest.fn().mockResolvedValue(onChainTradeFor(order, 'DISPUTED', { resolverDeadline: RESOLVER_DEADLINE, settledAt: 0 })),
    };
    const svc = new OrderStatusService(prisma, stellar, { escrowContractId: 'CESCROW' } as any);

    await svc.refreshOrderStatus('order-1', order);

    expect(prisma.row().settledAt).toBeNull();
  });

  it('refreshOrderStatus writes no time at all rather than the server clock when the trade carries no resolver deadline', async () => {
    const order = orderRow();
    const prisma = prismaFor(order);
    const stellar: any = { getTradeStatus: jest.fn().mockResolvedValue(onChainTradeFor(order, 'DISPUTED')) };
    const svc = new OrderStatusService(prisma, stellar, { escrowContractId: 'CESCROW' } as any);

    await svc.refreshOrderStatus('order-1', order);

    expect(prisma.row().status).toBe('DISPUTED');
    expect(prisma.row().disputeAt).toBeNull();
  });

  it.each([
    ['empty', null],
    ['still holding an earlier round', STALE_ROUND_ONE],
  ])('cancelOrder writes the raise time from the trade when disputeAt is %s', async (_l, existing) => {
    const order = orderRow({ disputeAt: existing });
    const prisma = prismaFor(order);
    const stellar: any = {
      getTradeStatusStrict: jest.fn().mockResolvedValue(onChainTradeFor(order, 'DISPUTED', { resolverDeadline: RESOLVER_DEADLINE })),
    };
    const cfg = { platformWallet: 'GPLATFORM', escrowContractId: 'CESCROW' } as any;
    const svc = new OrderService(
      prisma, stellar, {} as any, cfg, {} as any, { notifyOrderStatus: jest.fn(), emitOrderStatus: jest.fn() } as any, {} as any,
      makeUserReputationStub(), orderStatusFor(prisma, stellar, cfg), orderTxFor(prisma, stellar, cfg),
    );

    await expect(svc.cancelOrder('order-1', 'GUSER')).rejects.toThrow('cannot cancel order at this stage');

    expect(prisma.row().disputeAt).toEqual(new Date(RAISED_AT * 1000));
  });
});

describe('decodeTradeStatus reads resolver_deadline (row 721)', () => {
  it('returns it as resolverDeadline', async () => {
    const svc: any = new StellarReadService({} as any);
    svc.simulateCall = jest.fn().mockResolvedValue({ status: 4, settled_at: 0, resolver_deadline: 1_790_000_000n });
    const trade = await svc.getTradeStatusStrict('CESCROW', 'd'.repeat(64));
    expect(trade?.resolverDeadline).toBe(1_790_000_000n);
  });
});
