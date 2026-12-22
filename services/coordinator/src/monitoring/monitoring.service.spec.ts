import { HEARTBEAT_STALE_MS, providerIdentity } from '../matching/matching.service';
import { MonitoringService, MONITORING_ALERT_SCOPE } from './monitoring.service';
import { DiditRefusalsService, OUT_OF_SESSION_CAP } from './didit-refusals.service';
import { byUrgencyFirst, fitToBudget } from './alerts.service';
import { ALERT_SAMPLE_LIMIT, ALERT_TEXT_BUDGET } from './monitoring.conditions';
import { readFileSync } from 'fs';
import { join } from 'path';

function rows(prefix: string, n: number, disputeAt: Date | null = new Date()) {
  return Array.from({ length: n }, (_, i) => ({
    id: `${prefix}${i}`,
    tradeId: `t${prefix}${i}`,
    disputeAt,
    createdAt: new Date(),
  }));
}

function make(opts: {
  disputes: number;
  disputeAt?: Date | null;
  releaseOverdue: number;
  fiatOverdue: number;
  indexerAgeMs: number | null;
  webhook?: string;
  kycRequireAml?: boolean;
  matchableLps?: number | 'throws';
  verifiedLps?: number | 'throws';
  stuckCounts?: 'throws';
  fiatRows?: any[];
  alertHistoryRow?: { fingerprint: string; firstSeenAt: Date; sendCount: number } | null | 'throws';
}) {
  const prisma = {
    order: {
      groupBy: jest
        .fn()
        .mockResolvedValue([
          { status: 'FUNDED', _count: { _all: 3 } },
          { status: 'DISPUTED', _count: { _all: opts.disputes } },
        ]),
      count: jest
        .fn()
        .mockResolvedValueOnce(opts.disputes)
        .mockResolvedValueOnce(opts.releaseOverdue)
        .mockResolvedValueOnce(opts.fiatOverdue),
      findMany: jest
        .fn()
        .mockResolvedValueOnce(rows('d', opts.disputes, opts.disputeAt))
        .mockResolvedValueOnce(rows('r', opts.releaseOverdue))
        .mockResolvedValueOnce(opts.fiatRows ?? rows('f', opts.fiatOverdue))
        .mockResolvedValue([]),
    },
    config: { findUnique: jest.fn().mockResolvedValue(null) },
    indexerState: {
      findUnique: jest.fn().mockResolvedValue(
        opts.indexerAgeMs == null ? null : { updatedAt: new Date(Date.now() - opts.indexerAgeMs) },
      ),
    },
    kycVerification: { count: jest.fn().mockResolvedValue(0), findFirst: jest.fn().mockResolvedValue(null) },
    adminAudit: { findMany: jest.fn().mockResolvedValue([]) },
    lp: {
      count:
        jest.fn().mockImplementation(async ({ where }: any) => {
          const answer = 'online' in where ? opts.matchableLps : (opts.verifiedLps ?? opts.matchableLps);
          if (answer === 'throws') throw new Error('database unreachable');
          return answer ?? 1;
        }),
    },
    alertState: {
      findUnique:
        opts.alertHistoryRow === 'throws'
          ? jest.fn().mockRejectedValue(new Error('alert state unreachable'))
          : jest.fn().mockResolvedValue(opts.alertHistoryRow ?? null),
    },
  } as any;
  const raised: any[] = [];
  const alerts = {
    raise: jest.fn(async (scope: string[], list: any[], incomplete: Set<string>) => {
      raised.push({ scope, list, incomplete });
      return { sent: list, cleared: [] };
    }),
  } as any;
  const refusals = new DiditRefusalsService();
  refusals.workflowPerformsAml(false);
  const outbox = {
    stuckCounts:
      opts.stuckCounts === 'throws'
        ? jest.fn().mockRejectedValue(new Error('outbox count unreadable'))
        : jest.fn(async () => ({ failed: 0, stalled: 0 })),
    prune: jest.fn(async () => 0),
  } as any;
  return { refusals, svc: new MonitoringService(prisma, alerts, refusals, outbox, { getTradeStatus: jest.fn(async () => null), getSlashedSoFar: jest.fn(async () => 0n) } as any, { escrowContractId: 'CESCROW', kycRequireAml: opts.kycRequireAml ?? true } as any), prisma, alerts, raised };
}

describe('MonitoringService', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  it('metrics() reports counts, disputes, overdue, and indexer lag', async () => {
    const { svc } = make({ disputes: 2, releaseOverdue: 1, fiatOverdue: 0, indexerAgeMs: 8000 });
    const m = await svc.metrics();
    expect(m.orders_by_status).toEqual({ FUNDED: 3, DISPUTED: 2 });
    expect(m.open_disputes).toBe(2);
    expect(m.release_overdue).toBe(1);
    expect(m.fiat_payment_overdue).toBe(0);
    expect(m.indexer_lag_seconds).toBeGreaterThanOrEqual(7);
    expect(m.indexer_lag_seconds).toBeLessThanOrEqual(9);
  });

  it('hands a tripped threshold to the alerts service, naming the order and its trade', async () => {
    const { svc, alerts, raised } = make({
      disputes: 1,
      releaseOverdue: 0,
      fiatOverdue: 0,
      indexerAgeMs: 5000,
    });
    await svc.checkAndAlert();

    expect(alerts.raise).toHaveBeenCalledTimes(1);
    const texts = raised[0].list.map((x: any) => x.text).join(' ');
    expect(texts).toMatch(/disputed/i);
    expect(texts).toContain('d0');
    expect(texts).toContain('td0');
    expect(raised[0].list[0].key).toBe('open_dispute:d0');
  });

  it('claims only the conditions it owns, so it cannot clear another detector', async () => {
    const { svc, raised } = make({
      disputes: 1,
      releaseOverdue: 0,
      fiatOverdue: 0,
      indexerAgeMs: 5000,
    });
    await svc.checkAndAlert();
    expect(raised[0].scope).toEqual(MONITORING_ALERT_SCOPE);
    expect(raised[0].scope).not.toContain('escrow_divergence');
  });

  it('still calls the alerts service when all is clear, so a cleared condition is reported', async () => {
    const { svc, alerts, raised } = make({
      disputes: 0,
      releaseOverdue: 0,
      fiatOverdue: 0,
      indexerAgeMs: 5000,
    });
    await svc.checkAndAlert();
    expect(alerts.raise).toHaveBeenCalledTimes(1);
    expect(raised[0].list).toEqual([]);
  });

  it('raises the blindness itself when the conditions cannot be read, with every family incomplete, so nothing clears AND the operator hears — not an empty set, and not silence', async () => {
    const { svc, alerts, raised, prisma } = make({
      disputes: 1,
      releaseOverdue: 0,
      fiatOverdue: 0,
      indexerAgeMs: 5000,
    });
    prisma.order.findMany = jest.fn().mockRejectedValue(new Error('db down'));
    await svc.checkAndAlert();
    expect(alerts.raise).toHaveBeenCalledTimes(1);
    expect(raised[0].list.map((a: any) => a.key)).toEqual(['monitoring_blind']);
    expect(raised[0].list[0].fingerprint).toBe('all');
    expect(raised[0].list[0].urgency).toBe('urgent');
    expect(raised[0].list[0].text).toContain('db down');
    expect([...raised[0].incomplete].sort()).toEqual([...MONITORING_ALERT_SCOPE].sort());
  });

  it('alerts when the indexer has never run', async () => {
    const { svc, raised } = make({
      disputes: 0,
      releaseOverdue: 0,
      fiatOverdue: 0,
      indexerAgeMs: null,
    });
    await svc.checkAndAlert();
    expect(raised[0].list.map((x: any) => x.text).join(' ')).toMatch(/indexer has never run/i);
  });
});

