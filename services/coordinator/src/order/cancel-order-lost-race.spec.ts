import { OrderService } from './order.service';
import { makeUserReputationStub, onChainTradeFor, orderStatusFor, orderTxFor, verifiedCustomerStub } from './test-helpers';

const USER = 'GUSER';
const NOW = Math.floor(Date.now() / 1000);

function makeSvc(chainStatus: 'FUNDED' | 'DISPUTED') {
  let current: any = {
    id: 'order-1',
    tradeId: 'a'.repeat(64),
    contractId: 'CESCROW',
    userAddress: USER,
    personId: 'person-test',
    flow: 'TOP_UP',
    status: 'MATCHED',
    fiatCurrency: 'IDR',
    usdcAmount: 10_000_000_000n,
    fiatAmount: 163_000_000n,
    platformFeeBps: 30,
    lpFeeBps: 120,
    platformWallet: 'GPLATFORM',
    lpWallet: 'GLP',
    lpId: 'lp-1',
    payDeadline: BigInt(NOW + 1800),
    confirmDeadline: BigInt(NOW + 3600),
    disputeDeadline: BigInt(NOW + 7200),
    lp: { id: 'lp-1', stellarAddress: 'GLP' },
  };
  const original = current;
  const prisma = {
    $transaction: jest.fn(async (fn: any) => fn(prisma)),
    kycVerification: verifiedCustomerStub(),
    lp: { findUnique: jest.fn().mockResolvedValue({ status: 'APPROVED', personId: null }) },
    order: {
      findUnique: jest.fn().mockImplementation(async () => current),
      updateMany: jest.fn().mockImplementation(async ({ where, data }: any) => {
        const want = where.status;
        const hit = Array.isArray(want?.in) ? want.in.includes(current.status) : want === current.status;
        if (!hit) return { count: 0 };
        current = { ...current, ...data };
        return { count: 1 };
      }),
    },
  } as any;
  const stellar = {
    getTradeStatusStrict: jest.fn().mockImplementation(async () => {
      current = { ...current, status: 'AWAITING_ONCHAIN' };
      return onChainTradeFor(original, chainStatus);
    }),
  } as any;
  const cfg = { platformWallet: 'GPLATFORM', escrowContractId: 'CESCROW' } as any;
  const notifications = { notifyOrderStatus: jest.fn().mockResolvedValue(undefined), emitOrderStatus: jest.fn() } as any;
  const svc = new OrderService(
    prisma, stellar, { pickLp: jest.fn() } as any, cfg, { getEnabled: jest.fn() } as any, notifications,
    {} as any, makeUserReputationStub(), orderStatusFor(prisma, stellar, cfg), orderTxFor(prisma, stellar, cfg),
  );
  return { svc, prisma, notifications, state: () => current };
}

describe('cancelOrder when its chain-status write loses a race (row 748, part 1)', () => {
  it.each(['FUNDED', 'DISPUTED'] as const)(
    'answers 409 and cancels nothing when the chain says %s and the write matched no row, even though the row now reads as cancellable',
    async (chainStatus) => {
      const { svc, prisma, state } = makeSvc(chainStatus);

      await expect(svc.cancelOrder('order-1', USER)).rejects.toThrow('cannot cancel order at this stage');

      expect(prisma.order.updateMany).toHaveBeenCalledTimes(1);
      expect(state().status).toBe('AWAITING_ONCHAIN');
    },
  );
});
