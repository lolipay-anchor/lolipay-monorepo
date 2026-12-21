import { Logger } from '@nestjs/common';
import { OrderStatusService } from './order-status.service';
import { NotificationService } from '../notification/notification.service';
import { onChainTradeFor } from './test-helpers';

const CONTRACT = 'CESCROW';
const TRADE_ID = 'd'.repeat(64);
const USER_ADDR = 'GUSER';
const LP_ADDR = 'GLP';
const PLATFORM = 'GPLATFORM';
const RESOLVER_DEADLINE = BigInt(1_800_000_000 + 86_400);

function makeOrder(overrides: Partial<any> = {}): any {
  const now = Math.floor(Date.now() / 1000);
  return {
    id: 'order-1',
    tradeId: TRADE_ID,
    contractId: CONTRACT,
    userAddress: USER_ADDR,
    flow: 'TOP_UP',
    status: 'MATCHED',
    fiatCurrency: 'IDR',
    usdcAmount: BigInt('100000000'),
    fiatAmount: BigInt('1600000'),
    platformFeeBps: 30,
    lpFeeBps: 120,
    platformWallet: PLATFORM,
    lpWallet: LP_ADDR,
    lpId: 'lp-1',
    payDeadline: BigInt(now + 1800),
    confirmDeadline: BigInt(now + 3600),
    disputeDeadline: BigInt(now + 7200),
    settledAt: null,
    disputeAt: null,
    lp: { id: 'lp-1', stellarAddress: LP_ADDR },
    ...overrides,
  };
}

function makeSvc(rowStatus: string, onChainStatus: string, notifications: any, seed: Partial<any> = {}, extra: Record<string, any> = {}) {
  const order = makeOrder({ status: rowStatus, ...seed });
  let current: any = { ...order };
  const onChain = onChainTradeFor(order, onChainStatus, onChainStatus === 'DISPUTED' ? { resolverDeadline: RESOLVER_DEADLINE } : {});
  const prisma: any = {
    $transaction: jest.fn(async (fn: any) => {
      const before = current;
      try {
        return await fn(prisma);
      } catch (err) {
        current = before;
        throw err;
      }
    }),
    ...extra,
    lp: { findUnique: jest.fn().mockResolvedValue({ status: 'APPROVED', personId: null }) },
    order: {
      findUnique: jest.fn().mockImplementation(async () => current),
      updateMany: jest.fn().mockImplementation(async ({ where, data }: any) => {
        const want = where.status;
        const matches =
          want === undefined ||
          (Array.isArray(want?.in) ? want.in.includes(current.status) : want === current.status);
        if (!matches) return { count: 0 };
        current = { ...current, ...data };
        return { count: 1 };
      }),
    },
  };
  const stellar: any = { getTradeStatus: jest.fn().mockResolvedValue(onChain) };
  const realtime: any = { emitOrderUpdate: jest.fn() };
  const svc = new OrderStatusService(prisma, stellar, { escrowContractId: CONTRACT } as any, realtime, notifications);
  return { svc, prisma, realtime, order, row: () => current };
}

