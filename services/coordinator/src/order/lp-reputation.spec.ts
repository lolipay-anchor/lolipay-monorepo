import { OrderService } from './order.service';
import { makeUserReputationStub, orderStatusFor, orderTxFor } from './test-helpers';
import { PROVIDER_LOST_WHERE, providerLostDispute } from '../reputation/dispute-outcome';

describe('getLpReputation does not reward a provider for losing a dispute (S7/S8)', () => {
  function make(counts: { completed: number; refunded: number }, lpOverrides: any = {}) {
    const calls: any[] = [];
    const prisma = {
      order: {
        count: jest.fn().mockImplementation(async (args: any) => {
          calls.push(args);
          return calls.length === 1 ? counts.completed : counts.refunded;
        }),
      },
    } as any;
    const svc = new OrderService(
      prisma, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any,
      makeUserReputationStub(),
      orderStatusFor(prisma, {} as any, {} as any), orderTxFor(prisma, {} as any, {} as any),
    );
    const lp = {
      online: true,
      approvedAt: new Date('2026-01-01T00:00:00Z'),
      createdAt: new Date('2026-01-01T00:00:00Z'),
      disputesLost: 0,
      ...lpOverrides,
    };
    return { svc, prisma, lp, calls };
  }

  it('excludes every trade the rule says the provider lost, not just the one shape', async () => {
    const { svc, lp, calls } = make({ completed: 3, refunded: 0 });
    await svc.getLpReputation(`lp-${Math.random()}`, lp);

    expect(calls[0].where).toMatchObject({
      status: 'RELEASED',
      NOT: { OR: PROVIDER_LOST_WHERE },
    });
    for (const combination of calls[0].where.NOT.OR) {
      expect(providerLostDispute(combination.flow, combination.resolution)).toBe(true);
    }
  });

  it('surfaces the provider dispute-loss counter', async () => {
    const { svc, lp } = make({ completed: 5, refunded: 1 }, { disputesLost: 2 });
    const rep = await svc.getLpReputation(`lp-${Math.random()}`, lp);
    expect(rep.disputes_lost).toBe(2);
  });

  it('reports zero rather than undefined for a provider that has never lost one', async () => {
    const { svc, lp } = make({ completed: 1, refunded: 0 }, { disputesLost: undefined });
    const rep = await svc.getLpReputation(`lp-${Math.random()}`, lp);
    expect(rep.disputes_lost).toBe(0);
  });
});

describe('getLpReputation serves whether the provider app checked in, from the check-in time alone', () => {
  const NOW = Date.parse('2026-12-19T12:00:00Z');
  const ago = (ms: number) => new Date(NOW - ms);
  function make() {
    const prisma = { order: { count: jest.fn().mockResolvedValue(1) } } as any;
    const svc = new OrderService(
      prisma, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any,
      makeUserReputationStub(),
      orderStatusFor(prisma, {} as any, {} as any), orderTxFor(prisma, {} as any, {} as any),
    );
    const lp = (extra: any) => ({
      online: false,
      approvedAt: new Date('2026-01-01T00:00:00Z'),
      createdAt: new Date('2026-01-01T00:00:00Z'),
      ...extra,
    });
    return { svc, lp };
  }

  beforeEach(() => jest.useFakeTimers({ now: NOW }));
  afterEach(() => jest.useRealTimers());

  it('first answer: true inside two minutes, false past it, false with no check-in, whatever the switch says', async () => {
    const { svc, lp } = make();
    expect((await svc.getLpReputation('lp-a', lp({ lastHeartbeatAt: ago(30_000) }))).here_now).toBe(true);
    expect((await svc.getLpReputation('lp-b', lp({ lastHeartbeatAt: ago(120_001), online: true }))).here_now).toBe(false);
    expect((await svc.getLpReputation('lp-c', lp({ lastHeartbeatAt: null, online: true }))).here_now).toBe(false);
    expect((await svc.getLpReputation('lp-d', lp({}))).here_now).toBe(false);
  });

  it('cached answer: the counts are cached but the check-in is read fresh, so an old heartbeat meanwhile reads false', async () => {
    const { svc, lp } = make();
    const first = await svc.getLpReputation('lp-e', lp({ lastHeartbeatAt: ago(100_000) }));
    expect(first.here_now).toBe(true);
    jest.setSystemTime(NOW + 30_000);
    const cached = await svc.getLpReputation('lp-e', lp({ lastHeartbeatAt: ago(100_000) }));
    expect(cached.here_now).toBe(false);
    expect((svc as any).prisma.order.count).toHaveBeenCalledTimes(2);
  });

  it('cached answer: a heartbeat that arrived meanwhile reads true', async () => {
    const { svc, lp } = make();
    expect((await svc.getLpReputation('lp-f', lp({ lastHeartbeatAt: ago(500_000) }))).here_now).toBe(false);
    expect((await svc.getLpReputation('lp-f', lp({ lastHeartbeatAt: new Date(NOW) }))).here_now).toBe(true);
    expect((svc as any).prisma.order.count).toHaveBeenCalledTimes(2);
  });
});
