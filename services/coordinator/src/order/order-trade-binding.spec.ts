import { Logger } from '@nestjs/common';
import { OrderService } from './order.service';
import { makeUserReputationStub, onChainTradeFor, orderStatusFor, orderTxFor, verifiedCustomerStub } from './test-helpers';

const fakeStorage = {} as any;

describe('OrderService — an on-chain trade must bind to the order before it counts (X0)', () => {
  const USER_ADDR = 'GUSER';
  const LP_ADDR = 'GLP';
  const ATTACKER = 'GATTACKER';
  const PLATFORM = 'GPLATFORM';
  const CONTRACT = 'CESCROW';
  const FAKE_TRADE_ID = 'a'.repeat(64);

  const NOW_SECS = Math.floor(Date.now() / 1000);

  function makeOrder(overrides: Partial<any> = {}): any {
    return {
      id: 'order-1',
      tradeId: FAKE_TRADE_ID,
      contractId: CONTRACT,
      userAddress: USER_ADDR,
      personId: 'person-test',
      flow: 'TOP_UP',
      status: 'MATCHED',
      fiatCurrency: 'IDR',
      usdcAmount: BigInt('10000000000'),
      fiatAmount: BigInt('163000000'),
      platformFeeBps: 30,
      lpFeeBps: 120,
      platformWallet: PLATFORM,
      lpWallet: LP_ADDR,
      lpId: 'lp-1',
      lpPaymentDetails: 'BCA 1234567890 a/n Provider',
      payDeadline: BigInt(NOW_SECS + 1800),
      confirmDeadline: BigInt(NOW_SECS + 3600),
      disputeDeadline: BigInt(NOW_SECS + 7200),
      lp: { id: 'lp-1', stellarAddress: LP_ADDR, approvedAt: new Date(), createdAt: new Date(), online: true },
      ...overrides,
    };
  }

  function makeSvc(orderOverrides: Partial<any> = {}, stellarOverrides: any = {}) {
    const order = makeOrder(orderOverrides);
    let current: any = order;
    const prisma = {
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
      kycVerification: verifiedCustomerStub(),
      order: {
        findUnique: jest.fn().mockImplementation(async () => current),
        update: jest.fn().mockImplementation(async ({ data }: any) => ({ ...order, ...data })),
        updateMany: jest.fn().mockImplementation(async ({ where, data }: any) => {
          const want = where.status;
          const matches =
            want === undefined ||
            (Array.isArray(want?.in) ? want.in.includes(current.status) : want === current.status);
          if (!matches) return { count: 0 };
          current = { ...current, ...data };
          return { count: 1 };
        }),
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([order]),
      },
      quote: {},
      config: { upsert: jest.fn().mockResolvedValue({ postSettleDisputeWindowSecs: 3600, requireProof: true }) },
      lp: { findUnique: jest.fn().mockResolvedValue({ id: 'lp-1', stellarAddress: LP_ADDR, status: 'APPROVED', personId: null }) },
    } as any;

    const stellar = {
      getTradeStatus: jest.fn().mockResolvedValue(null),
      getTradeStatusStrict: jest.fn().mockResolvedValue(null),
      ...stellarOverrides,
    } as any;

    const matching = { pickLp: jest.fn() } as any;
    const cfg = { platformWallet: PLATFORM, escrowContractId: CONTRACT } as any;
    const markets = { getEnabled: jest.fn().mockResolvedValue({ code: 'IDR', enabled: true }) } as any;
    const notifications = { writeOrderStatus: jest.fn().mockResolvedValue(undefined), emitOrderStatus: jest.fn() } as any;

    const svc = new OrderService(
      prisma,
      stellar,
      matching,
      cfg,
      markets,
      notifications,
      fakeStorage,
      makeUserReputationStub(),
      orderStatusFor(prisma, stellar, cfg, undefined, notifications), orderTxFor(prisma, stellar, cfg),
    );
    return { svc, prisma, stellar, order, notifications };
  }

  const underfunded = (order: any) => onChainTradeFor(order, 'FUNDED', { usdcAmount: 1n });

  describe('cancelOrder', () => {
    it('does not let an unbound trade promote the order out of a cancellable state', async () => {
      const errSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const { svc, prisma, order } = makeSvc(
        {},
        { getTradeStatusStrict: jest.fn().mockImplementation(async () => underfunded(makeOrder())) },
      );

      await svc.cancelOrder('order-1', USER_ADDR);

      expect(prisma.order.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: { status: 'CANCELLED' } }),
      );
      expect(prisma.order.update).not.toHaveBeenCalled();
      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('REFUSING to bind'));
      errSpy.mockRestore();
      void order;
    });

    it.each([
      ['empty', null],
      ['already set', new Date('2026-01-01T00:00:00.000Z')],
    ])('a chain DISPUTED read stamps the chain time of the raise when disputeAt is %s', async (_label, existing) => {
      const raisedAt = NOW_SECS - 600;
      const { svc, prisma } = makeSvc(
        { status: 'FIAT_PAID', disputeAt: existing },
        {
          getTradeStatusStrict: jest
            .fn()
            .mockImplementation(async () =>
              onChainTradeFor(makeOrder(), 'DISPUTED', { resolverDeadline: BigInt(raisedAt + 86_400) }),
            ),
        },
      );

      await expect(svc.cancelOrder('order-1', USER_ADDR)).rejects.toThrow('cannot cancel order at this stage');

      const write = prisma.order.updateMany.mock.calls[0][0];
      expect(write.where).toEqual({ id: 'order-1', status: 'FIAT_PAID' });
      expect(write.data.status).toBe('DISPUTED');
      expect(write.data.disputeAt).toEqual(new Date(raisedAt * 1000));
    });

    it('still refuses the cancel when the on-chain trade genuinely binds and is funded', async () => {
      const { svc, prisma } = makeSvc(
        {},
        {
          getTradeStatusStrict: jest
            .fn()
            .mockImplementation(async () => onChainTradeFor(makeOrder(), 'FUNDED')),
        },
      );

      await expect(svc.cancelOrder('order-1', USER_ADDR)).rejects.toThrow(
        'cannot cancel order at this stage',
      );
      expect(prisma.order.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'order-1', status: 'MATCHED' } }),
      );
      expect(prisma.order.updateMany.mock.calls[0][0].data).not.toHaveProperty('disputeAt');
    });

    it('keeps the time of a dispute the indexer recorded while the chain was being read', async () => {
      const EVENT = new Date('2026-12-19T10:00:00.000Z');
      const holder: { prisma?: any } = {};
      const { svc, prisma } = makeSvc(
        { status: 'FIAT_PAID' },
        {
          getTradeStatusStrict: jest.fn().mockImplementation(async () => {
            await holder.prisma.order.updateMany({
              where: { id: 'order-1' },
              data: { status: 'DISPUTED', disputeAt: EVENT },
            });
            return onChainTradeFor(makeOrder(), 'DISPUTED');
          }),
        },
      );
      holder.prisma = prisma;
      await expect(svc.cancelOrder('order-1', USER_ADDR)).rejects.toThrow('cannot cancel order at this stage');
      const stored = await prisma.order.findUnique({ where: { id: 'order-1' } });
      expect(stored.disputeAt).toEqual(EVENT);
    });

    it('tells the parties once when its own chain read moves the order, and not when another writer got there first', async () => {
      const raisedAt = NOW_SECS - 600;
      const first = makeSvc(
        { status: 'FIAT_PAID' },
        {
          getTradeStatusStrict: jest
            .fn()
            .mockImplementation(async () =>
              onChainTradeFor(makeOrder(), 'DISPUTED', { resolverDeadline: BigInt(raisedAt + 86_400) }),
            ),
        },
      );
      await expect(first.svc.cancelOrder('order-1', USER_ADDR)).rejects.toThrow('cannot cancel order at this stage');
      expect(first.notifications.writeOrderStatus).toHaveBeenCalledTimes(1);
      expect(first.notifications.writeOrderStatus).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        'DISPUTED',
        { disputedAt: new Date(raisedAt * 1000) },
      );
      expect(first.notifications.emitOrderStatus).toHaveBeenCalledTimes(1);
      expect(first.notifications.emitOrderStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'order-1' }), 'DISPUTED');

      const raced = makeSvc(
        { status: 'FIAT_PAID' },
        {
          getTradeStatusStrict: jest
            .fn()
            .mockImplementation(async () =>
              onChainTradeFor(makeOrder(), 'DISPUTED', { resolverDeadline: BigInt(raisedAt + 86_400) }),
            ),
        },
      );
      raced.prisma.order.updateMany.mockResolvedValueOnce({ count: 0 });
      await expect(raced.svc.cancelOrder('order-1', USER_ADDR)).rejects.toThrow('cannot cancel order at this stage');
      expect(raced.prisma.order.updateMany).toHaveBeenCalled();
      expect(raced.notifications.writeOrderStatus).not.toHaveBeenCalled();
      expect(raced.notifications.emitOrderStatus).not.toHaveBeenCalled();
    });
  });

  describe('getOrder', () => {
    it('does not promote to FUNDED and does not reveal payment instructions for an unbound trade', async () => {
      const errSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const { svc, prisma } = makeSvc(
        {},
        { getTradeStatus: jest.fn().mockImplementation(async () => underfunded(makeOrder())) },
      );

      const result = await svc.getOrder('order-1', USER_ADDR);

      expect(result.status).toBe('MATCHED');
      expect(result.payment_instructions).toBeUndefined();
      expect(prisma.order.update).not.toHaveBeenCalled();
      errSpy.mockRestore();
    });

    it('promotes and reveals to the fiat payer when the trade genuinely binds', async () => {
      const { svc } = makeSvc(
        {},
        {
          getTradeStatus: jest
            .fn()
            .mockImplementation(async () => onChainTradeFor(makeOrder(), 'FUNDED')),
        },
      );

      const result = await svc.getOrder('order-1', USER_ADDR);

      expect(result.status).toBe('FUNDED');
      expect(result.payment_instructions).toBeDefined();
    });

    it('refuses a trade whose recipient was redirected to a third party', async () => {
      const errSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const { svc } = makeSvc(
        {},
        {
          getTradeStatus: jest
            .fn()
            .mockImplementation(async () =>
              onChainTradeFor(makeOrder(), 'FUNDED', { usdcRecipient: ATTACKER }),
            ),
        },
      );

      const result = await svc.getOrder('order-1', USER_ADDR);

      expect(result.status).toBe('MATCHED');
      expect(result.payment_instructions).toBeUndefined();
      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('usdcRecipient'));
      errSpy.mockRestore();
    });
  });

  describe('listLpAssignments', () => {
    it('does not promote an assignment whose on-chain trade does not bind', async () => {
      const errSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const { svc, prisma } = makeSvc(
        {},
        { getTradeStatus: jest.fn().mockImplementation(async () => underfunded(makeOrder())) },
      );

      const rows = await svc.listLpAssignments(LP_ADDR);

      expect(rows[0].order.status).toBe('MATCHED');
      expect(rows[0].order.payment_instructions).toBeUndefined();
      expect(prisma.order.update).not.toHaveBeenCalled();
      errSpy.mockRestore();
    });
  });

  it('does not re-verify an order that is already bound on chain', async () => {
    const getTradeStatus = jest
      .fn()
      .mockImplementation(async () => onChainTradeFor(makeOrder(), 'FIAT_PAID'));
    const { svc } = makeSvc({ status: 'FUNDED' }, { getTradeStatus });

    const result = await svc.getOrder('order-1', USER_ADDR);

    expect(result.status).toBe('FIAT_PAID');
  });
});
