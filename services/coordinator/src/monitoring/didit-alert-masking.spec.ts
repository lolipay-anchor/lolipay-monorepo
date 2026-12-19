import { HEARTBEAT_STALE_MS, providerIdentity } from '../matching/matching.service';
import { MonitoringService, MONITORING_ALERT_SCOPE } from './monitoring.service';
import { DiditRefusalsService } from './didit-refusals.service';
import { byUrgencyFirst } from './alerts.service';
import { ALERT_SAMPLE_LIMIT } from './monitoring.conditions';
import { readFileSync } from 'fs';
import { join } from 'path';

function rows(prefix: string, n: number) {
  return Array.from({ length: n }, (_, i) => ({
    id: `${prefix}${i}`,
    tradeId: `t${prefix}${i}`,
    disputeAt: new Date(),
    createdAt: new Date(),
  }));
}

function make(opts: {
  disputes: number;
  releaseOverdue: number;
  fiatOverdue: number;
  indexerAgeMs: number | null;
  webhook?: string;
  kycRequireAml?: boolean;
  matchableLps?: number | 'throws';
  verifiedLps?: number | 'throws';
  stuckCounts?: 'throws';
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
        .mockResolvedValueOnce(rows('d', opts.disputes))
        .mockResolvedValueOnce(rows('r', opts.releaseOverdue))
        .mockResolvedValueOnce(rows('f', opts.fiatOverdue))
        .mockResolvedValue([]),
    },
    config: { findUnique: jest.fn().mockResolvedValue(null) },
    indexerState: {
      findUnique: jest.fn().mockResolvedValue(
        opts.indexerAgeMs == null ? null : { updatedAt: new Date(Date.now() - opts.indexerAgeMs) },
      ),
    },
    kycVerification: { count: jest.fn().mockResolvedValue(0) },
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

import { AlertsService } from './alerts.service';
function rig() {
  let rows: any[] = [];
  const posts: string[] = [];
  const state = {
    findMany: async () => rows.map((r) => ({ ...r })),
    deleteMany: async (a: any) => { rows = rows.filter((r) => !a.where.key.in.includes(r.key)); },
    createMany: async (a: any) => { rows.push(...a.data); },
  };
  const prisma: any = { alertState: state, kycVerification: { count: async () => 0 } };
  prisma.$transaction = async (f: any) => f(prisma);
  const outbox: any = { register() {}, enqueue: async (_t: any, j: any) => { posts.push(j.payload.text); } };
  const alerts = new AlertsService(prisma, { alertWebhookUrl: 'https://x.invalid' } as any, outbox);
  const refusals = new DiditRefusalsService();
  return { alerts, refusals, posts, prisma };
}
async function tick(r: any, refusals: DiditRefusalsService, at: number) {
  jest.setSystemTime(at);
  const q: any = make({ disputes: 0, releaseOverdue: 0, fiatOverdue: 0, indexerAgeMs: 1000 });
  (q.svc as any).diditRefusals = refusals;
  await q.svc.checkAndAlert();
  const all = q.raised.flatMap((x: any) => x.list);
  const mine = all.filter((a: any) => a.key === 'didit_out_of_session_deliveries');
  await r.alerts.raise(['didit_out_of_session_deliveries'], mine, new Set(), new Date(at));
}
const MIN = 60_000;
describe('a further dropped refusal is always sent, whatever the earlier alert state', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  async function firstPostNaming(r: any, refusals: DiditRefusalsService, id: string, t0: number, from: number) {
    for (let m = from; m <= 400; m += 5) {
      await tick(r, refusals, t0 + m * MIN);
      if (r.posts.some((p: string) => p.includes(id))) return m;
    }
    return -1;
  }

  it('names a first refusal at the next tick even after three ordinary drops were already sent', async () => {
    const r = rig(); const t0 = Date.parse('2026-12-19T00:00:00Z');
    jest.setSystemTime(t0);
    for (let i = 0; i < 3; i++) r.refusals.droppedOutOfSession('benign');
    await tick(r, r.refusals, t0);
    expect(r.posts.length).toBe(1);
    jest.setSystemTime(t0 + MIN);
    r.refusals.droppedOutOfSession('r', true, 'sess-GENUINE');
    expect(await firstPostNaming(r, r.refusals, 'sess-GENUINE', t0, 5)).toBe(5);
  });

  it('names a genuine refusal that sits between two strangers in one tick', async () => {
    const r = rig(); const t0 = Date.parse('2026-12-19T00:00:00Z');
    jest.setSystemTime(t0); r.refusals.droppedOutOfSession('r', true, 'sess-S1'); await tick(r, r.refusals, t0);
    jest.setSystemTime(t0 + MIN); r.refusals.droppedOutOfSession('r', true, 'sess-GENUINE');
    jest.setSystemTime(t0 + 2 * MIN); r.refusals.droppedOutOfSession('r', true, 'sess-S2');
    expect(await firstPostNaming(r, r.refusals, 'sess-GENUINE', t0, 5)).toBe(5);
  });

  it('sends a refusal dropped after a restart, even though the stored alert row survived', async () => {
    const r = rig(); const t0 = Date.parse('2026-12-19T00:00:00Z');
    jest.setSystemTime(t0); r.refusals.droppedOutOfSession('r', true, 'sess-S1'); await tick(r, r.refusals, t0);
    const fresh = new DiditRefusalsService();
    await tick(r, fresh, t0 + 5 * MIN);
    jest.setSystemTime(t0 + 6 * MIN); fresh.droppedOutOfSession('r', true, 'sess-GENUINE');
    expect(await firstPostNaming(r, fresh, 'sess-GENUINE', t0, 10)).toBe(10);
  });
});
