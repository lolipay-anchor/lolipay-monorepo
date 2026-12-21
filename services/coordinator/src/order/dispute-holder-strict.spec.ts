import { ConflictException } from '@nestjs/common';
import { OrderService } from './order.service';
import { FakeObjectStorage } from '../storage/object-storage.fake';
import { makeUserReputationStub, onChainTradeFor, orderStatusFor, orderTxFor, verifiedCustomerStub } from './test-helpers';
import { DISPUTE_HOLDER } from './dispute-statement.sentences';

const USER = 'GUSER';
const LP = 'GLP';
const NOW = Math.floor(Date.now() / 1000);

function row(overrides: Record<string, any> = {}): any {
  return {
    id: 'order-1',
    tradeId: 'b'.repeat(64),
    contractId: 'CESCROW',
    userAddress: USER,
    personId: 'person-test',
    flow: 'TOP_UP',
    status: 'FIAT_PAID',
    fiatCurrency: 'IDR',
    usdcAmount: 10_000_000_000n,
    fiatAmount: 163_000_000n,
    platformFeeBps: 30,
    lpFeeBps: 120,
    platformWallet: 'GPLATFORM',
    lpWallet: LP,
    lpId: 'lp-1',
    payDeadline: BigInt(NOW - 9000),
    confirmDeadline: BigInt(NOW - 8000),
    disputeDeadline: BigInt(NOW - 7000),
    settledAt: null,
    postSettleDeadline: null,
    disputeAt: null,
    lp: { id: 'lp-1', stellarAddress: LP },
    ...overrides,
  };
}

