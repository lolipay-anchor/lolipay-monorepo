import { OrderService } from './order.service';
import { OrderStatusService } from './order-status.service';
import { NotificationService } from '../notification/notification.service';
import { RESOLVER_WINDOW_SECS } from '../config/contract-limits';
import { makeUserReputationStub, onChainTradeFor, orderTxFor, verifiedCustomerStub } from './test-helpers';

const NOW = Math.floor(Date.now() / 1000);
const SETTLED_AT = NOW - 3600;
const RAISED_AT = NOW - 60;
const RESOLVER_DEADLINE = BigInt(RAISED_AT + RESOLVER_WINDOW_SECS);

function orderRow(): any {
  return {
    id: 'order-abc123',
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
  };
}

function world() {
  let current: any = orderRow();
  const notices: any[] = [];
  const prisma: any = {
    kycVerification: verifiedCustomerStub(),
    notification: {
      createMany: jest.fn(async ({ data }: any) => {
        notices.push(...data);
        return { count: data.length };
      }),
    },
    lp: { findUnique: jest.fn().mockResolvedValue(null) },
    order: {
      findUnique: jest.fn().mockImplementation(async () => current),
      updateMany: jest.fn().mockImplementation(async ({ where, data }: any) => {
        if (where.status !== undefined && where.status !== current.status) return { count: 0 };
        current = { ...current, ...data };
        return { count: 1 };
      }),
    },
  };
  prisma.$transaction = jest.fn(async (fn: any) => fn(prisma));
  const notifications = new NotificationService(
    prisma,
    { enqueue: jest.fn() } as any,
    { lookupPerson: jest.fn().mockResolvedValue(null) } as any,
  );
  const chain = onChainTradeFor(current, 'DISPUTED', { resolverDeadline: RESOLVER_DEADLINE, settledAt: SETTLED_AT });
  const stellar: any = {
    getTradeStatus: jest.fn().mockResolvedValue(chain),
    getTradeStatusStrict: jest.fn().mockResolvedValue(chain),
  };
  const cfg = { platformWallet: 'GPLATFORM', escrowContractId: 'CESCROW' } as any;
  return { prisma, stellar, cfg, notices, notifications, row: () => current };
}

describe('a dispute the page or a cancel records after the settlement was missed', () => {
  it('the page tells both parties the dispute came after the settlement', async () => {
    const w = world();
    const svc = new OrderStatusService(w.prisma, w.stellar, w.cfg, undefined, w.notifications);

    await svc.refreshOrderStatus('order-abc123', orderRow());

    expect(w.notices).toHaveLength(2);
    for (const n of w.notices) {
      expect(n.body).toContain('after it was settled. Opening it moved no USDC');
      expect(n.body).not.toContain('The USDC stays in the escrow');
    }
  });

  it('cancelOrder tells both parties the dispute came after the settlement', async () => {
    const w = world();
    const status = new OrderStatusService(w.prisma, w.stellar, w.cfg, undefined, w.notifications);
    const emitting = Object.assign(Object.create(w.notifications), { emitOrderStatus: jest.fn() });
    const svc = new OrderService(
      w.prisma, w.stellar, {} as any, w.cfg, {} as any, emitting, {} as any,
      makeUserReputationStub(), status, orderTxFor(w.prisma, w.stellar, w.cfg),
    );

    await expect(svc.cancelOrder('order-abc123', 'GUSER')).rejects.toThrow('cannot cancel order at this stage');

    expect(w.notices).toHaveLength(2);
    for (const n of w.notices) {
      expect(n.body).toContain('after it was settled. Opening it moved no USDC');
      expect(n.body).not.toContain('The USDC stays in the escrow');
    }
  });
});
