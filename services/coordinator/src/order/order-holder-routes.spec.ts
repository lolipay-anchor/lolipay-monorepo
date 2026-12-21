import { OrderService } from './order.service';
import { makeUserReputationStub, orderStatusFor, orderTxFor } from './test-helpers';

const USER_ADDR = 'GUSER';
const LP_ADDR = 'GLP';
const PLATFORM = 'GPLATFORM';
const CONTRACT = 'CORDER_SNAPSHOT';
const future = 4_000_000_000n;

function makeOrder(flow: string, status: string): any {
  return {
    id: 'order-1',
    tradeId: 'a'.repeat(64),
    contractId: CONTRACT,
    userAddress: USER_ADDR,
    personId: 'person-test',
    flow,
    status,
    rail: 'BANK',
    fiatCurrency: 'IDR',
    usdcAmount: 100000000n,
    fiatAmount: 1600000n,
    platformFeeBps: 30,
    lpFeeBps: 120,
    platformWallet: PLATFORM,
    lpWallet: LP_ADDR,
    lpId: 'lp-1',
    lp: { id: 'lp-1', stellarAddress: LP_ADDR, status: 'APPROVED' },
    payDeadline: 4_000_000_000n,
    confirmDeadline: 4_000_001_800n,
    disputeDeadline: 4_000_009_000n,
    expiresAt: new Date(3_999_999_400_000),
    createdAt: new Date(),
    settledAt: new Date(),
    postSettleDeadline: future,
  };
}

function build(order: any) {
  const prisma = {
    order: { findUnique: jest.fn().mockResolvedValue(order), findMany: jest.fn().mockResolvedValue([order]) },
    lp: { findUnique: jest.fn().mockResolvedValue(order.lp) },
  } as any;
  const stellar = {} as any;
  const cfg = { platformWallet: PLATFORM, escrowContractId: CONTRACT } as any;
  const status = orderStatusFor(prisma, stellar, cfg);
  jest.spyOn(status, 'refreshOrderStatus').mockResolvedValue(order);
  const svc = new OrderService(
    prisma,
    stellar,
    { pickLp: jest.fn() } as any,
    cfg,
    { getEnabled: jest.fn() } as any,
    { notifyOrderStatus: jest.fn() } as any,
    {} as any,
    makeUserReputationStub(),
    status,
    orderTxFor(prisma, stellar, cfg),
  );
  const s = svc as any;
  s.getConfig = jest.fn().mockResolvedValue({ postSettleDisputeWindowSecs: 3600 });
  s.getLpReputation = jest.fn().mockResolvedValue({});
  s.slashDeadlineFor = jest.fn().mockResolvedValue(null);
  s.providerRefused = jest.fn().mockResolvedValue(false);
  s.providerIsRefused = jest.fn().mockResolvedValue(false);
  s.identityVerified = jest.fn().mockResolvedValue(true);
  return svc;
}

const until = new Date(Number(future) * 1000).toISOString();

describe('every order route withholds post_settle_dispute_until from the USDC holder', () => {
  it('listOrders: a TOP_UP RELEASED order read by its user (the holder) carries null', async () => {
    const svc = build(makeOrder('TOP_UP', 'RELEASED'));
    const rows = await svc.listOrders(USER_ADDR);
    expect(rows).toHaveLength(1);
    expect(rows[0].post_settle_dispute_until).toBeNull();
  });

  it('listLpAssignments: a TOP_UP REFUNDED order read by its LP (the holder) carries null', async () => {
    const svc = build(makeOrder('TOP_UP', 'REFUNDED'));
    const rows = await svc.listLpAssignments(LP_ADDR);
    expect(rows).toHaveLength(1);
    expect(rows[0].order.post_settle_dispute_until).toBeNull();
  });

  it('getOrder: a WITHDRAW REFUNDED order read by its user (the holder) carries null', async () => {
    const svc = build(makeOrder('WITHDRAW', 'REFUNDED'));
    const row = await svc.getOrder('order-1', USER_ADDR);
    expect(row.post_settle_dispute_until).toBeNull();
  });

  it('control: the non-holder still gets the deadline on the same routes', async () => {
    const lpRows = await build(makeOrder('TOP_UP', 'RELEASED')).listLpAssignments(LP_ADDR);
    expect(lpRows[0].order.post_settle_dispute_until).toBe(until);
    const row = await build(makeOrder('WITHDRAW', 'REFUNDED')).getOrder('order-1', LP_ADDR);
    expect(row.post_settle_dispute_until).toBe(until);
  });
});