describe('open_dispute urgency', () => {
  const HOUR = 60 * 60 * 1000;
  const now = Date.UTC(2026, 11, 19, 12, 0, 0);
  let spy: jest.SpyInstance;
  beforeEach(() => {
    spy = jest.spyOn(Date, 'now').mockReturnValue(now);
  });
  afterEach(() => spy.mockRestore());

  const raise = async (disputeAt: Date | null, createdAt?: Date) => {
    const { svc, raised, prisma } = make({ disputes: 1, disputeAt, releaseOverdue: 0, fiatOverdue: 0, indexerAgeMs: 1000 });
    if (createdAt) {
      prisma.order.findMany = jest
        .fn()
        .mockResolvedValueOnce([{ id: 'd0', tradeId: 'td0', disputeAt, createdAt }])
        .mockResolvedValue([]);
    }
    await svc.checkAndAlert();
    return raised[0].list.find((a: any) => a.key === 'open_dispute:d0');
  };

  it('stays routine for a dispute 23 hours old', async () => {
    const a = await raise(new Date(now - 23 * HOUR));
    expect(a.urgency).toBe('routine');
    expect(a.fingerprint).toBe('open');
  });

  it('turns urgent for a dispute 25 hours old, and says how long and what is needed', async () => {
    const a = await raise(new Date(now - 25 * HOUR));
    expect(a.urgency).toBe('urgent');
    expect(a.fingerprint).toBe('day');
    expect(a.text).toContain('d0');
    expect(a.text).toContain('td0');
    expect(a.text).toContain('25 hours');
    expect(a.text).toContain('nobody has resolved it');
    expect(a.text).not.toContain('45 days');
  });

  it('gives the advice on the first overdue dispute only, so a crowd of them does not fill the message', async () => {
    const { svc, raised } = make({ disputes: 3, disputeAt: new Date(now - 30 * HOUR), releaseOverdue: 0, fiatOverdue: 0, indexerAgeMs: 1000 });
    await svc.checkAndAlert();
    const texts = raised[0].list.filter((x: any) => x.key.startsWith('open_dispute:')).map((x: any) => x.text);
    expect(texts).toHaveLength(3);
    expect(texts.filter((t: string) => t.includes('Steps: ADR 0061, decision 2.'))).toHaveLength(1);
    expect(texts[0]).toContain(
      'Ask the resolver first: can they decide? Ask any side that was not asked. Sign nothing against a side before it answers or its answer time ends. Then the contract admin signs only if the resolver cannot decide, or the signing time in the e-mail thread has passed. If the thread has none, add it now. If a stake payment is still possible, sign it right after the verdict. Steps: ADR 0061, decision 2.',
    );
    for (const t of texts) expect(t).toContain('nobody has resolved it');
  });

  it('turns urgent at exactly 24 hours', async () => {
    const a = await raise(new Date(now - 24 * HOUR));
    expect(a.urgency).toBe('urgent');
  });

  it('keeps the 30-day text and the stale fingerprint at 30 days', async () => {
    const a = await raise(new Date(now - 30 * 24 * HOUR));
    expect(a.urgency).toBe('urgent');
    expect(a.fingerprint).toBe('stale');
    expect(a.text).toContain('disputed for 30 days');
    expect(a.text).toContain('45 days after its last write');
  });

  it('never uses the creation time for the 24-hour step when the dispute time is missing', async () => {
    const a = await raise(null, new Date(now - 5 * 24 * HOUR));
    expect(a.urgency).toBe('routine');
    expect(a.fingerprint).toBe('open');
  });
});

