import { HttpException } from '@nestjs/common';
import { OrderService } from './order.service';
import { FakeObjectStorage } from '../storage/object-storage.fake';
import { makeUserReputationStub, onChainTradeFor, orderProofFor, orderStatusFor, orderTxFor, verifiedCustomerStub } from './test-helpers';

const USER = 'GUSER';
const NOW = Math.floor(Date.now() / 1000);
const DAY = 86_400;
const ORDER_CONTRACT = 'COLDESCROW';
const CURRENT_CONTRACT = 'CNEWESCROW';
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16, 0)]);
const jpgFile = () => ({ buffer: JPG, mimetype: 'image/jpeg', size: JPG.length });

function settledRow(overrides: Record<string, any> = {}): any {
  return {
    id: 'order-1',
    tradeId: 'b'.repeat(64),
    contractId: ORDER_CONTRACT,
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
    adminAudit: { create: jest.fn().mockResolvedValue({}) },
    $transaction: jest.fn(),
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
  prisma.$transaction.mockImplementation((fn: any) => fn(prisma));
  const stellar = {
    getTradeStatus: jest.fn().mockImplementation(chain),
    getTradeStatusStrict: jest.fn().mockImplementation((contractId: string) => (contractId === ORDER_CONTRACT ? chain() : Promise.resolve(null))),
    buildRaiseDisputeTx: jest.fn().mockResolvedValue({ xdr: 'raise-xdr', networkPassphrase: 'np' }),
  } as any;
  const cfg = { platformWallet: 'GPLATFORM', escrowContractId: CURRENT_CONTRACT } as any;
  const storage = new FakeObjectStorage();
  const svc = new OrderService(
    prisma, stellar, { pickLp: jest.fn() } as any, cfg, { getEnabled: jest.fn() } as any,
    { notifyOrderStatus: jest.fn().mockResolvedValue(undefined) } as any, storage as any, makeUserReputationStub(),
    orderStatusFor(prisma, stellar, cfg), orderTxFor(prisma, stellar, cfg),
  );
  jest.spyOn(svc as any, 'getConfig').mockResolvedValue({ postSettleDisputeWindowSecs: windowSecs });
  const tx = orderTxFor(prisma, stellar, cfg);
  const proof = orderProofFor(prisma, stellar, cfg, storage);
  return { svc, tx, proof, prisma, stellar, row: () => current };
}

const chainWith = (row: any, postSettleDeadline: bigint | undefined) => async () =>
  onChainTradeFor(row, row.status, { settledAt: NOW - 4900, postSettleDeadline });

const CALLERS: Array<[string, (h: ReturnType<typeof make>, who: string) => Promise<unknown>, (r: any, who: string) => void]> = [
  ['buildRaiseDisputeTx', (h, who) => h.tx.buildRaiseDisputeTx('order-1', who), (r) => expect(r.xdr).toBe('raise-xdr')],
  ['postDispute', (h, who) => h.svc.postDispute('order-1', who, 'USDC_NOT_RELEASED', 'not received', undefined), (r) => expect(r.dispute_tx.xdr).toBe('raise-xdr')],
  ['uploadDisputeEvidence', (h, who) => h.proof.uploadDisputeEvidence('order-1', who, jpgFile() as any), (r, who) => expect(r.evidence_url).toMatch(new RegExp(`^evidence/order-1-${who === USER ? 'user' : 'lp'}-`))],
];

describe.each(['RELEASED', 'REFUNDED'])('a %s row with no stored dispute deadline is repaired from the chain before a dispute is refused (row 813)', (status) => {
  const base = () => settledRow({ status });
  const who = status === 'RELEASED' ? 'GLP' : USER;

  it.each(CALLERS)('%s: the chain says the window is still open past our old hour, so the row is repaired from the order contract and the dispute goes on', async (_n, run, check) => {
    const row = base();
    const h = make(row, chainWith(row, BigInt(NOW - 4900 + DAY)));
    check(await run(h, who), who);
    expect(h.row().postSettleDeadline).toBe(BigInt(NOW - 4900 + DAY));
    expect(h.stellar.getTradeStatusStrict).toHaveBeenCalledWith(ORDER_CONTRACT, row.tradeId);
    expect(h.stellar.getTradeStatusStrict).not.toHaveBeenCalledWith(CURRENT_CONTRACT, expect.anything());
    expect(h.prisma.order.updateMany).toHaveBeenCalledWith({ where: { id: 'order-1', postSettleDeadline: null }, data: { postSettleDeadline: BigInt(NOW - 4900 + DAY) } });
  });

  it.each(CALLERS)('%s: the chain says the window really closed, so the answer is that the dispute cannot be opened', async (_n, run) => {
    const row = base();
    await expect(run(make(row, chainWith(row, BigInt(NOW - 60))), who)).rejects.toThrow(/cannot be opened on this order now|can only be uploaded while/);
  });

  it.each([
    ['the chain cannot be read', async () => { throw new Error('rpc down'); }],
    ['the chain answers nothing', async () => null],
    ['the chain answers no deadline', async () => onChainTradeFor(base(), status, { settledAt: NOW - 4900, postSettleDeadline: undefined })],
    ['the chain answers a deadline of 0', async () => onChainTradeFor(base(), status, { settledAt: NOW - 4900, postSettleDeadline: 0n })],
  ])('%s: every caller says it could not check, with the case number, never that the window is closed', async (_l, chain) => {
    const h = make(base(), chain);
    for (const [, run] of CALLERS) {
      const err: any = await run(h, who).catch((e) => e);
      expect(err).toBeInstanceOf(HttpException);
      expect(err.getStatus()).toBe(503);
      expect(String(err.message)).toMatch(/We could not check if a dispute can still be opened on this order, so none was opened and nothing was signed/);
      expect(String(err.message)).toContain('name case #RDER-1.');
      expect(String(err.message)).not.toMatch(/cannot be opened/);
    }
    expect(h.prisma.order.updateMany).not.toHaveBeenCalled();
  });

  it('settled 25 hours ago with no deadline: 409 and no chain call', async () => {
    const row = settledRow({ status, settledAt: new Date((NOW - 25 * 3600) * 1000) });
    const h = make(row, chainWith(row, BigInt(NOW + 1000)));
    await expect(h.tx.buildRaiseDisputeTx('order-1', who)).rejects.toThrow('A dispute cannot be opened on this order now');
    expect(h.stellar.getTradeStatusStrict).not.toHaveBeenCalled();
  });

  it('settled 23 hours ago and the contract has no field: 503, not 409', async () => {
    const row = settledRow({ status, settledAt: new Date((NOW - 23 * 3600) * 1000) });
    const h = make(row, async () => onChainTradeFor(row, status, { settledAt: NOW - 23 * 3600, postSettleDeadline: undefined }));
    const err: any = await h.tx.buildRaiseDisputeTx('order-1', who).catch((e) => e);
    expect(err.getStatus()).toBe(503);
  });

  it('a row that already has its deadline is read from the chain twice, before and after the build, for the holder check, and not a third time to repair the deadline', async () => {
    const row = settledRow({ status, postSettleDeadline: BigInt(NOW + 1000) });
    const h = make(row, chainWith(row, BigInt(NOW + 1000)));
    await h.tx.buildRaiseDisputeTx('order-1', who);
    expect(h.stellar.getTradeStatusStrict).toHaveBeenCalledTimes(2);
  });

  it('our own setting never closes it: a stored deadline later than settledAt plus our setting still allows a dispute', async () => {
    const row = settledRow({ status, postSettleDeadline: BigInt(NOW + DAY - 4900) });
    const res = await make(row, chainWith(row, BigInt(NOW + DAY - 4900)), 60).tx.buildRaiseDisputeTx('order-1', who);
    expect(res.xdr).toBe('raise-xdr');
  });
});
