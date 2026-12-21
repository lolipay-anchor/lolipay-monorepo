import { ConflictException, Logger } from '@nestjs/common';
import { OrderService } from './order.service';
import { NO_LOCK_TO_SIGN } from './order-tx.service';
import { makeUserReputationStub, onChainTradeFor, orderStatusFor, orderTxFor, verifiedCustomerStub } from './test-helpers';
import { providerStoodDown } from '../lp/lp-standing';

const NOW = Math.floor(Date.now() / 1000);
const USER = 'GUSER';
const LP_ADDR = 'GLP';
const CONTRACT = 'CESCROW';

type Standing = { status?: string; personId?: string | null; refused?: boolean; absent?: boolean };

function build(orderOver: Partial<any> = {}, standing: Standing = {}, onChain: string | null = 'FUNDED') {
  const order: any = {
    id: 'order-1',
    tradeId: 'a'.repeat(64),
    contractId: CONTRACT,
    userAddress: USER,
    personId: 'person-user',
    flow: 'TOP_UP',
    status: 'MATCHED',
    fiatCurrency: 'IDR',
    usdcAmount: 10_000_000_000n,
    fiatAmount: 163_000_000n,
    platformFeeBps: 30,
    lpFeeBps: 120,
    platformWallet: 'GPLATFORM',
    lpWallet: LP_ADDR,
    lpId: 'lp-1',
    payDeadline: BigInt(NOW + 1800),
    confirmDeadline: BigInt(NOW + 3600),
    disputeDeadline: BigInt(NOW + 7200),
    lp: { id: 'lp-1', stellarAddress: LP_ADDR },
    ...orderOver,
  };
  let current = order;
  const lpRow = standing.absent
    ? null
    : { id: 'lp-1', status: standing.status ?? 'APPROVED', personId: standing.personId === undefined ? 'person-lp' : standing.personId };
  const kyc = verifiedCustomerStub();
  const prisma: any = {
    $transaction: jest.fn(async (fn: any) => fn(prisma)),
    kycVerification: {
      ...kyc,
      findFirst: jest.fn(async ({ where }: any) =>
        where.status === 'REJECTED' && where.personId === 'person-lp' && standing.refused ? { status: 'REJECTED' } : null,
      ),
    },
    order: {
      findUnique: jest.fn(async () => current),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const want = where.status;
        if (want !== undefined && !(Array.isArray(want?.in) ? want.in.includes(current.status) : want === current.status)) return { count: 0 };
        current = { ...current, ...data };
        return { count: 1 };
      }),
      update: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([order]),
    },
    config: { upsert: jest.fn().mockResolvedValue({ postSettleDisputeWindowSecs: 3600, requireProof: true }) },
    lp: { findUnique: jest.fn(async () => lpRow) },
  };
  const trade = onChain ? onChainTradeFor(order, onChain) : null;
  const stellar: any = {
    getTradeStatus: jest.fn(async () => trade),
    getTradeStatusStrict: jest.fn(async () => trade),
    buildCreateTradeTx: jest.fn(async () => ({ xdr: 'XDR', networkPassphrase: 'NP' })),
  };
  const cfg: any = { platformWallet: 'GPLATFORM', escrowContractId: CONTRACT };
  const notifications: any = { writeOrderStatus: jest.fn().mockResolvedValue(undefined) };
  const status = orderStatusFor(prisma, stellar, cfg, undefined, notifications);
  const svc = new OrderService(
    prisma, stellar, { pickLp: jest.fn() } as any, cfg, { getEnabled: jest.fn() } as any, notifications, {} as any,
    makeUserReputationStub(), status, orderTxFor(prisma, stellar, cfg),
  );
  return { svc, status, tx: orderTxFor(prisma, stellar, cfg), prisma, stellar, notifications, order };
}

const writtenStatuses = (prisma: any) => prisma.order.updateMany.mock.calls.map((c: any[]) => c[0].data.status);

