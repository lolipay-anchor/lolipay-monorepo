import { AdminService } from './admin.service';
import { unfundedSignerRead } from '../sep10/horizon.fake';

const RESOLVER = 'GRESOLVER';
const caller = { role: 'resolver', address: RESOLVER };

function build(opts: { order?: any; live?: string | Error } = {}) {
  const prisma = {
    order: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(opts.order ?? null),
      count: jest.fn().mockResolvedValue(0),
    },
    config: { findUnique: jest.fn().mockResolvedValue({ dailyLimitByTier: null }) },
  } as any;
  const live = opts.live ?? RESOLVER;
  const stellar = {
    readEscrowResolver: live instanceof Error ? jest.fn().mockRejectedValue(live) : jest.fn().mockResolvedValue(live),
    getAccountFirstTxAt: jest.fn().mockResolvedValue(null),
  } as any;
  const reputation = {
    personIdFor: jest.fn(),
    getReputation: jest.fn().mockResolvedValue({ tier: 'BRONZE', completedTrades: 0, disputesLost: 0, completionRate: null }),
    dailyLimitBaseUnits: jest.fn().mockReturnValue(1n),
  } as any;
  const svc = new AdminService(
    prisma,
    stellar,
    { escrowContractId: 'CCURRENT', stakingContractId: 'CSTAKING' } as any,
    {} as any,
    reputation,
    {} as any,
    { notifyOrderStatus: jest.fn() } as any,
    unfundedSignerRead(),
  );
  return { svc, prisma, stellar };
}

describe('the order list for a resolver', () => {
  it('asks only for disputed orders on the current escrow, and keeps the status filter beside that', async () => {
    const { svc, prisma, stellar } = build();
    await svc.listOrders('RELEASED' as any, { take: 5, skip: 0 }, caller);
    expect(stellar.readEscrowResolver).toHaveBeenCalledWith('CCURRENT');
    expect(prisma.order.findMany.mock.calls[0][0].where).toEqual({
      status: 'RELEASED',
      disputeAt: { not: null },
      contractId: 'CCURRENT',
    });
  });

  it('does not filter on DISPUTED when no status is asked for, so a settled disputed order stays listed', async () => {
    const { svc, prisma } = build();
    await svc.listOrders(undefined, { take: 5, skip: 0 }, caller);
    expect(prisma.order.findMany.mock.calls[0][0].where).toEqual({
      disputeAt: { not: null },
      contractId: 'CCURRENT',
    });
  });

  it('is refused for a login the chain does not name, and when the chain cannot be read', async () => {
    const stale = build({ live: 'GNEW' });
    await expect(stale.svc.listOrders(undefined, { take: 5, skip: 0 }, caller)).rejects.toThrow(/not the resolver/);
    expect(stale.prisma.order.findMany).not.toHaveBeenCalled();
    const blind = build({ live: new Error('down') });
    await expect(blind.svc.listOrders(undefined, { take: 5, skip: 0 }, caller)).rejects.toThrow(/cannot read/);
    expect(blind.prisma.order.findMany).not.toHaveBeenCalled();
  });

  it('leaves the admin\'s list exactly as it was', async () => {
    const { svc, prisma, stellar } = build();
    await svc.listOrders('FUNDED' as any, { take: 5, skip: 0 }, { role: 'admin', address: 'GADMIN' });
    await svc.listOrders(undefined, { take: 5, skip: 0 });
    expect(prisma.order.findMany.mock.calls[0][0].where).toEqual({ status: 'FUNDED' });
    expect(prisma.order.findMany.mock.calls[1][0].where).toEqual({});
    expect(stellar.readEscrowResolver).not.toHaveBeenCalled();
  });
});

describe('the risk view for a resolver', () => {
  const order = { id: 'o1', userAddress: 'GUSER', lpId: null, lp: null, usdcAmount: 1n, contractId: 'COLD', disputeAt: new Date() };

  it('is served for a disputed order when the order\'s own escrow names the caller', async () => {
    const { svc, stellar } = build({ order });
    await expect(svc.getOrderRisk('o1', caller)).resolves.toBeDefined();
    expect(stellar.readEscrowResolver).toHaveBeenCalledWith('COLD');
  });

  it('is refused for an order with no dispute seen on chain, and for an old escrow the new resolver does not own', async () => {
    await expect(build({ order: { ...order, disputeAt: null } }).svc.getOrderRisk('o1', caller)).rejects.toThrow(/dispute/);
    await expect(build({ order, live: 'GOLD' }).svc.getOrderRisk('o1', caller)).rejects.toThrow(/not the resolver/);
  });

  it('serves the admin with no chain read', async () => {
    const { svc, stellar } = build({ order: { ...order, disputeAt: null } });
    await expect(svc.getOrderRisk('o1', { role: 'admin', address: 'GADMIN' })).resolves.toBeDefined();
    expect(stellar.readEscrowResolver).not.toHaveBeenCalled();
  });
});

describe('the escrow id the console is given', () => {
  it('is the current escrow and not the staking contract', () => {
    const { svc } = build();
    expect(svc.currentEscrowId()).toBe('CCURRENT');
    expect(svc.currentEscrowId()).not.toBe('CSTAKING');
  });
});