describe('an operator can tell an outage, a probe and a spending ceiling apart', () => {
  const keyOf = (raised: any[]) => raised.flatMap((r) => r.list.map((a: any) => a.key));
  const quiet = (over: { kycRequireAml?: boolean } = {}) =>
    make({ disputes: 0, releaseOverdue: 0, fiatOverdue: 0, indexerAgeMs: 1000, ...over });

  it('raises nothing about identity verification while nothing has gone wrong', async () => {
    const { svc, raised } = quiet();
    await svc.checkAndAlert();
    expect(keyOf(raised).filter((k: string) => k.startsWith('didit_'))).toEqual([]);
  });

  it('raises an urgent alert when a delivery this anchor trusted could not be acted on', async () => {
    const { svc, raised, refusals } = quiet();
    refusals.record('a delivery named no customer this anchor can read');
    await svc.checkAndAlert();
    const alert = raised.flatMap((r) => r.list).find((a: any) => a.key === 'didit_deliveries_refused');
    expect(alert).toBeDefined();
    expect(alert.urgency).toBe('urgent');
  });

  it('reports the customers whose latest delivery this anchor could not read, from the database rather than from memory, so a restart or a quiet hour cannot clear it while they are still stuck', async () => {
    const { svc, raised, prisma } = quiet();
    prisma.kycVerification.count.mockResolvedValue(3);
    await svc.checkAndAlert();
    const alert = raised.flatMap((r) => r.list).find((a: any) => a.key === 'didit_approval_overruled');
    expect(alert).toBeDefined();
    expect(alert.text).toContain('3 customers');
    expect(alert.text).not.toMatch(/approved by the vendor/);
    expect(alert.text).toContain('whatever the vendor decided');
    expect(alert.fingerprint).toBe('1+');
    expect(alert.urgency).toBe('routine');
    expect(prisma.kycVerification.count.mock.calls.map((c: any) => c[0].where)).toContainEqual({ status: 'NEEDS_INFO', rejectionReason: 'the screening could not be read' });
  });

  it('says the unreadable-delivery family is incomplete rather than cleared when the count itself fails', async () => {
    const { svc, raised, prisma } = quiet();
    prisma.kycVerification.count.mockRejectedValue(new Error('connection reset'));
    await svc.checkAndAlert();
    expect(raised[0].incomplete.has('didit_approval_overruled')).toBe(true);
    expect(raised[0].incomplete.has('didit_screening_unavailable')).toBe(true);
    expect(raised[0].incomplete.has('didit_refused_last_day')).toBe(true);
    expect(raised[0].incomplete.has('didit_sanctions_match')).toBe(true);
  });

  it('reports customers whose screening the vendor could not run under its own key, apart from unreadable deliveries, so an outage at the vendor is never read as payload drift', async () => {
    const { svc, raised, prisma } = quiet();
    prisma.kycVerification.count.mockImplementation(async (args: any) => (args.where.rejectionReason === 'the screening did not run' ? 3 : 0));
    await svc.checkAndAlert();
    const list = raised.flatMap((r) => r.list);
    const outage = list.find((a: any) => a.key === 'didit_screening_unavailable');
    expect(outage).toBeDefined();
    expect(outage.urgency).toBe('routine');
    expect(outage.fingerprint).toBe('1+');
    expect(outage.text).toContain('3 customers');
    expect(list.find((a: any) => a.key === 'didit_approval_overruled')).toBeUndefined();
  });

  it('reports every refusal written after a provider delivery in the last day, from status and delivery time alone so a customer erasing their reason does not erase the count, and pages urgently at ten', async () => {
    const { svc, raised, prisma } = quiet();
    const frozen = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(frozen);
    try {
      prisma.kycVerification.count.mockImplementation(async (args: any) => (args.where.status === 'REJECTED' ? 12 : 0));
      await svc.checkAndAlert();
      const alert = raised.flatMap((r) => r.list).find((a: any) => a.key === 'didit_refused_last_day');
      expect(alert).toBeDefined();
      expect(alert.urgency).toBe('urgent');
      expect(alert.fingerprint).toBe('10+');
      expect(alert.text).toContain('12 refusals');
      const where = prisma.kycVerification.count.mock.calls.map((c: any) => c[0].where).find((w: any) => w.status === 'REJECTED');
      expect(where).toEqual({ status: 'REJECTED', deliveredAt: { gte: new Date(frozen - 24 * 60 * 60 * 1000) } });
    } finally {
      clock.mockRestore();
    }
  });

  it.each([
    [1, 'routine', '1+'],
    [9, 'routine', '1+'],
    [10, 'urgent', '10+'],
  ])('with %s refusals in the day the alert is %s with fingerprint %s', async (n, urgency, fingerprint) => {
    const { svc, raised, prisma } = quiet();
    prisma.kycVerification.count.mockImplementation(async (args: any) => (args.where.status === 'REJECTED' ? n : 0));
    await svc.checkAndAlert();
    const alert = raised.flatMap((r) => r.list).find((a: any) => a.key === 'didit_refused_last_day');
    expect(alert).toBeDefined();
    expect(alert.urgency).toBe(urgency);
    expect(alert.fingerprint).toBe(fingerprint);
  });

  it('raises the alert for a single foreign link, in the singular, and drops it a day later', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] });
    try {
      jest.setSystemTime(Date.parse('2026-12-19T00:00:00Z'));
      const { svc, raised, refusals } = quiet();
      refusals.foreignProviderLink();
      await svc.checkAndAlert();
      const first = raised.flatMap((r) => r.list).find((a: any) => a.key === 'didit_foreign_link');
      expect(first).toBeDefined();
      expect(first.text).toContain('1 verification opened in the last 24 hours');
      raised.length = 0;
      jest.setSystemTime(Date.parse('2026-12-20T00:00:01Z'));
      await svc.checkAndAlert();
      expect(raised.flatMap((r) => r.list).some((a: any) => a.key === 'didit_foreign_link')).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it('says in its own words, with the right count and no customer, that sessions came back with a link on another host', async () => {
    const { svc, raised, refusals } = quiet();
    for (let i = 0; i < 3; i++) refusals.foreignProviderLink();
    await svc.checkAndAlert();
    const alert = raised.flatMap((r) => r.list).find((a: any) => a.key === 'didit_foreign_link');
    expect(alert).toBeDefined();
    expect(alert.text).toContain('3 verifications opened in the last 24 hours returned a link that is not on verify.didit.me');
    expect(alert.text).not.toContain('did not produce a session');
    expect(alert.text).not.toMatch(/G[A-Z2-7]{55}/);
    expect(raised.flatMap((r) => r.list).some((a: any) => a.key === 'didit_provider_unreachable')).toBe(false);
  });

  it('raises the dropped-deliveries alert saying the cap or more when more came in than the list holds', async () => {
    const { svc, raised, refusals } = quiet();
    const total = OUT_OF_SESSION_CAP * 3;
    for (let i = 0; i < total; i++) refusals.droppedOutOfSession('forged', true, `s${i}`);
    await svc.checkAndAlert();
    const alert = raised.flatMap((r) => r.list).find((a: any) => a.key === 'didit_out_of_session_deliveries');
    expect(alert).toBeDefined();
    expect(alert.text).toContain(`${OUT_OF_SESSION_CAP} or more deliveries in the last 24 hours were dropped, including ${OUT_OF_SESSION_CAP} or more refusals (most recent sessions first: s${total - 1}`);
    expect(alert.fingerprint).toBe(`1000+/s${total - 1}`);
    expect(alert.text.startsWith(`${OUT_OF_SESSION_CAP} or more deliveries`)).toBe(true);
  });

  it('reports deliveries dropped for naming a session the row is not following on their own routine key, never as the urgent refusal that says no trade can be opened', async () => {
    const { svc, raised, refusals } = quiet();
    refusals.droppedOutOfSession('a delivery named a session this customer is not following');
    refusals.droppedOutOfSession('a delivery named a session this customer is not following');
    refusals.droppedOutOfSession('a delivery named a session this customer is not following');
    await svc.checkAndAlert();
    const list = raised.flatMap((r) => r.list);
    const dropped = list.find((a: any) => a.key === 'didit_out_of_session_deliveries');
    expect(dropped).toBeDefined();
    expect(dropped.urgency).toBe('routine');
    expect(dropped.text).toContain('3 deliveries');
    expect(dropped.fingerprint).toBe('1+');
    expect(list.find((a: any) => a.key === 'didit_deliveries_refused')).toBeUndefined();
  });

  it.each([
    [3, '1+'],
    [9, '1+'],
    [12, '10+'],
  ])('re-pages the dropped-delivery alert by order of magnitude, so %s drops carry fingerprint %s and a steady stream is not one post and a six-hour reminder', async (n, fingerprint) => {
    const { svc, raised, refusals } = quiet();
    for (let i = 0; i < n; i++) refusals.droppedOutOfSession('a delivery named a session this customer is not following');
    await svc.checkAndAlert();
    const dropped = raised.flatMap((r) => r.list).find((a: any) => a.key === 'didit_out_of_session_deliveries');
    expect(dropped.fingerprint).toBe(fingerprint);
    expect(dropped.text).toContain(`${n} deliveries`);
  });

  it('stays quiet for a single late delivery from an abandoned session, because one is normal and a post plus a clear five minutes later is noise', async () => {
    const { svc, raised, refusals } = quiet();
    refusals.droppedOutOfSession('a delivery named a session this customer is not following');
    await svc.checkAndAlert();
    expect(raised.flatMap((r) => r.list).find((a: any) => a.key === 'didit_out_of_session_deliveries')).toBeUndefined();
  });

  it('raises a routine alert, from the database, when somebody was refused for a sanctions match in the last day, and names no session', async () => {
    const { svc, raised, prisma } = quiet();
    prisma.kycVerification.count = jest.fn(async ({ where }: any) => (where.rejectionReason === 'sanctions or watchlist match' ? 2 : 0));
    prisma.kycVerification.findFirst = jest.fn(async () => ({ updatedAt: new Date('2026-12-19T10:00:00.000Z') }));
    await svc.checkAndAlert();
    const found = raised.flatMap((r) => r.list).filter((a: any) => a.key === 'didit_sanctions_match');
    expect(found).toHaveLength(1);
    expect(found[0].urgency).toBe('routine');
    expect(found[0].fingerprint).toBe('2026-12-19T10:00:00.000Z');
    expect(found[0].text).toBe(
      'A sanctions or watchlist match was recorded for 2 customers in the last 24 hours. ' +
        'Each of them is refused. Read the match in Didit before you do anything else about that person, and do not set the refusal back.',
    );
    expect(found[0].text).not.toMatch(/sess/i);
  });

  it('changes the fingerprint when a new match arrives while an old one leaves the window and the count stays the same', async () => {
    const { svc, raised, prisma } = quiet();
    prisma.kycVerification.count = jest.fn(async ({ where }: any) => (where.rejectionReason === 'sanctions or watchlist match' ? 1 : 0));
    let newest = new Date('2026-12-19T10:00:00.000Z');
    prisma.kycVerification.findFirst = jest.fn(async () => ({ updatedAt: newest }));
    await svc.checkAndAlert();
    const first = raised.flatMap((r) => r.list).find((a: any) => a.key === 'didit_sanctions_match');
    raised.length = 0;
    newest = new Date('2026-12-19T11:30:00.000Z');
    await svc.checkAndAlert();
    const second = raised.flatMap((r) => r.list).find((a: any) => a.key === 'didit_sanctions_match');
    expect(first.text).toBe(second.text);
    expect(second.fingerprint).not.toBe(first.fingerprint);
  });

  it('asks for rows refused for the match and changed in the last 24 hours', async () => {
    const { svc, prisma } = quiet();
    const count = jest.fn(async () => 0);
    prisma.kycVerification.count = count;
    await svc.checkAndAlert();
    const where = (count.mock.calls as any[]).map((c) => c[0].where).find((w: any) => w.rejectionReason === 'sanctions or watchlist match');
    expect(where.status).toBe('REJECTED');
    expect(where.updatedAt.gte).toBeInstanceOf(Date);
  });

  it('asks for the newest of the rows of the last 24 hours that were refused for the match', async () => {
    const { svc, prisma } = quiet();
    const now = Date.parse('2026-12-19T12:00:00.000Z');
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
    prisma.kycVerification.count = jest.fn(async () => 1);
    const findFirst = jest.fn(async () => ({ updatedAt: new Date(now) }));
    prisma.kycVerification.findFirst = findFirst;
    await svc.checkAndAlert();
    clock.mockRestore();
    const call = (findFirst.mock.calls as any[]).map((c) => c[0]).find((a: any) => a.where?.rejectionReason === 'sanctions or watchlist match');
    expect(call.orderBy).toEqual({ updatedAt: 'desc' });
    expect(call.where.status).toBe('REJECTED');
    expect(call.where.updatedAt.gte.getTime()).toBe(now - 24 * 60 * 60 * 1000);
  });

  it('stays quiet when nobody was refused for the match', async () => {
    const { svc, raised } = quiet();
    await svc.checkAndAlert();
    expect(raised.flatMap((r) => r.list).find((a: any) => a.key === 'didit_sanctions_match')).toBeUndefined();
  });

  it('alerts on the first refusal dropped for naming a session this anchor cannot show it opened, because a stranger can name anybody', async () => {
    const { svc, raised, refusals } = quiet();
    refusals.droppedOutOfSession('a delivery named a session this anchor cannot show it opened', true);
    await svc.checkAndAlert();
    const dropped = raised.flatMap((r) => r.list).find((a: any) => a.key === 'didit_out_of_session_deliveries');
    expect(dropped).toBeDefined();
    expect(dropped.urgency).toBe('routine');
    expect(dropped.text).toContain('1 refusal');
    expect(dropped.text).toContain('1 delivery in the last 24 hours was dropped');
    expect(dropped.text).not.toContain('late refusal lands');
    expect(dropped.text).toContain(
      'None of these was saved, so someone approved before may still trade. ' +
      'Was the Didit webhook secret replaced after these sessions opened? If not, do nothing. ' +
      'If so, find each in Didit. Act only if its vendor data is a wallet address, sometimes a colon and a number, then a dot and 64 characters: suspend the provider if that person is one. ' +
      'A user cannot be refused from the console. ' +
      '"none" names no session.',
    );
    expect(dropped.text).toContain('A user cannot be refused from the console.');
    expect(dropped.text).not.toContain('None of them was a refusal');
    expect(dropped.text).not.toContain('a session from before signing began needs none');
  });

  it('sends a new alert when a second refusal is dropped after the first, instead of waiting out the repeat window', async () => {
    const { svc, raised, refusals } = quiet();
    refusals.droppedOutOfSession('x', true, 'sess-a');
    await svc.checkAndAlert();
    const first = raised.flatMap((r) => r.list).find((a: any) => a.key === 'didit_out_of_session_deliveries');
    raised.length = 0;
    refusals.droppedOutOfSession('x', true, 'sess-b');
    await svc.checkAndAlert();
    const second = raised.flatMap((r) => r.list).find((a: any) => a.key === 'didit_out_of_session_deliveries');
    expect(second.fingerprint).not.toBe(first.fingerprint);
    expect(second.text).toContain('sess-b');
  });

  it('names the session of the most recent dropped refusal, so an operator can compare it with the sessions opened before signing began', async () => {
    const { svc, raised, refusals } = quiet();
    refusals.droppedOutOfSession('x', true, 'sess-old');
    refusals.droppedOutOfSession('x', true, '7b1e0c2a-4f6d-4a1b-9c33-8ad5f0e21b47');
    await svc.checkAndAlert();
    const dropped = raised.flatMap((r) => r.list).find((a: any) => a.key === 'didit_out_of_session_deliveries');
    expect(dropped.text.indexOf('7b1e0c2a-4f6d-4a1b-9c33-8ad5f0e21b47')).toBeGreaterThan(-1);
    expect(dropped.text.indexOf('7b1e0c2a-4f6d-4a1b-9c33-8ad5f0e21b47')).toBeLessThan(dropped.text.indexOf('sess-old'));
  });

  it('tells the operator no session has to be looked up when three drops were none of them a refusal', async () => {
    const { svc, raised, refusals } = quiet();
    for (let i = 0; i < 3; i++) refusals.droppedOutOfSession('x');
    await svc.checkAndAlert();
    const dropped = raised.flatMap((r) => r.list).find((a: any) => a.key === 'didit_out_of_session_deliveries');
    expect(dropped.text).toContain('None of them was a refusal, so no session has to be looked up.');
    expect(dropped.text).not.toContain('webhook secret');
  });

  it('ends an urgent dispute alert with who may decide and what to do, in the words of the copy paper', async () => {
    const HOUR = 60 * 60 * 1000;
    const spy = jest.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 19, 12));
    try {
      const { svc, raised } = make({ disputes: 1, disputeAt: new Date(Date.UTC(2026, 11, 19, 12) - 25 * HOUR), releaseOverdue: 0, fiatOverdue: 0, indexerAgeMs: 1000 });
      await svc.checkAndAlert();
      const a = raised[0].list.find((x: any) => x.key === 'open_dispute:d0');
      expect(a.text).toContain('and nobody has resolved it. Ask the resolver first: can they decide? Ask any side that was not asked.');
      expect(a.text).not.toContain('needs a decision now');
      expect(a.text.endsWith('Steps: ADR 0061, decision 2.')).toBe(true);
      expect(a.text).not.toContain('can decide now');
      expect(a.text).not.toContain('It is settled');
    } finally {
      spy.mockRestore();
    }
  });

  it('keeps the threshold of three for drops that are not refusals', async () => {
    const { svc, raised, refusals } = quiet();
    refusals.droppedOutOfSession('x');
    refusals.droppedOutOfSession('x');
    await svc.checkAndAlert();
    expect(raised.flatMap((r) => r.list).find((a: any) => a.key === 'didit_out_of_session_deliveries')).toBeUndefined();
  });

  it('reports acceptances delivered in the last day with no screening while the bound workflow performs AML, because that is what a dropped or moved aml_screenings field looks like', async () => {
    const { svc, raised, prisma, refusals } = quiet();
    refusals.workflowPerformsAml(true);
    const frozen = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(frozen);
    try {
      prisma.kycVerification.count.mockImplementation(async (args: any) => (args.where.status === 'ACCEPTED' ? 4 : 0));
      await svc.checkAndAlert();
      const alert = raised.flatMap((r) => r.list).find((a: any) => a.key === 'didit_unscreened_acceptances_last_day');
      expect(alert).toBeDefined();
      expect(alert.urgency).toBe('routine');
      expect(alert.fingerprint).toBe('1+');
      expect(alert.text).toContain('4 acceptances');
      expect(alert.text).toMatch(/last 24 hours/);
      const where = prisma.kycVerification.count.mock.calls.map((c: any) => c[0].where).find((w: any) => w.status === 'ACCEPTED');
      expect(where).toEqual({ status: 'ACCEPTED', screenedAt: null, deliveredAt: { gte: new Date(frozen - 24 * 60 * 60 * 1000) } });
    } finally {
      clock.mockRestore();
    }
  });

  it('pages urgently at the first unscreened acceptance when AML is optional, because the gate is already open for it', async () => {
    const { svc, raised, prisma, refusals } = quiet({ kycRequireAml: false });
    refusals.workflowPerformsAml(true);
    prisma.kycVerification.count.mockImplementation(async (args: any) => (args.where.status === 'ACCEPTED' ? 1 : 0));
    await svc.checkAndAlert();
    const alert = raised.flatMap((r) => r.list).find((a: any) => a.key === 'didit_unscreened_acceptances_last_day');
    expect(alert.urgency).toBe('urgent');
  });

  it('asks nothing about unscreened acceptances while the bound workflow performs no AML, because then an unscreened acceptance is the expected shape', async () => {
    const { svc, raised, prisma, refusals } = quiet();
    refusals.workflowPerformsAml(false);
    prisma.kycVerification.count.mockImplementation(async (args: any) => (args.where.status === 'ACCEPTED' ? 4 : 0));
    await svc.checkAndAlert();
    expect(raised.flatMap((r) => r.list).find((a: any) => a.key === 'didit_unscreened_acceptances_last_day')).toBeUndefined();
    expect(prisma.kycVerification.count.mock.calls.map((c: any) => c[0].where).find((w: any) => w.status === 'ACCEPTED')).toBeUndefined();
  });

  it('says so, and marks the family incomplete, when boot could not read what the workflow performs, so the detector is never silently off', async () => {
    const { svc, raised, prisma, refusals } = quiet();
    refusals.workflowPerformsAml(undefined);
    prisma.kycVerification.count.mockImplementation(async (args: any) => (args.where.status === 'ACCEPTED' ? 4 : 0));
    await svc.checkAndAlert();
    const alert = raised.flatMap((r) => r.list).find((a: any) => a.key === 'didit_unscreened_acceptances_last_day');
    expect(alert).toBeDefined();
    expect(alert.urgency).toBe('routine');
    expect(alert.fingerprint).toBe('unknown');
    expect(alert.text).toMatch(/could not read/);
    expect(prisma.kycVerification.count.mock.calls.map((c: any) => c[0].where).find((w: any) => w.status === 'ACCEPTED')).toBeUndefined();
  });

  it('pages urgently and re-sends when the unreadable count crosses an order of magnitude, because that is what vendor payload drift looks like', async () => {
    const { svc, raised, prisma } = quiet();
    prisma.kycVerification.count.mockResolvedValue(40);
    await svc.checkAndAlert();
    const alert = raised.flatMap((r) => r.list).find((a: any) => a.key === 'didit_approval_overruled');
    expect(alert.fingerprint).toBe('10+');
    expect(alert.urgency).toBe('urgent');
  });

  it('does not page anyone urgently because a stranger posted to the public endpoint', async () => {
    const { svc, raised, refusals } = quiet();
    refusals.couldNotAuthenticate('signature does not match the bytes that arrived');
    await svc.checkAndAlert();
    const alert = raised.flatMap((r) => r.list).find((a: any) => a.key === 'didit_deliveries_unauthenticated');
    expect(alert).toBeDefined();
    expect(alert.urgency).not.toBe('urgent');
  });

  it('says a provider would not answer, and says it urgently', async () => {
    const { svc, raised, refusals } = quiet();
    refusals.providerFailed('identity verification could not be started');
    await svc.checkAndAlert();
    const alert = raised.flatMap((r) => r.list).find((a: any) => a.key === 'didit_provider_unreachable');
    expect(alert).toBeDefined();
    expect(alert.urgency).toBe('urgent');
  });

  it('does not call its own configured ceiling a provider failure', async () => {
    const { svc, raised, refusals } = quiet();
    refusals.budgetExhausted('this anchor has already opened 200 verifications in the last day, which is its whole budget');
    await svc.checkAndAlert();
    const keys = keyOf(raised);
    expect(keys).toContain('didit_budget_exhausted');
    expect(keys).not.toContain('didit_provider_unreachable');
  });

  it('pages a spent budget as urgently as a provider outage, because no new customer can start verification either way', async () => {
    const { svc, raised, refusals } = quiet();
    refusals.budgetExhausted('this anchor has used 200 of its 200 starts in the last day, counting attempts whose result is unknown');
    await svc.checkAndAlert();
    const alert = raised.flatMap((r) => r.list).find((a: any) => a.key === 'didit_budget_exhausted');
    expect(alert).toBeDefined();
    expect(alert.text).toBe(
      '1 customers were turned away because this anchor has used 200 of its 200 starts in the last day, counting attempts whose result is unknown. ' +
        'This is the ceiling this anchor was configured with.',
    );
    expect(alert.urgency).toBe('urgent');
  });
});