describe('a lock that lands after the provider stood down does not bind the order', () => {
  beforeEach(() => jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  describe('refreshOrderStatus', () => {
    it.each([
      ['refused', { refused: true }],
      ['suspended', { status: 'SUSPENDED' }],
      ['revoked', { status: 'REVOKED' }],
    ])('a %s provider: the MATCHED top-up stays MATCHED, nothing is written, nobody is told', async (_n, standing) => {
      const { status, prisma, notifications, order } = build({}, standing as Standing);
      const out = await status.refreshOrderStatus('order-1', order);
      expect(out.status).toBe('MATCHED');
      expect(prisma.order.updateMany).not.toHaveBeenCalled();
      expect(notifications.writeOrderStatus).not.toHaveBeenCalled();
    });

    it('the same for AWAITING_ONCHAIN', async () => {
      const { status, prisma, order } = build({ status: 'AWAITING_ONCHAIN' }, { refused: true });
      await status.refreshOrderStatus('order-1', order);
      expect(prisma.order.updateMany).not.toHaveBeenCalled();
    });

    it('an approved, unrefused provider still reaches FUNDED', async () => {
      const { status, prisma, order } = build();
      await status.refreshOrderStatus('order-1', order);
      expect(writtenStatuses(prisma)).toEqual(['FUNDED']);
    });

    it('an approved provider with no person link is not treated as refused', async () => {
      const { status, prisma, order } = build({}, { personId: null, refused: true });
      await status.refreshOrderStatus('order-1', order);
      expect(writtenStatuses(prisma)).toEqual(['FUNDED']);
    });

    it('a withdrawal still reopens to FUNDED, whatever the provider has become', async () => {
      const { status, prisma, order } = build({ flow: 'WITHDRAW' }, { refused: true, status: 'SUSPENDED' });
      await status.refreshOrderStatus('order-1', order);
      expect(writtenStatuses(prisma)).toEqual(['FUNDED']);
    });

    it.each(['DISPUTED', 'REFUNDED'])('a %s trade of a refused provider still binds, because the money has already moved', async (to) => {
      const { status, prisma, order } = build({}, { refused: true }, to);
      await status.refreshOrderStatus('order-1', order);
      expect(writtenStatuses(prisma)).toEqual([to]);
    });

    it('a trade already past FUNDED is never held back by the provider standing', async () => {
      const { status, prisma, order } = build({ status: 'FUNDED' }, { refused: true }, 'FIAT_PAID');
      await status.refreshOrderStatus('order-1', order);
      expect(writtenStatuses(prisma)).toEqual(['FIAT_PAID']);
    });
  });

  describe('cancelOrder', () => {
    it('cancels instead of promoting when the provider was refused', async () => {
      const { svc, prisma } = build({}, { refused: true });
      await svc.cancelOrder('order-1', USER);
      expect(writtenStatuses(prisma)).toEqual(['CANCELLED']);
    });

    it('promotes, and so refuses to cancel, when the provider is in good standing', async () => {
      const { svc, prisma } = build();
      await expect(svc.cancelOrder('order-1', USER)).rejects.toBeDefined();
      expect(writtenStatuses(prisma)[0]).toBe('FUNDED');
    });
  });

  describe('buildCreateTradeTx', () => {
    it.each(['TOP_UP', 'WITHDRAW'])('%s: refuses to build a lock for a refused provider, with the one sentence', async (flow) => {
      const caller = flow === 'TOP_UP' ? LP_ADDR : USER;
      const { tx, stellar } = build({ flow }, { refused: true }, null);
      const err = await tx.buildCreateTradeTx('order-1', caller).catch((e) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect(err.message).toBe(NO_LOCK_TO_SIGN);
      expect(stellar.buildCreateTradeTx).not.toHaveBeenCalled();
    });

    it('refuses for a suspended provider too', async () => {
      const { tx, stellar } = build({}, { status: 'SUSPENDED' }, null);
      await expect(tx.buildCreateTradeTx('order-1', LP_ADDR)).rejects.toThrow(NO_LOCK_TO_SIGN);
      expect(stellar.buildCreateTradeTx).not.toHaveBeenCalled();
    });

    it('the wrong-status refusal is the same sentence, so it does not reveal the refusal', async () => {
      const { tx } = build({ status: 'CANCELLED' }, {}, null);
      await expect(tx.buildCreateTradeTx('order-1', LP_ADDR)).rejects.toThrow(NO_LOCK_TO_SIGN);
    });

    it('builds for a provider in good standing', async () => {
      const { tx, stellar } = build({}, {}, null);
      await expect(tx.buildCreateTradeTx('order-1', LP_ADDR)).resolves.toEqual({ xdr: 'XDR', networkPassphrase: 'NP' });
      expect(stellar.buildCreateTradeTx).toHaveBeenCalledTimes(1);
    });
  });
});

describe('providerStoodDown', () => {
  const db = (lp: any, refusal: any = null) =>
    ({ lp: { findUnique: jest.fn(async () => lp) }, kycVerification: { findFirst: jest.fn(async () => refusal) } }) as any;

  it('asks for the refusal of the provider’s own person, verbatim', async () => {
    const d = db({ status: 'APPROVED', personId: 'p1' });
    await providerStoodDown(d, 'lp-1');
    expect(d.kycVerification.findFirst).toHaveBeenCalledWith({
      where: { personId: 'p1', status: 'REJECTED' },
      select: { status: true },
    });
  });

  it.each([
    ['unknown provider', null, null, false],
    ['approved, no refusal', { status: 'APPROVED', personId: 'p1' }, null, false],
    ['approved, refused', { status: 'APPROVED', personId: 'p1' }, { status: 'REJECTED' }, true],
    ['approved, no person, a refusal elsewhere', { status: 'APPROVED', personId: null }, { status: 'REJECTED' }, false],
    ['suspended', { status: 'SUSPENDED', personId: 'p1' }, null, true],
    ['pending', { status: 'PENDING', personId: 'p1' }, null, true],
  ])('%s', async (_n, lp, refusal, want) => {
    await expect(providerStoodDown(db(lp, refusal), 'lp-1')).resolves.toBe(want);
  });
});
