import { OrderService } from './order.service';
import { OrderStatusService } from './order-status.service';
import { RESOLVER_WINDOW_SECS } from '../config/contract-limits';
import { makeUserReputationStub, onChainTradeFor, orderStatusFor, orderTxFor, verifiedCustomerStub } from './test-helpers';

const NOW = Math.floor(Date.now() / 1000);
const ROUND_ONE = NOW - 20_000;
const ROUND_TWO = NOW - 3_600;
const deadlineOf = (raisedAt: number) => BigInt(raisedAt + RESOLVER_WINDOW_SECS);

function orderRow(overrides: Record<string, any> = {}): any {
  return {
    id: 'order-1',
    tradeId: 'd'.repeat(64),
    contractId: 'CESCROW',
    userAddress: 'GUSER',
    personId: 'person-test',
    flow: 'TOP_UP',
    status: 'DISPUTED',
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
    disputeAt: new Date(ROUND_ONE * 1000),
    lp: { id: 'lp-1', stellarAddress: 'GLP' },
    ...overrides,
  };
}

function prismaFor(live: any) {
  let current = { ...live };
  const prisma: any = {
    kycVerification: verifiedCustomerStub(),
    $transaction: jest.fn(async (fn: any) => fn(prisma)),
    order: {
      findUnique: jest.fn().mockImplementation(async () => current),
      updateMany: jest.fn().mockImplementation(async ({ where, data }: any) => {
        if (where.status !== undefined && where.status !== current.status) return { count: 0 };
        if (where.disputeAt !== undefined) {
          const lte = where.disputeAt.lte;
          if (!(lte instanceof Date) || !current.disputeAt || !(current.disputeAt.getTime() <= lte.getTime())) return { count: 0 };
        }
        current = { ...current, ...data };
        return { count: 1 };
      }),
    },
    row: () => current,
  };
  return prisma;
}

const CASES: Array<[string, (snapshot: any, live: any, resolverDeadline: bigint | undefined) => Promise<void>]> = [
  [
    'refreshOrderStatus',
    async (snapshot, live, resolverDeadline) => {
      const prisma = prismaFor(live);
      const stellar: any = { getTradeStatus: jest.fn().mockResolvedValue(onChainTradeFor(snapshot, 'RELEASED', { resolverDeadline })) };
      await new OrderStatusService(prisma, stellar, { escrowContractId: 'CESCROW' } as any).refreshOrderStatus('order-1', snapshot);
      CASES_LAST.prisma = prisma;
    },
  ],
  [
    'cancelOrder',
    async (snapshot, live, resolverDeadline) => {
      const prisma = prismaFor(live);
      const stellar: any = { getTradeStatusStrict: jest.fn().mockResolvedValue(onChainTradeFor(snapshot, 'RELEASED', { resolverDeadline })) };
      const cfg = { platformWallet: 'GPLATFORM', escrowContractId: 'CESCROW' } as any;
      const svc = new OrderService(
        prisma, stellar, {} as any, cfg, {} as any, { notifyOrderStatus: jest.fn(), emitOrderStatus: jest.fn() } as any, {} as any,
        makeUserReputationStub(), orderStatusFor(prisma, stellar, cfg), orderTxFor(prisma, stellar, cfg),
      );
      await svc.cancelOrder('order-1', 'GUSER').catch(() => undefined);
      CASES_LAST.prisma = prisma;
    },
  ],
];
const CASES_LAST: { prisma: any } = { prisma: null };

describe.each(CASES)('%s does not erase a dispute the chain has not settled in this round (row 721 M1)', (_name, run) => {
  it('a node behind: the chain still shows round one while the row holds round two, so nothing is written', async () => {
    const live = orderRow({ disputeAt: new Date(ROUND_TWO * 1000) });
    await run(live, live, deadlineOf(ROUND_ONE));
    expect(CASES_LAST.prisma.row().status).toBe('DISPUTED');
  });

  it('a slow read: the snapshot was taken before a new raise landed, so the live row wins', async () => {
    const snapshot = orderRow({ status: 'DISPUTED', disputeAt: new Date(ROUND_ONE * 1000) });
    const live = orderRow({ status: 'DISPUTED', disputeAt: new Date(ROUND_TWO * 1000) });
    await run(snapshot, live, deadlineOf(ROUND_ONE));
    expect(CASES_LAST.prisma.row().status).toBe('DISPUTED');
    expect(CASES_LAST.prisma.row().disputeAt).toEqual(new Date(ROUND_TWO * 1000));
  });

  it.each([['undefined', undefined], ['zero', 0n]])('a resolver deadline that is %s writes nothing', async (_l, deadline) => {
    const live = orderRow();
    await run(live, live, deadline as any);
    expect(CASES_LAST.prisma.row().status).toBe('DISPUTED');
    expect(CASES_LAST.prisma.order.updateMany).not.toHaveBeenCalled();
  });

  it('a row with no disputeAt is never settled by the page', async () => {
    const live = orderRow({ disputeAt: null });
    await run(live, live, deadlineOf(ROUND_ONE));
    expect(CASES_LAST.prisma.row().status).toBe('DISPUTED');
  });

  it('a verdict of the same round heals the row (must stay green)', async () => {
    const live = orderRow();
    await run(live, live, deadlineOf(ROUND_ONE));
    expect(CASES_LAST.prisma.row().status).toBe('RELEASED');
    expect(CASES_LAST.prisma.row().settledAt).toBeInstanceOf(Date);
  });
});