describe('refreshOrderStatus notifies the parties it advances, not only the indexer', () => {
  it.each([
    ['MATCHED', 'FUNDED'],
    ['FUNDED', 'FIAT_PAID'],
    ['FIAT_PAID', 'DISPUTED'],
    ['FIAT_PAID', 'RELEASED'],
    ['FIAT_PAID', 'REFUNDED'],
  ])('notifies for a %s -> %s advance observed by a poll, not an indexed event', async (from, to) => {
    const notifications = { writeOrderStatus: jest.fn().mockResolvedValue(undefined) };
    const { svc, prisma, order } = makeSvc(from, to, notifications);

    const updated = await svc.refreshOrderStatus('order-1', order);

    expect(notifications.writeOrderStatus).toHaveBeenCalledTimes(1);
    const call = notifications.writeOrderStatus.mock.calls[0];
    expect(call[0]).toBe(prisma);
    expect(call[1]).toEqual(
      to === 'RELEASED' || to === 'REFUNDED'
        ? { ...order, settledStatus: to, settledAt: expect.any(Date) }
        : order,
    );
    expect(call[2]).toBe(to);
    if (to === 'DISPUTED') expect(call[3]).toEqual({ disputedAt: new Date((Number(RESOLVER_DEADLINE) - 86_400) * 1000) });
    expect(updated.status).toBe(to);
  });

  it('notifies with the status THIS call wrote and the pre-update snapshot, when a concurrent settlement verdict lands between the write and the reread', async () => {
    const notifications = { writeOrderStatus: jest.fn().mockResolvedValue(undefined) };
    const order = makeOrder({ status: 'FIAT_PAID', settledAt: null });
    const onChain = onChainTradeFor(order, 'DISPUTED', { resolverDeadline: RESOLVER_DEADLINE });
    let current: any = { ...order };
    const prisma: any = {
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
      order: {
        updateMany: jest.fn().mockImplementation(async ({ where, data }: any) => {
          if (where.status !== undefined && where.status !== current.status) return { count: 0 };
          current = { ...current, ...data };
          return { count: 1 };
        }),
        findUnique: jest.fn().mockImplementation(async () => ({
          ...current,
          status: 'RELEASED',
          settledAt: new Date(),
        })),
      },
    };
    const stellar: any = { getTradeStatus: jest.fn().mockResolvedValue(onChain) };
    const svc = new OrderStatusService(
      prisma,
      stellar,
      { escrowContractId: CONTRACT } as any,
      undefined,
      notifications as any,
    );

    await svc.refreshOrderStatus('order-1', order);

    expect(notifications.writeOrderStatus).toHaveBeenCalledTimes(1);
    expect(notifications.writeOrderStatus.mock.calls[0][1]).toEqual(order);
    expect(notifications.writeOrderStatus.mock.calls[0][2]).toBe('DISPUTED');
    expect(notifications.writeOrderStatus.mock.calls[0][3]).toEqual({ disputedAt: new Date((Number(RESOLVER_DEADLINE) - 86_400) * 1000) });
  });

  it('does not notify when another writer already applied the transition first', async () => {
    const notifications = { writeOrderStatus: jest.fn().mockResolvedValue(undefined) };
    let current: any = { id: 'order-1', tradeId: TRADE_ID, contractId: CONTRACT, status: 'DISPUTED', lp: { id: 'lp-1' } };
    const prisma: any = {
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
      order: {
        findUnique: jest.fn().mockImplementation(async () => current),
        updateMany: jest.fn().mockImplementation(async ({ where, data }: any) => {
          if (where.status !== undefined && where.status !== current.status) return { count: 0 };
          current = { ...current, ...data };
          return { count: 1 };
        }),
      },
    };
    const stellar: any = { getTradeStatus: jest.fn().mockResolvedValue({ status: 'FIAT_PAID' }) };
    const svc = new OrderStatusService(prisma, stellar, { escrowContractId: CONTRACT } as any, undefined, notifications as any);

    await svc.refreshOrderStatus('order-1', { id: 'order-1', tradeId: TRADE_ID, contractId: CONTRACT, status: 'FUNDED' });

    expect(notifications.writeOrderStatus).not.toHaveBeenCalled();
  });

  it('writes neither the status nor the notice when the notice cannot be written, returns the old order, and writes both on the next read', async () => {
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const notifications = { writeOrderStatus: jest.fn().mockRejectedValueOnce(new Error('outbox down')).mockResolvedValue(undefined) };
      const { svc, order, row } = makeSvc('MATCHED', 'FUNDED', notifications);

      const first = await svc.refreshOrderStatus('order-1', order);

      expect(first.status).toBe('MATCHED');
      expect(row().status).toBe('MATCHED');
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('order-1'));

      const second = await svc.refreshOrderStatus('order-1', order);

      expect(second.status).toBe('FUNDED');
      expect(row().status).toBe('FUNDED');
      expect(notifications.writeOrderStatus).toHaveBeenCalledTimes(2);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('never throws when notifications is not wired, since it is an optional dependency', async () => {
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { svc, order } = makeSvc('MATCHED', 'FUNDED', undefined);

    await expect(svc.refreshOrderStatus('order-1', order)).resolves.toMatchObject({ status: 'FUNDED' });
    expect(warnSpy).not.toHaveBeenCalled();

    warnSpy.mockRestore();
  });

  it('writes an actual Notification row for the depositor through the real NotificationService, not just a stub call', async () => {
    const rows: any[] = [];
    const notifPrisma: any = {
      notification: { createMany: jest.fn().mockImplementation(async ({ data }: any) => { rows.push(...data); return { count: data.length }; }) },
      lp: { findUnique: jest.fn().mockResolvedValue(null) },
    };
    notifPrisma.$transaction = jest.fn(async (cb: any) => cb(notifPrisma));
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const people = { lookupPerson: jest.fn().mockResolvedValue(null) };
    const notifications = new NotificationService(notifPrisma, outbox as any, people as any, undefined);

    const { svc, order } = makeSvc('MATCHED', 'FUNDED', notifications, {}, { notification: notifPrisma.notification });

    await svc.refreshOrderStatus('order-1', order);

    expect(rows).toContainEqual(
      expect.objectContaining({ address: USER_ADDR, orderId: 'order-1', event: 'FUNDED' }),
    );
  });
});