describe('a new alert reaches the operator only if its family is in scope', () => {
  it('carries the spending ceiling in the scope the monitor raises under', () => {
    expect(MONITORING_ALERT_SCOPE).toContain('didit_budget_exhausted');
    expect(MONITORING_ALERT_SCOPE).toContain('didit_provider_unreachable');
    expect(MONITORING_ALERT_SCOPE).toContain('didit_deliveries_unauthenticated');
  });

  it('every alert family this service pushes is inside the scope it raises with, so none is filtered out on the way to the webhook', () => {
    const src = readFileSync(join(__dirname, 'monitoring.service.ts'), 'utf8');
    const families = [...src.matchAll(/key:\s*['`]([a-z_]+)/g)].map((m) => m[1]);
    expect(families.length).toBeGreaterThan(5);
    for (const family of families) expect(MONITORING_ALERT_SCOPE).toContain(family);
    const sites = (src.match(/key:\s*/g) ?? []).length;
    const computed = [...src.matchAll(/key:\s*`\$\{([a-zA-Z]+)\}/g)].map((m) => m[1]);
    expect(families.length + computed.length).toBe(sites);
    expect(computed).toEqual(['kind']);
    const kinds = [...src.matchAll(/noteOverflow\('([a-z_]+)'/g)].map((m) => m[1]);
    expect(kinds.length).toBeGreaterThan(0);
    for (const kind of kinds) expect(MONITORING_ALERT_SCOPE).toContain(kind);
  });
});

describe('the platform going dark is an alert, because nothing else notices', () => {
  it('raises when no provider can be matched at all', async () => {
    const { svc } = make({ disputes: 0, releaseOverdue: 0, fiatOverdue: 0, indexerAgeMs: 1000, matchableLps: 0 });
    const alerts = await svc.buildAlerts(await svc.metrics(), new Set());
    const dark = alerts.filter((a) => a.key.startsWith('no_lp_matchable'));
    expect(dark).toHaveLength(1);
    expect(dark[0].urgency).toBe('urgent');
    expect(dark[0].fingerprint).toBe('none');
    expect(dark[0].text).toMatch(/no (liquidity )?provider/i);
  });

  it('stays silent while at least one provider can be matched', async () => {
    const { svc } = make({ disputes: 0, releaseOverdue: 0, fiatOverdue: 0, indexerAgeMs: 1000, matchableLps: 1 });
    const alerts = await svc.buildAlerts(await svc.metrics(), new Set());
    expect(alerts.filter((a) => a.key.startsWith('no_lp_matchable'))).toHaveLength(0);
  });

  it('counts providers by the same predicate the matcher uses, not by the online flag alone', async () => {
    const { svc, prisma } = make({ disputes: 0, releaseOverdue: 0, fiatOverdue: 0, indexerAgeMs: 1000, matchableLps: 0 });
    await svc.buildAlerts(await svc.metrics(), new Set());
    const where = prisma.lp.count.mock.calls[0][0].where;
    expect(where.status).toBe('APPROVED');
    expect(where.online).toBe(true);
    expect(where.lastHeartbeatAt.gt).toBeInstanceOf(Date);
    expect(where.person).toEqual(providerIdentity(true));
    expect(where.paymentMethods.some.active).toBe(true);
  });

  it('when no provider is matchable but a verified one exists, only the provider can fix it, so it is routine and has its own fingerprint', async () => {
    const { svc } = make({ disputes: 0, releaseOverdue: 0, fiatOverdue: 0, indexerAgeMs: 1000, matchableLps: 0, verifiedLps: 2 });
    const alerts = await svc.buildAlerts(await svc.metrics(), new Set());
    const dark = alerts.filter((a) => a.key === 'no_lp_matchable');
    expect(dark).toHaveLength(1);
    expect(dark[0].urgency).toBe('routine');
    expect(dark[0].fingerprint).toBe('none_online');
    expect(dark[0].text).toContain('open the provider app, sign in, switch to Online and keep it open');
    expect(dark[0].text).toContain(`${HEARTBEAT_STALE_MS / 1000} seconds`);
    expect(dark[0].text).toContain('ask whoever runs that provider wallet');
  });

  it('when not even a verified provider exists, an operator must act, so it stays urgent with the old fingerprint', async () => {
    const { svc } = make({ disputes: 0, releaseOverdue: 0, fiatOverdue: 0, indexerAgeMs: 1000, matchableLps: 0, verifiedLps: 0 });
    const alerts = await svc.buildAlerts(await svc.metrics(), new Set());
    const dark = alerts.filter((a) => a.key === 'no_lp_matchable');
    expect(dark).toHaveLength(1);
    expect(dark[0].urgency).toBe('urgent');
    expect(dark[0].fingerprint).toBe('none');
    expect(dark[0].text).toContain('identity check');
    expect(dark[0].text).toContain('opening a provider app will not be enough to fix it');
    expect(dark[0].text).not.toContain('seconds');
  });

  it('counts the second time without the online and heartbeat clauses and with every other clause the matcher uses', async () => {
    const { svc, prisma } = make({ disputes: 0, releaseOverdue: 0, fiatOverdue: 0, indexerAgeMs: 1000, matchableLps: 0, verifiedLps: 1 });
    await svc.buildAlerts(await svc.metrics(), new Set());
    const [first, second] = prisma.lp.count.mock.calls.map((c: any) => c[0].where);
    expect(prisma.lp.count).toHaveBeenCalledTimes(2);
    expect(second).not.toHaveProperty('online');
    expect(second).not.toHaveProperty('lastHeartbeatAt');
    const { online, lastHeartbeatAt, ...rest } = first;
    expect(second).toEqual(rest);
  });

  it('does not count a second time while somebody is matchable', async () => {
    const { svc, prisma } = make({ disputes: 0, releaseOverdue: 0, fiatOverdue: 0, indexerAgeMs: 1000, matchableLps: 1 });
    await svc.buildAlerts(await svc.metrics(), new Set());
    expect(prisma.lp.count).toHaveBeenCalledTimes(1);
  });

  it('reads the persisted age under the fingerprint of the branch it raises', async () => {
    const row = { fingerprint: 'none_online', firstSeenAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000), sendCount: 12 };
    const { svc } = make({ disputes: 0, releaseOverdue: 0, fiatOverdue: 0, indexerAgeMs: 1000, matchableLps: 0, verifiedLps: 1, alertHistoryRow: row });
    const alerts = await svc.buildAlerts(await svc.metrics(), new Set());
    const dark = alerts.find((a) => a.key === 'no_lp_matchable');
    expect(dark!.fingerprint).toBe('none_online');
    expect(dark!.text).toContain('3 days');
    const { svc: other } = make({ disputes: 0, releaseOverdue: 0, fiatOverdue: 0, indexerAgeMs: 1000, matchableLps: 0, verifiedLps: 0, alertHistoryRow: row });
    const urgent = (await other.buildAlerts(await other.metrics(), new Set())).find((a) => a.key === 'no_lp_matchable');
    expect(urgent!.fingerprint).toBe('none');
    expect(urgent!.text).not.toContain('3 days');
  });

  it('pages when the second count cannot be read, rather than reporting either branch', async () => {
    const { svc } = make({ disputes: 0, releaseOverdue: 0, fiatOverdue: 0, indexerAgeMs: 1000, matchableLps: 0, verifiedLps: 'throws' });
    const incomplete = new Set<string>();
    const alerts = await svc.buildAlerts(await svc.metrics(), incomplete);
    const blind = alerts.filter((a) => a.key === 'no_lp_matchable');
    expect(incomplete.has('no_lp_matchable')).toBe(true);
    expect(blind).toHaveLength(1);
    expect(blind[0].fingerprint).toBe('unreadable');
  });

  it('counts with the screening requirement of the config, not a constant', async () => {
    const { svc, prisma } = make({ disputes: 0, releaseOverdue: 0, fiatOverdue: 0, indexerAgeMs: 1000, matchableLps: 0, kycRequireAml: false });
    await svc.buildAlerts(await svc.metrics(), new Set());
    expect(prisma.lp.count.mock.calls[0][0].where.person).toEqual(providerIdentity(false));
  });

  it('pages when it cannot tell, rather than reporting the platform healthy', async () => {
    const { svc } = make({ disputes: 0, releaseOverdue: 0, fiatOverdue: 0, indexerAgeMs: 1000, matchableLps: 'throws' });
    const incomplete = new Set<string>();
    const alerts = await svc.buildAlerts(await svc.metrics(), incomplete);
    expect(incomplete.has('no_lp_matchable')).toBe(true);
    const blind = alerts.filter((a) => a.key.startsWith('no_lp_matchable'));
    expect(blind).toHaveLength(1);
    expect(blind[0].urgency).toBe('urgent');
    expect(blind[0].fingerprint).toBe('unreadable');
  });

  it('does not borrow the "none" branch\'s age when it goes blind instead, even though both branches share one row', async () => {
    const { svc } = make({
      disputes: 0,
      releaseOverdue: 0,
      fiatOverdue: 0,
      indexerAgeMs: 1000,
      matchableLps: 'throws',
      alertHistoryRow: { fingerprint: 'none', firstSeenAt: new Date(Date.now() - 6 * 24 * 60 * 60 * 1000), sendCount: 29 },
    });
    const alerts = await svc.buildAlerts(await svc.metrics(), new Set());
    const blind = alerts.find((a) => a.key === 'no_lp_matchable');
    expect(blind!.fingerprint).toBe('unreadable');
    expect(blind!.text).not.toContain('6 days');
    expect(blind!.text).not.toContain('29');
    expect(blind!.text).not.toMatch(/first noticed/);
  });

  it('states how long the outage has lasted and how many times it has already been sent, from the persisted alert state', async () => {
    const { svc } = make({
      disputes: 0,
      releaseOverdue: 0,
      fiatOverdue: 0,
      indexerAgeMs: 1000,
      matchableLps: 0,
      alertHistoryRow: { fingerprint: 'none', firstSeenAt: new Date(Date.now() - 6 * 24 * 60 * 60 * 1000), sendCount: 29 },
    });
    const alerts = await svc.buildAlerts(await svc.metrics(), new Set());
    const dark = alerts.find((a) => a.key === 'no_lp_matchable');
    expect(dark!.text).toContain('6 days');
    expect(dark!.text).toContain('29');
  });

  it('reads sensibly on the very first tick the platform goes dark, never "for 0 seconds"', async () => {
    const { svc } = make({
      disputes: 0,
      releaseOverdue: 0,
      fiatOverdue: 0,
      indexerAgeMs: 1000,
      matchableLps: 0,
      alertHistoryRow: null,
    });
    const alerts = await svc.buildAlerts(await svc.metrics(), new Set());
    const dark = alerts.find((a) => a.key === 'no_lp_matchable');
    expect(dark!.text).not.toMatch(/0 seconds/);
    expect(dark!.text).toMatch(/just now/);
  });

  it('says the outage started just now on the first tick it is genuinely dark, rather than borrowing the age of the blind period that preceded it under the same key', async () => {
    const { svc } = make({
      disputes: 0,
      releaseOverdue: 0,
      fiatOverdue: 0,
      indexerAgeMs: 1000,
      matchableLps: 0,
      alertHistoryRow: {
        fingerprint: 'unreadable',
        firstSeenAt: new Date(Date.now() - 6 * 24 * 60 * 60 * 1000),
        sendCount: 29,
      },
    });
    const alerts = await svc.buildAlerts(await svc.metrics(), new Set());
    const dark = alerts.find((a) => a.key === 'no_lp_matchable');
    expect(dark!.fingerprint).toBe('none');
    expect(dark!.text).toContain('first noticed just now');
    expect(dark!.text).not.toContain('6 days');
    expect(dark!.text).not.toContain('29');
  });

  it('survives a restart: two independently constructed services backed by the same database row report the same age', async () => {
    const row = { fingerprint: 'none', firstSeenAt: new Date(Date.now() - 3 * 60 * 60 * 1000), sendCount: 7 };
    const before = make({ disputes: 0, releaseOverdue: 0, fiatOverdue: 0, indexerAgeMs: 1000, matchableLps: 0, alertHistoryRow: row });
    const afterRestart = make({ disputes: 0, releaseOverdue: 0, fiatOverdue: 0, indexerAgeMs: 1000, matchableLps: 0, alertHistoryRow: row });
    const beforeAlerts = await before.svc.buildAlerts(await before.svc.metrics(), new Set());
    const afterAlerts = await afterRestart.svc.buildAlerts(await afterRestart.svc.metrics(), new Set());
    const beforeText = beforeAlerts.find((a) => a.key === 'no_lp_matchable')!.text;
    const afterText = afterAlerts.find((a) => a.key === 'no_lp_matchable')!.text;
    expect(afterText).toBe(beforeText);
    expect(afterText).toContain('3 hours');
  });

  it('never turns a clock going backwards into a negative or nonsense duration', async () => {
    const { svc } = make({
      disputes: 0,
      releaseOverdue: 0,
      fiatOverdue: 0,
      indexerAgeMs: 1000,
      matchableLps: 0,
      alertHistoryRow: { fingerprint: 'none', firstSeenAt: new Date(Date.now() + 999_000), sendCount: 2 },
    });
    const alerts = await svc.buildAlerts(await svc.metrics(), new Set());
    const dark = alerts.find((a) => a.key === 'no_lp_matchable');
    expect(dark!.text).not.toMatch(/-\d/);
  });

  it('keeps the caveat about what this check ignores when the age is added', async () => {
    const { svc } = make({
      disputes: 0,
      releaseOverdue: 0,
      fiatOverdue: 0,
      indexerAgeMs: 1000,
      matchableLps: 0,
      alertHistoryRow: { fingerprint: 'none', firstSeenAt: new Date(Date.now() - 60_000), sendCount: 1 },
    });
    const alerts = await svc.buildAlerts(await svc.metrics(), new Set());
    const dark = alerts.find((a) => a.key === 'no_lp_matchable');
    expect(dark!.text).toContain('This alert does not check stake or order size.');
    expect(dark!.text).toContain('If it clears and orders are still refused');
  });

  it('a failure to read the alert history does not get mistaken for the LP query failing, and the alert stays the confident "none" alert', async () => {
    const { svc } = make({
      disputes: 0,
      releaseOverdue: 0,
      fiatOverdue: 0,
      indexerAgeMs: 1000,
      matchableLps: 0,
      alertHistoryRow: 'throws',
    });
    const alerts = await svc.buildAlerts(await svc.metrics(), new Set());
    const dark = alerts.find((a) => a.key === 'no_lp_matchable');
    expect(dark!.fingerprint).toBe('none');
    expect(dark!.text).not.toContain('the count of matchable liquidity providers could not be read');
    expect(dark!.text).toMatch(/could not be read/);
  });

  it('still raises every other family when the delivery queue cannot be counted', async () => {
    const { svc, alerts, raised } = make({
      disputes: 1,
      releaseOverdue: 0,
      fiatOverdue: 0,
      indexerAgeMs: 1000,
      stuckCounts: 'throws',
    });
    await svc.checkAndAlert();

    expect(alerts.raise).toHaveBeenCalledTimes(1);
    expect(raised[0].list.some((a: any) => a.key === 'open_dispute:d0')).toBe(true);
    expect(raised[0].incomplete.has('delivery_failing')).toBe(true);
    expect(raised[0].list.some((a: any) => a.key === 'delivery_failing')).toBe(false);
  });
});

describe('a check that cannot read its input says so out loud in the same tick', () => {
  it('marking a family incomplete is not a signal: its only reader withholds a false all-clear, so blindness that raises nothing reaches nobody', async () => {
    const src = readFileSync(join(__dirname, 'alerts.service.ts'), 'utf8');
    const readers = src.split('\n').filter((l) => /incomplete\.has\(/.test(l));
    expect(readers).toHaveLength(1);
    expect(readers[0]).toContain('filter');
  });

  it('when its own metrics cannot be read it raises the blindness rather than returning, because a bare return also drops the fifteen-minute reminder of every standing urgent alert', async () => {
    const { svc, alerts, raised, prisma } = make({
      disputes: 0,
      releaseOverdue: 0,
      fiatOverdue: 0,
      indexerAgeMs: 5000,
    });
    prisma.order.groupBy = jest.fn().mockRejectedValue(new Error('metrics db down'));
    await svc.checkAndAlert();
    expect(alerts.raise).toHaveBeenCalledTimes(1);
    expect(raised[0].list.map((a: any) => a.key)).toEqual(['monitoring_blind']);
    expect(raised[0].list[0].fingerprint).toBe('all');
    expect(raised[0].list[0].urgency).toBe('urgent');
    expect(raised[0].list[0].text).toContain('metrics db down');
    expect([...raised[0].incomplete].sort()).toEqual([...MONITORING_ALERT_SCOPE].sort());
  });

  it('a family that went blind and raised nothing of its own is named in one roll-up alert, not one alert per family', async () => {
    const { svc, raised } = make({
      disputes: 0,
      releaseOverdue: 0,
      fiatOverdue: 0,
      indexerAgeMs: 1000,
      stuckCounts: 'throws',
    });
    await svc.checkAndAlert();
    const rollups = raised[0].list.filter((a: any) => a.key === 'monitoring_blind');
    expect(rollups).toHaveLength(1);
    expect(rollups[0].fingerprint).toBe('delivery_failing');
    expect(rollups[0].text).toContain('delivery_failing');
    expect(raised[0].incomplete.has('delivery_failing')).toBe(true);
  });

  it('the roll-up is prepended and urgent, because fitToBudget breaks at the first alert that does not fit and a stable sort would leave a routine one behind every urgent', async () => {
    const { svc, raised } = make({
      disputes: 0,
      releaseOverdue: 0,
      fiatOverdue: 0,
      indexerAgeMs: 1000,
      matchableLps: 0,
      stuckCounts: 'throws',
    });
    await svc.checkAndAlert();
    expect(raised[0].list[0].key).toBe('monitoring_blind');
    expect(raised[0].list[0].urgency).toBe('urgent');
    expect(raised[0].list.some((a: any) => a.key === 'no_lp_matchable')).toBe(true);
    expect(byUrgencyFirst(raised[0].list)[0].key).toBe('monitoring_blind');
  });

  it('a family that went blind but said so itself is left out of the roll-up, so the operator is not told the same thing twice', async () => {
    const { svc, raised } = make({
      disputes: 0,
      releaseOverdue: 0,
      fiatOverdue: 0,
      indexerAgeMs: 1000,
      matchableLps: 'throws',
      stuckCounts: 'throws',
    });
    await svc.checkAndAlert();
    const rollup = raised[0].list.find((a: any) => a.key === 'monitoring_blind');
    expect(raised[0].incomplete.has('no_lp_matchable')).toBe(true);
    expect(rollup.fingerprint).toBe('delivery_failing');
    expect(rollup.text).not.toContain('no_lp_matchable');
  });

  it('a tick that read everything raises no roll-up at all', async () => {
    const { svc, raised } = make({
      disputes: 0,
      releaseOverdue: 0,
      fiatOverdue: 0,
      indexerAgeMs: 1000,
    });
    await svc.checkAndAlert();
    expect(raised[0].incomplete.size).toBe(0);
    expect(raised[0].list).toEqual([]);
  });
});

describe('a funded order past its deadline is described without claiming the fiat is unpaid, because the same alert fires for a depositor who paid and a provider who has not yet confirmed', () => {
  const quiet = { disputes: 0, releaseOverdue: 0, indexerAgeMs: 1000 };

  it('says the order is still FUNDED and the fiat has not been marked as paid, exactly, for a withdrawal', async () => {
    const { svc, raised } = make({ ...quiet, fiatOverdue: 1, fiatRows: [{ id: 'f0', tradeId: 'tf0', flow: 'WITHDRAW', payDeadline: 1n, confirmDeadline: 2n, disputeAt: null, createdAt: new Date() }] });
    await svc.checkAndAlert();
    const alert = raised[0].list.find((a: any) => a.key === 'fiat_payment_overdue:f0');
    expect(alert).toMatchObject({ fingerprint: 'f0', urgency: 'routine' });
    expect(alert.text).toBe(
      'order f0 (trade tf0) is still FUNDED past its deadline — the fiat has not been marked as paid',
    );
  });

  it('never calls the fiat unpaid, in the per-order alert or in the truncation notice', async () => {
    const { svc, raised } = make({ ...quiet, fiatOverdue: 1 });
    await svc.checkAndAlert();
    expect(raised[0].list.map((a: any) => a.text).join(' ')).not.toMatch(/unpaid/i);

    const full = make({ ...quiet, fiatOverdue: ALERT_SAMPLE_LIMIT });
    await full.svc.checkAndAlert();
    const notice = full.raised[0].list.find((a: any) => a.key === 'fiat_payment_overdue:overflow');
    expect(notice.text).toBe(
      `at least ${ALERT_SAMPLE_LIMIT} orders still FUNDED past their deadline — the list is truncated and nothing in this family will be reported as cleared until it is not`,
    );
  });
});

describe('a deposit past its pay deadline tells the operator until when it can still be marked', () => {
  const quiet = { disputes: 0, releaseOverdue: 0, indexerAgeMs: 1000 };
  const T0 = Date.UTC(2026, 11, 19, 12, 0, 0);
  const deposit = (id: string, pay: number, confirm: number) => ({
    id, tradeId: `t${id}`, flow: 'TOP_UP', payDeadline: BigInt(pay), confirmDeadline: BigInt(confirm), disputeAt: null, createdAt: new Date(),
  });
  const A = (id: string, until: string) =>
    `order ${id} (trade t${id}) is a deposit past its pay deadline, and the rupiah is not marked as paid. It can be marked until ${until}. ` +
    'Ask the customer for the transfer receipt. Press "Mark as paid on chain" on this order in the console only if the receipt shows the right amount and reference, never because nobody answered. ' +
    'The provider can also confirm receipt until then. If nobody does, the USDC can go back to the provider; after that the customer can open a dispute, for a limited time.';
  const B = (id: string, until: string) =>
    `order ${id} (trade t${id}) is a deposit that was not marked as paid. The time for it ended on ${until}, so nobody can mark it now. ` +
    'The USDC can go back to the provider, but this has not happened yet: check auto-refund. ' +
    'If the customer says they paid, ask them to keep the receipt. They can open a dispute only after the refund, and only for a limited time.';
  let spy: jest.SpyInstance;
  afterEach(() => spy.mockRestore());
  const textOf = async (rows: any[], nowMs: number, id: string) => {
    spy = jest.spyOn(Date, 'now').mockReturnValue(nowMs);
    const { svc, raised } = make({ ...quiet, fiatOverdue: rows.length, fiatRows: rows });
    await svc.checkAndAlert();
    return raised[0].list.find((a: any) => a.key === `fiat_payment_overdue:${id}`);
  };
  const sec = (ms: number) => Math.floor(ms / 1000);

  it('names the hour after the pay deadline when that comes first, and says it can still be marked up to that second', async () => {
    const pay = sec(T0) - 600;
    const until = (pay + 3600) * 1000;
    const alert = await textOf([deposit('d0', pay, pay + 7200)], until, 'd0');
    expect(alert).toMatchObject({ fingerprint: 'd0', urgency: 'routine' });
    expect(alert.text).toBe(A('d0', '19 Dec 2026, 12:50 UTC'));
  });

  it('switches to the time-is-past text one second later', async () => {
    const pay = sec(T0) - 600;
    const alert = await textOf([deposit('d0', pay, pay + 7200)], (pay + 3600) * 1000 + 1000, 'd0');
    expect(alert.text).toBe(B('d0', '19 Dec 2026, 12:50 UTC'));
  });

  it('names the confirm deadline when that comes first', async () => {
    const pay = sec(T0) - 600;
    const confirm = pay + 1800;
    const at = await textOf([deposit('d0', pay, confirm)], confirm * 1000, 'd0');
    expect(at.text).toBe(A('d0', '19 Dec 2026, 12:20 UTC'));
    spy.mockRestore();
    const after = await textOf([deposit('d0', pay, confirm)], confirm * 1000 + 1000, 'd0');
    expect(after.text).toBe(B('d0', '19 Dec 2026, 12:20 UTC'));
  });

  it('gives the full text to every order, so a later order is never sent without its advice', async () => {
    const pay = sec(T0) - 600;
    spy = jest.spyOn(Date, 'now').mockReturnValue((pay + 3600) * 1000);
    const { svc, raised } = make({ ...quiet, fiatOverdue: 2, fiatRows: [deposit('d0', pay, pay + 7200), deposit('d1', pay, pay + 7200)] });
    await svc.checkAndAlert();
    const texts = raised[0].list.filter((a: any) => a.key.startsWith('fiat_payment_overdue:d')).map((a: any) => a.text);
    expect(texts).toEqual([A('d0', '19 Dec 2026, 12:50 UTC'), A('d1', '19 Dec 2026, 12:50 UTC')]);
  });

  it('several orders over the message limit are cut by the budget whole, never shortened', async () => {
    const pay = sec(T0) - 600;
    const uuid = (n: number) => `${String(n).padStart(8, '0')}-aaaa-bbbb-cccc-dddddddddddd`;
    const big = [0, 1, 2, 3, 4].map((n) => ({ ...deposit(uuid(n), pay, pay + 7200), tradeId: `${n}`.repeat(64) }));
    spy = jest.spyOn(Date, 'now').mockReturnValue((pay + 3600) * 1000);
    const { svc, raised } = make({ ...quiet, fiatOverdue: 5, fiatRows: big });
    await svc.checkAndAlert();
    const alerts = raised[0].list.filter((a: any) => a.key.startsWith('fiat_payment_overdue:0'));
    expect(alerts).toHaveLength(5);
    const { included, omitted } = fitToBudget(alerts);
    expect(included.map((a: any) => a.text.length)).toEqual([595, 595, 595]);
    expect(included.map((a: any) => a.text)).toEqual(big.slice(0, 3).map((o) => A(o.id, '19 Dec 2026, 12:50 UTC').replace(`(trade t${o.id})`, `(trade ${o.tradeId})`)));
    expect(omitted).toBe(2);
  });

  it('treats the whole second of the last markable time as still markable, as the console does', async () => {
    const pay = sec(T0) - 600;
    const until = (pay + 3600) * 1000;
    expect((await textOf([deposit('d0', pay, pay + 7200)], until + 999, 'd0')).text).toBe(A('d0', '19 Dec 2026, 12:50 UTC'));
    spy.mockRestore();
    expect((await textOf([deposit('d0', pay, pay + 7200)], until + 1000, 'd0')).text).toBe(B('d0', '19 Dec 2026, 12:50 UTC'));
  });
});

describe('dispute alerts follow the hearing rule', () => {
  const PASSED = ' It is settled, and no stake payment is possible any more: that ended on 23 Dec 2026, 10:33 UTC at the latest. A verdict is still needed, but it moves no USDC.';
  const HOUR = 60 * 60 * 1000;
  const now = Date.UTC(2026, 11, 19, 12);
  const SETTLED = new Date(Date.UTC(2026, 11, 19, 10, 33, 20));
  const sec = (ms: number) => BigInt(Math.floor(ms / 1000));
  let spy: jest.SpyInstance;
  beforeEach(() => { spy = jest.spyOn(Date, 'now').mockReturnValue(now); });
  afterEach(() => spy.mockRestore());

  const raise = async (extra: Record<string, unknown>, disputeAt: Date | null, count = 1) => {
    const { svc, raised, prisma } = make({ disputes: count, disputeAt, releaseOverdue: 0, fiatOverdue: 0, indexerAgeMs: 1000 });
    prisma.order.findMany = jest
      .fn()
      .mockResolvedValueOnce(Array.from({ length: count }, (_, i) => ({ id: `d${i}`, tradeId: `td${i}`, disputeAt, createdAt: new Date(now), ...extra })))
      .mockResolvedValue([]);
    await svc.checkAndAlert();
    return { alerts: raised[0].list.filter((a: any) => a.key.startsWith('open_dispute:')), prisma };
  };

  const ROUTINE = 'order d0 (trade td0) is disputed. Ask both sides now, unless the e-mail thread shows it was done. Write the answer time there.';

  it('asks for both sides on every routine line, and adds no date for an unsettled order', async () => {
    const { alerts } = await raise({ settledAt: null, postSettleDeadline: null }, new Date(now - HOUR));
    expect(alerts[0].text).toBe(ROUTINE);
  });

  it('names the contract ceiling, post-settle deadline plus 72 hours, to the minute in UTC', async () => {
    const { alerts } = await raise({ settledAt: SETTLED, postSettleDeadline: sec(SETTLED.getTime() + 24 * HOUR) }, new Date(now - HOUR));
    expect(alerts[0].text).toBe(`${ROUTINE} It is settled: if the provider has the USDC, a stake payment is possible until 23 Dec 2026, 10:33 UTC at the latest.`);
  });

  it('gives an earlier date when the trade window was shorter than 24 hours', async () => {
    const { alerts } = await raise({ settledAt: SETTLED, postSettleDeadline: sec(SETTLED.getTime() + 6 * HOUR) }, new Date(now - HOUR));
    expect(alerts[0].text).toContain('until 22 Dec 2026, 16:33 UTC at the latest.');
  });

  it('falls back to settlement plus 96 hours only when the post-settle deadline is empty', async () => {
    const { alerts } = await raise({ settledAt: SETTLED, postSettleDeadline: null }, new Date(now - HOUR));
    expect(alerts[0].text).toContain('until 23 Dec 2026, 10:33 UTC at the latest.');
  });

  it('writes no date sentence when both are empty', async () => {
    const { alerts } = await raise({ settledAt: null, postSettleDeadline: null }, new Date(now - HOUR));
    expect(alerts[0].text).not.toContain('settled');
  });

  it('puts the settled sentence on every overdue dispute and the advice once, after the first line', async () => {
    const { alerts } = await raise({ settledAt: SETTLED, postSettleDeadline: sec(SETTLED.getTime() + 24 * HOUR) }, new Date(now - 30 * HOUR), 3);
    const settled = 'It is settled: if the provider has the USDC, a stake payment is possible until 23 Dec 2026, 10:33 UTC at the latest.';
    for (const a of alerts) expect(a.text).toContain(`nobody has resolved it. ${settled}`);
    expect(alerts.filter((a: any) => a.text.includes('Steps: ADR 0061, decision 2.'))).toHaveLength(1);
    expect(alerts[0].text).toContain(`${settled} Ask the resolver first:`);
  });

  const CEILING = SETTLED.getTime() + 24 * HOUR + 72 * 1000 * 60 * 60;
  const settledRow = { settledAt: SETTLED, postSettleDeadline: sec(SETTLED.getTime() + 24 * HOUR) };

  it('says the time has passed one millisecond after the limit', async () => {
    spy.mockReturnValue(CEILING + 1);
    const { alerts } = await raise(settledRow, new Date(CEILING - 50 * HOUR));
    expect(alerts[0].text).toContain(PASSED);
    expect(alerts[0].text).not.toContain('is possible until');
  });

  it('still says the old sentence exactly at the limit', async () => {
    spy.mockReturnValue(CEILING);
    const { alerts } = await raise(settledRow, new Date(CEILING - 50 * HOUR));
    expect(alerts[0].text).toContain('is possible until 23 Dec 2026, 10:33 UTC at the latest.');
    expect(alerts[0].text).not.toContain(PASSED);
  });

  it('judges each dispute by its own limit in one batch', async () => {
    spy.mockReturnValue(CEILING + 1);
    const { svc, raised, prisma } = make({ disputes: 2, disputeAt: new Date(CEILING - 50 * HOUR), releaseOverdue: 0, fiatOverdue: 0, indexerAgeMs: 1000 });
    const later = new Date(SETTLED.getTime() + 10 * HOUR);
    const row = (i: number, settledAt: Date) => ({ id: `d${i}`, tradeId: `td${i}`, disputeAt: new Date(CEILING - 50 * HOUR), createdAt: new Date(now), settledAt, postSettleDeadline: sec(settledAt.getTime() + 24 * HOUR) });
    prisma.order.findMany = jest.fn().mockResolvedValueOnce([row(0, SETTLED), row(1, later)]).mockResolvedValue([]);
    await svc.checkAndAlert();
    const [first, second] = raised[0].list.filter((a: any) => a.key.startsWith('open_dispute:'));
    expect(first.text).toContain('no stake payment is possible any more');
    expect(second.text).toContain('a stake payment is possible until 23 Dec 2026, 20:33 UTC at the latest.');
  });

  it('carries no date on the 30-day line', async () => {
    const { alerts } = await raise({ settledAt: SETTLED, postSettleDeadline: sec(SETTLED.getTime() + 24 * HOUR) }, new Date(now - 30 * 24 * HOUR));
    expect(alerts[0].text).toContain('disputed for 30 days');
    expect(alerts[0].text).not.toContain('It is settled');
    expect(alerts[0].text).not.toContain('UTC');
  });

  it('keeps two settled urgent disputes inside the alert text budget', async () => {
    const { svc, raised, prisma } = make({ disputes: 2, disputeAt: new Date(now - 30 * HOUR), releaseOverdue: 0, fiatOverdue: 0, indexerAgeMs: 1000 });
    const row = (i: number) => ({ id: `${i}`.repeat(36).slice(0, 36), tradeId: `${i}`.repeat(64).slice(0, 64), disputeAt: new Date(now - 30 * HOUR), createdAt: new Date(now), settledAt: SETTLED, postSettleDeadline: sec(SETTLED.getTime() + 24 * HOUR) });
    prisma.order.findMany = jest.fn().mockResolvedValueOnce([row(1), row(2)]).mockResolvedValue([]);
    await svc.checkAndAlert();
    const length = raised[0].list.filter((a: any) => a.key.startsWith('open_dispute:')).map((a: any) => a.text).join(' · ').length;
    expect(length).toBeGreaterThan(900);
    expect(length).toBeLessThan(ALERT_TEXT_BUDGET)
  });

  it('asks the database for both fields', async () => {
    const { prisma } = await raise({}, new Date(now - HOUR));
    const select = (prisma.order.findMany as jest.Mock).mock.calls[0][0].select;
    expect(select.settledAt).toBe(true);
    expect(select.postSettleDeadline).toBe(true);
  });
});
