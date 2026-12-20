import { Alert, AlertsService, URGENT_REMINDER_INTERVAL_MS } from './alerts.service';
import { MONITORING_ALERT_SCOPE } from './monitoring.service';

const START = Date.parse('2026-12-19T00:00:00Z');
const TICK = 5 * 60 * 1000;

function harness() {
  let rows: any[] = [];
  const alertState = {
    findMany: jest.fn(async () => rows),
    deleteMany: jest.fn(async ({ where }: any) => {
      rows = rows.filter((r) => !where.key.in.includes(r.key));
      return { count: 0 };
    }),
    createMany: jest.fn(async ({ data }: any) => {
      rows = rows.concat(data);
      return { count: data.length };
    }),
  };
  const prisma: any = { alertState, $transaction: jest.fn(async (fn: any) => fn({ alertState })) };
  const messages: { at: number; text: string }[] = [];
  const outbox: any = {
    register: jest.fn(),
    enqueue: jest.fn(async (_c: any, job: any) => {
      messages.push({ at: current, text: job.payload.text });
    }),
  };
  let current = START;
  const svc = new AlertsService(prisma, { alertWebhookUrl: 'https://hook.invalid/x' } as any, outbox);
  const tick = async (t: number, alerts: Alert[]) => {
    current = t;
    return svc.raise(MONITORING_ALERT_SCOPE, alerts, new Set(), new Date(t));
  };
  return { tick, messages };
}

const dispute = (i: number): Alert => ({
  key: `open_dispute:d${i}`,
  fingerprint: 'day',
  urgency: 'urgent',
  text: `order d${i} (trade ${'a'.repeat(64)}) has been disputed for 30 hours and nobody has resolved it.${i === 0 ? ' ' + 'x'.repeat(314) : ''}`,
});
const urgent = (key: string): Alert => ({ key, fingerprint: 'f', urgency: 'urgent', text: `${key} needs action ${'y'.repeat(120)}` });
const routine = (key: string): Alert => ({ key, fingerprint: 'f', urgency: 'routine', text: `${key} FYI` });

async function run(extra: (t: number) => Alert[], hours = 24, disputes = 20) {
  const h = harness();
  const firstSeen = new Map<string, number>();
  const lastSent = new Map<string, number>();
  const gaps = new Map<string, number>();
  for (let t = START; t < START + hours * 3600_000; t += TICK) {
    const list = [...Array.from({ length: disputes }, (_, i) => dispute(i)), ...extra(t)];
    list.forEach((a) => firstSeen.has(a.key) || firstSeen.set(a.key, t));
    const { sent } = await h.tick(t, list);
    for (const a of sent) {
      const before = lastSent.get(a.key) ?? firstSeen.get(a.key)!;
      gaps.set(a.key, Math.max(gaps.get(a.key) ?? 0, t - before));
      lastSent.set(a.key, t);
    }
  }
  return { firstSeen, lastSent, gaps };
}

describe('twenty overdue disputes do not starve what comes after them', () => {
  it('first sends a new urgent alert within one tick of it appearing', async () => {
    const h = harness();
    const appears = START + 3 * 3600_000;
    let at = -1;
    for (let t = START; t < START + 6 * 3600_000; t += TICK) {
      const list = [...Array.from({ length: 20 }, (_, i) => dispute(i)), ...(t >= appears ? [urgent('indexer_stalled')] : [])];
      const { sent } = await h.tick(t, list);
      if (at < 0 && sent.some((a) => a.key === 'indexer_stalled')) at = t;
    }
    expect(at).toBe(appears);
  });

  it('keeps repeating every dispute, none is left out for good', async () => {
    const { gaps, lastSent } = await run(() => [urgent('indexer_stalled')]);
    for (let i = 0; i < 20; i++) expect(lastSent.has(`open_dispute:d${i}`)).toBe(true);
    for (let i = 0; i < 20; i++) expect(gaps.get(`open_dispute:d${i}`)!).toBeLessThan(2 * 3600_000);
  });

  it('sends a routine alert within 15 minutes of its turn while disputes fill the messages', async () => {
    const appears = START + 3 * 3600_000;
    const h = harness();
    let at = -1;
    for (let t = START; t < START + 6 * 3600_000; t += TICK) {
      const list = [...Array.from({ length: 20 }, (_, i) => dispute(i)), ...(t >= appears ? [routine('anchor_identity')] : [])];
      const { sent } = await h.tick(t, list);
      if (at < 0 && sent.some((a) => a.key === 'anchor_identity')) at = t;
    }
    expect(at).toBeGreaterThanOrEqual(0);
    expect(at - appears).toBeLessThanOrEqual(URGENT_REMINDER_INTERVAL_MS);
  });
});