function make(current: any, cached: () => Promise<any>, strict: () => Promise<any>) {
  const prisma = {
    kycVerification: verifiedCustomerStub(),
    lp: { findUnique: jest.fn().mockResolvedValue({ status: 'APPROVED', personId: null }) },
    adminAudit: { create: jest.fn().mockResolvedValue({}) },
    $transaction: jest.fn(),
    config: { upsert: jest.fn().mockResolvedValue({ id: 1, postSettleDisputeWindowSecs: 3600, platformWallet: 'GPLATFORM', updatedAt: new Date() }) },
    order: {
      findUnique: jest.fn().mockImplementation(async () => current),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  } as any;
  prisma.$transaction.mockImplementation((fn: any) => fn(prisma));
  const stellar = {
    getTradeStatus: jest.fn().mockImplementation(cached),
    getTradeStatusStrict: jest.fn().mockImplementation(strict),
    buildRaiseDisputeTx: jest.fn().mockResolvedValue({ xdr: 'raise-xdr', networkPassphrase: 'np' }),
  } as any;
  const cfg = { platformWallet: 'GPLATFORM', escrowContractId: 'CESCROW' } as any;
  const svc = new OrderService(
    prisma, stellar, { pickLp: jest.fn() } as any, cfg, { getEnabled: jest.fn() } as any,
    { notifyOrderStatus: jest.fn().mockResolvedValue(undefined) } as any, new FakeObjectStorage() as any, makeUserReputationStub(),
    orderStatusFor(prisma, stellar, cfg), orderTxFor(prisma, stellar, cfg),
  );
  jest.spyOn(svc as any, 'getConfig').mockResolvedValue({ postSettleDisputeWindowSecs: 3600 });
  return { svc, tx: orderTxFor(prisma, stellar, cfg), stellar, prisma };
}

const settledChain = (order: any, status: 'RELEASED' | 'REFUNDED') => async () =>
  onChainTradeFor(order, status, { settledAt: NOW - 5, postSettleDeadline: BigInt(NOW + 3000) });
const nothing = async () => null;

describe('the holder of the USDC is refused on a status the cached read has not seen yet', () => {
  it.each([
    ['TOP_UP', 'RELEASED', USER],
    ['TOP_UP', 'REFUNDED', LP],
    ['WITHDRAW', 'RELEASED', LP],
    ['WITHDRAW', 'REFUNDED', USER],
  ] as const)('%s settled %s: the holder gets the holder sentence from buildRaiseDisputeTx and postDispute although the database row and the cache still say FIAT_PAID', async (flow, status, holder) => {
    const r = row({ flow });
    const h = make(r, nothing, settledChain(r, status));
    await expect(h.tx.buildRaiseDisputeTx('order-1', holder)).rejects.toThrow(DISPUTE_HOLDER('order-1'));
    await expect(h.svc.postDispute('order-1', holder, 'OTHER', 'note', undefined)).rejects.toThrow(DISPUTE_HOLDER('order-1'));
    expect(h.stellar.buildRaiseDisputeTx).not.toHaveBeenCalled();
    expect(h.prisma.order.updateMany).not.toHaveBeenCalled();
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('the other side is admitted on the same chain answer', async () => {
    const r = row();
    const h = make(r, nothing, settledChain(r, 'RELEASED'));
    expect((await h.tx.buildRaiseDisputeTx('order-1', LP)).xdr).toBe('raise-xdr');
  });

  it('an unreadable chain is a 503 for a party and nothing is built', async () => {
    const r = row();
    const h = make(r, nothing, async () => { throw new Error('rpc down'); });
    const err: any = await h.tx.buildRaiseDisputeTx('order-1', USER).catch((e) => e);
    expect(err.getStatus()).toBe(503);
    expect(err.message).toMatch(/could not check/);
    expect(h.stellar.buildRaiseDisputeTx).not.toHaveBeenCalled();
    const filed: any = await h.svc.postDispute('order-1', USER, 'OTHER', 'note', undefined).catch((e: unknown) => e);
    expect(filed.getStatus()).toBe(503);
    expect(h.prisma.order.updateMany).not.toHaveBeenCalled();
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('a chain with no such trade is a 503 for a party and nothing is built', async () => {
    const r = row();
    const h = make(r, nothing, nothing);
    expect(((await h.tx.buildRaiseDisputeTx('order-1', USER).catch((e) => e)) as any).getStatus()).toBe(503);
    expect(h.stellar.buildRaiseDisputeTx).not.toHaveBeenCalled();
  });

  it('a chain still FIAT_PAID admits the user', async () => {
    const r = row();
    const h = make(r, nothing, async () => onChainTradeFor(r, 'FIAT_PAID'));
    expect((await h.tx.buildRaiseDisputeTx('order-1', USER)).xdr).toBe('raise-xdr');
  });

  it('the holder on a row already settled is refused with the holder sentence before the reason is judged', async () => {
    const r = row({ status: 'RELEASED', settledAt: new Date(), postSettleDeadline: BigInt(NOW + 3000) });
    const h = make(r, settledChain(r, 'RELEASED'), settledChain(r, 'RELEASED'));
    await expect(h.svc.postDispute('order-1', USER, 'NOT_A_REASON', 'note', undefined)).rejects.toThrow(DISPUTE_HOLDER('order-1'));
    expect(h.stellar.buildRaiseDisputeTx).not.toHaveBeenCalled();
  });

  const disputedChain = (order: any) => async () => ({
    ...onChainTradeFor(order, 'RELEASED', { settledAt: NOW - 5, postSettleDeadline: BigInt(NOW + 3000) }),
    status: 'DISPUTED',
    resolverDeadline: BigInt(NOW + 86_000),
  });

  it.each([
    ['TOP_UP', 'RELEASED', USER],
    ['TOP_UP', 'REFUNDED', LP],
    ['WITHDRAW', 'RELEASED', LP],
    ['WITHDRAW', 'REFUNDED', USER],
  ] as const)('%s row %s with the chain already Disputed: the holder gets the holder sentence on the GET route and nothing is built', async (flow, status, holder) => {
    const r = row({ flow, status, settledAt: new Date(), postSettleDeadline: BigInt(NOW + 3000) });
    const h = make(r, disputedChain(r), disputedChain(r));
    await expect(h.tx.buildRaiseDisputeTx('order-1', holder)).rejects.toThrow(DISPUTE_HOLDER('order-1'));
    expect(h.stellar.buildRaiseDisputeTx).not.toHaveBeenCalled();
  });

  it('a row still FIAT_PAID with the chain Disputed: neither side gets a transaction', async () => {
    const r = row();
    const h = make(r, nothing, disputedChain(r));
    const a: any = await h.tx.buildRaiseDisputeTx('order-1', USER).catch((e: unknown) => e);
    const b: any = await h.tx.buildRaiseDisputeTx('order-1', LP).catch((e: unknown) => e);
    expect(a).toBeInstanceOf(ConflictException);
    expect(b).toBeInstanceOf(ConflictException);
    expect(a.message).not.toBe(DISPUTE_HOLDER('order-1'));
    expect(h.stellar.buildRaiseDisputeTx).not.toHaveBeenCalled();
  });

  it('a row still FIAT_PAID with the chain Disputed: both sides get the one cannot-open sentence with the case number', async () => {
    const sentence = 'A dispute cannot be opened on this order now. One may already be open on it, or the time for it may be over. Reload the page to check. If you do not find the order there, write to support@lolipay.app and name case #RDER-1.';
    const r = row();
    const h = make(r, nothing, disputedChain(r));
    await expect(h.tx.buildRaiseDisputeTx('order-1', USER)).rejects.toMatchObject({ message: sentence });
    await expect(h.tx.buildRaiseDisputeTx('order-1', LP)).rejects.toMatchObject({ message: sentence });
  });

  it('the non-holder on a settled row with the chain Disputed is refused, but not with the holder sentence', async () => {
    const r = row({ status: 'RELEASED', settledAt: new Date(), postSettleDeadline: BigInt(NOW + 3000) });
    const h = make(r, disputedChain(r), disputedChain(r));
    const e: any = await h.tx.buildRaiseDisputeTx('order-1', LP).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ConflictException);
    expect(e.message).not.toBe(DISPUTE_HOLDER('order-1'));
  });

  it('settlement landing while the transaction is being built: the holder gets no transaction', async () => {
    const r = row();
    let reads = 0;
    const h = make(r, nothing, async () =>
      reads++ === 0 ? onChainTradeFor(r, 'FIAT_PAID') : onChainTradeFor(r, 'RELEASED', { settledAt: NOW - 1, postSettleDeadline: BigInt(NOW + 3000) }),
    );
    await expect(h.tx.buildRaiseDisputeTx('order-1', USER)).rejects.toThrow(DISPUTE_HOLDER('order-1'));
    expect(h.stellar.buildRaiseDisputeTx).toHaveBeenCalledTimes(1);
  });

  it('a second read that cannot be made after the build is a 503 and no transaction is returned', async () => {
    const r = row();
    let reads = 0;
    const h = make(r, nothing, async () => {
      if (reads++ === 0) return onChainTradeFor(r, 'FIAT_PAID');
      throw new Error('rpc down');
    });
    const err: any = await h.tx.buildRaiseDisputeTx('order-1', USER).catch((e: unknown) => e);
    expect(err.getStatus()).toBe(503);
  });

  it('the read before the build keeps its full retries and the read after the build is one attempt', async () => {
    const r = row();
    const h = make(r, nothing, async () => onChainTradeFor(r, 'FIAT_PAID'));
    await h.tx.buildRaiseDisputeTx('order-1', USER);
    const calls = h.stellar.getTradeStatusStrict.mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0][2]).toBeUndefined();
    expect(calls[1][2]).toEqual({ attempts: 1 });
  });
});
