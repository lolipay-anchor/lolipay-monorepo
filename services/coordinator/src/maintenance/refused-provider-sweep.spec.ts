import { Logger } from '@nestjs/common';
import { MaintenanceService } from './maintenance.service';

function make(cancelled: any[] = [], failTransaction = false) {
  const events: string[] = [];
  const tx = {
    lp: { findMany: jest.fn(async () => [{ id: 'lp-a' }]) },
    order: {
      findMany: jest.fn(async () => cancelled.map((o) => ({ id: o.id, status: 'MATCHED' }))),
      updateManyAndReturn: jest.fn(async () => cancelled),
    },
    adminAudit: { create: jest.fn(async () => ({})) },
  };
  const prisma: any = {
    $transaction: jest.fn(async (cb: any) => {
      if (failTransaction) throw new Error('db timeout');
      const out = await cb(tx);
      events.push('committed');
      return out;
    }),
  };
  const notifications = {
    notifyOrderStatus: jest.fn(async () => {
      events.push('notified');
    }),
  } as any;
  const svc = new MaintenanceService(prisma, {} as any, {} as any, {} as any, notifications, {} as any, {} as any);
  return { svc, prisma, tx, notifications, events };
}

describe('the refusal sweep', () => {
  it('runs every ten seconds', () => {
    const meta = Reflect.getMetadata('SCHEDULE_CRON_OPTIONS', MaintenanceService.prototype.sweepRefusedProviderOrders);
    expect(meta.cronTime).toBe('*/10 * * * * *');
  });

  it('cancels in one transaction and tells both sides only after it has committed', async () => {
    const { svc, prisma, notifications, events } = make([{ id: 'o1', status: 'CANCELLED' }, { id: 'o2', status: 'CANCELLED' }]);
    await svc.sweepRefusedProviderOrders();
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(notifications.notifyOrderStatus.mock.calls.map((c: any[]) => [c[0].id, c[1]])).toEqual([
      ['o1', 'CANCELLED'],
      ['o2', 'CANCELLED'],
    ]);
    expect(events).toEqual(['committed', 'notified', 'notified']);
  });

  it('tells nobody when there is nothing to cancel', async () => {
    const { svc, notifications } = make([]);
    await svc.sweepRefusedProviderOrders();
    expect(notifications.notifyOrderStatus).not.toHaveBeenCalled();
  });

  it('logs a failing transaction, tells nobody, does not throw, and tries again on the next tick', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { svc, prisma, notifications } = make([{ id: 'o1', status: 'CANCELLED' }], true);
    await expect(svc.sweepRefusedProviderOrders()).resolves.toBeUndefined();
    await svc.sweepRefusedProviderOrders();
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(notifications.notifyOrderStatus).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('db timeout'));
    error.mockRestore();
  });

  it('does not start a second sweep while one is still running, and runs again once it ends', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { svc, prisma } = make([]);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    prisma.$transaction.mockImplementationOnce(async () => {
      await gate;
      return [];
    });
    const first = svc.sweepRefusedProviderOrders();
    await svc.sweepRefusedProviderOrders();
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('still running'));
    release();
    await first;
    await svc.sweepRefusedProviderOrders();
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
