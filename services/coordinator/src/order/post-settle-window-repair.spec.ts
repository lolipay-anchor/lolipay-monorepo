import { HttpException } from '@nestjs/common';
import { OrderService } from './order.service';
import { makeUserReputationStub, onChainTradeFor, orderProofFor, orderStatusFor, orderTxFor, verifiedCustomerStub } from './test-helpers';

const USER = 'GUSER';
const NOW = Math.floor(Date.now() / 1000);
const DAY = 86_400;

function settledRow(overrides: Record<string, any> = {}): any {
  return {
    id: 'order-1',
    tradeId: 'b'.repeat(64),
    contractId: 'CESCROW',
    userAddress: USER,
    personId: 'person-test',
    flow: 'TOP_UP',
    status: 'RELEASED',
    fiatCurrency: 'IDR',
    usdcAmount: 10_000_000_000n,
    fiatAmount: 163_000_000n,
    platformFeeBps: 30,
    lpFeeBps: 120,
    platformWallet: 'GPLATFORM',
    lpWallet: 'GLP',
    lpId: 'lp-1',
    payDeadline: BigInt(NOW - 9000),
    confirmDeadline: BigInt(NOW - 8000),
    disputeDeadline: BigInt(NOW - 7000),
    settledAt: new Date((NOW - 4900) * 1000),
    postSettleDeadline: null,
    disputeAt: null,
    lp: { id: 'lp-1', stellarAddress: 'GLP' },
    ...overrides,
  };
}

function make(row: any, chain: () => Promise<any>, windowSecs = 3600) {
  let current = row;
  const prisma = {
    kycVerification: verifiedCustomerStub(),
    lp: { findUnique: jest.fn().mockResolvedValue({ status: 'APPROVED', personId: null }) },
    config: { upsert: jest.fn().mockResolvedValue({ id: 1, postSettleDisputeWindowSecs: windowSecs, platformWallet: 'GPLATFORM', updatedAt: new Date() }) },
    order: {
      findUnique: jest.fn().mockImplementation(async () => current),
      updateMany: jest.fn().mockImplementation(async ({ where, data }: any) => {
        if (where.postSettleDeadline === null && current.postSettleDeadline !== null) return { count: 0 };
        current = { ...current, ...data };
        return { count: 1 };
      }),
    },
  } as any;
  const stellar = {
    getTradeStatus: jest.fn().mockImplementation(chain),
    getTradeStatusStrict: jest.fn().mockImplementation(chain),
    buildRaiseDisputeTx: jest.fn().mockResolvedValue({ xdr: 'raise-xdr', networkPassphrase: 'np' }),
  } as any;
  const cfg = { platformWallet: 'GPLATFORM', escrowContractId: 'CESCROW' } as any;
  const svc = new OrderService(
    prisma, stellar, { pickLp: jest.fn() } as any, cfg, { getEnabled: jest.fn() } as any,
    { notifyOrderStatus: jest.fn().mockResolvedValue(undefined) } as any, {} as any, makeUserReputationStub(),
    orderStatusFor(prisma, stellar, cfg), orderTxFor(prisma, stellar, cfg),
  );
  jest.spyOn(svc as any, 'getConfig').mockResolvedValue({ postSettleDisputeWindowSecs: windowSecs });
  const tx = orderTxFor(prisma, stellar, cfg);
  const proof = orderProofFor(prisma, stellar, cfg, {} as any);
  return { svc, tx, proof, prisma, stellar, row: () => current };
}

const chainWith = (row: any, postSettleDeadline: bigint | undefined) => async () =>
  onChainTradeFor(row, 'RELEASED', { settledAt: NOW - 4900, postSettleDeadline });

describe('a settled row with no stored dispute deadline is repaired from the chain before a dispute is refused (row 813, G1)', () => {
  it('the chain says the window is still open after our one hour: the row is repaired and the dispute goes on', async () => {
    const row = settledRow();
    const { tx, prisma, row: current } = make(row, chainWith(row, BigInt(NOW - 4900 + DAY)));
    const res = await tx.buildRaiseDisputeTx('order-1', USER);
    expect(res.xdr).toBe('raise-xdr');
    expect(current().postSettleDeadline).toBe(BigInt(NOW - 4900 + DAY));
    expect(prisma.order.updateMany.mock.calls.some((c: any) => c[0].where.postSettleDeadline === null)).toBe(true);
  });

  it('the chain says the window really closed: the answer is that the dispute cannot be opened', async () => {
    const row = settledRow();
    const { tx } = make(row, chainWith(row, BigInt(NOW - 60)));
    await expect(tx.buildRaiseDisputeTx('order-1', USER)).rejects.toThrow('A dispute cannot be opened on this order now');
  });

  it.each([
    ['the chain cannot be read', async () => { throw new Error('rpc down'); }],
    ['the chain answers nothing', async () => null],
    ['the chain answers no deadline', async () => onChainTradeFor(settledRow(), 'RELEASED', { settledAt: NOW - 4900, postSettleDeadline: undefined })],
    ['the chain answers a deadline of 0', async () => onChainTradeFor(settledRow(), 'RELEASED', { settledAt: NOW - 4900, postSettleDeadline: 0n })],
  ])('%s: the answer says it could not be checked, never that the window is closed', async (_l, chain) => {
    const { svc, tx, proof, prisma } = make(settledRow(), chain);
    for (const run of [
      () => svc.postDispute('order-1', USER, 'USDC_NOT_RELEASED', 'x', undefined),
      () => tx.buildRaiseDisputeTx('order-1', USER),
      () => proof.uploadDisputeEvidence('order-1', USER, undefined),
    ]) {
      const err: any = await run().catch((e) => e);
      expect(err).toBeInstanceOf(HttpException);
      expect(err.getStatus()).toBe(503);
      expect(String(err.message)).toMatch(/could not be checked/);
      expect(String(err.message)).not.toMatch(/cannot be opened/);
    }
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
  });

  it('a row that already has its deadline is not read from the chain again', async () => {
    const row = settledRow({ postSettleDeadline: BigInt(NOW + 1000) });
    const chain = jest.fn().mockResolvedValue(null);
    const { tx, stellar } = make(row, chain);
    await tx.buildRaiseDisputeTx('order-1', USER);
    expect(stellar.getTradeStatusStrict).not.toHaveBeenCalled();
  });

  it('our own window is never what closes it: stored deadline later than settledAt plus our setting still allows a dispute', async () => {
    const row = settledRow({ postSettleDeadline: BigInt(NOW + DAY - 4900) });
    const { tx } = make(row, async () => null, 60);
    const res = await tx.buildRaiseDisputeTx('order-1', USER);
    expect(res.xdr).toBe('raise-xdr');
  });
});
