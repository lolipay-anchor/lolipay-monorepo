import { Logger } from '@nestjs/common';
import { STOOD_DOWN_LP_WHERE } from './lp-standing';
import {
  announceCancelled,
  cancelPreChainOrdersOfRefused,
  lockProviderCapacity,
} from './lp-stand-down';

type Row = { id: string; lpId: string; status: string };

const REFUSED_WHERE = STOOD_DOWN_LP_WHERE;

function build(refusedLpIds: string[], rows: Row[]) {
  const calls: string[] = [];
  const audits: any[] = [];
  const tx: any = {
    adminAudit: {
      create: jest.fn(async ({ data }: any) => {
        calls.push('audit');
        audits.push(data);
        return data;
      }),
    },
    $executeRaw: jest.fn(async () => 0),
    $queryRaw: jest.fn(async () => []),
    order: {
      findMany: jest.fn(async ({ where }: any) => {
        calls.push('order.findMany');
        const asksForStoodDown = JSON.stringify(where.lp) === JSON.stringify({ is: REFUSED_WHERE });
        return rows.filter((r) => asksForStoodDown && refusedLpIds.includes(r.lpId) && where.status.in.includes(r.status)).map((r) => ({ ...r }));
      }),
      updateManyAndReturn: jest.fn(async ({ where, data }: any) => {
        calls.push('order.updateManyAndReturn');
        const hit = rows.filter((r) => where.id.in.includes(r.id) && where.status.in.includes(r.status));
        hit.forEach((r) => Object.assign(r, data));
        return hit.map((r) => ({ ...r }));
      }),
    },
  };
  return { tx, calls, rows, audits };
}

const rowsOf = () => [
  { id: 'matched', lpId: 'lp-a', status: 'MATCHED' },
  { id: 'awaiting', lpId: 'lp-b', status: 'AWAITING_ONCHAIN' },
  { id: 'funded', lpId: 'lp-a', status: 'FUNDED' },
  { id: 'fiat-paid', lpId: 'lp-a', status: 'FIAT_PAID' },
  { id: 'disputed', lpId: 'lp-a', status: 'DISPUTED' },
  { id: 'other', lpId: 'lp-z', status: 'MATCHED' },
];

describe('the sweep cancels the pre-chain orders of every provider whose person has a refusal on record', () => {
  const refused = ['lp-a', 'lp-b'];

  it('cancels a MATCHED and an AWAITING_ONCHAIN order of every refused provider', async () => {
    const { tx, rows } = build(refused, rowsOf());
    const cancelled = await cancelPreChainOrdersOfRefused(tx);
    expect(cancelled.map((o: any) => o.id).sort()).toEqual(['awaiting', 'matched']);
    expect(rows.find((r) => r.id === 'matched')!.status).toBe('CANCELLED');
    expect(rows.find((r) => r.id === 'awaiting')!.status).toBe('CANCELLED');
  });

  it('asks for exactly the providers the gate refuses: not approved, or refused', async () => {
    const { tx } = build(refused, rowsOf());
    await cancelPreChainOrdersOfRefused(tx);
    expect(tx.order.findMany.mock.calls[0][0].where.lp).toEqual({ is: REFUSED_WHERE });
  });

  it.each(['funded', 'fiat-paid', 'disputed'])('leaves the %s order exactly as it is, because its money is on chain', async (id) => {
    const { tx, rows } = build(refused, rowsOf());
    const before = rows.find((r) => r.id === id)!.status;
    await cancelPreChainOrdersOfRefused(tx);
    expect(rows.find((r) => r.id === id)!.status).toBe(before);
  });

  it('leaves an unrefused provider’s order alone', async () => {
    const { tx, rows } = build(refused, rowsOf());
    await cancelPreChainOrdersOfRefused(tx);
    expect(rows.find((r) => r.id === 'other')!.status).toBe('MATCHED');
  });

  it('writes nothing and takes no lock when nobody is refused', async () => {
    const { tx } = build([], rowsOf());
    await expect(cancelPreChainOrdersOfRefused(tx)).resolves.toEqual([]);
    expect(tx.order.updateManyAndReturn).not.toHaveBeenCalled();
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('locks the orders it is about to cancel, in id order, before it updates them', async () => {
    const { tx } = build(refused, rowsOf());
    await cancelPreChainOrdersOfRefused(tx);
    const [strings, ids, statuses] = tx.$queryRaw.mock.calls[0];
    expect(strings.join('?')).toMatch(/ORDER BY id\s+FOR UPDATE/);
    expect(strings.join('?')).toMatch(/status::text = ANY\(/);
    expect([...ids].sort()).toEqual(['awaiting', 'matched']);
    expect(statuses).toEqual(['CREATED', 'MATCHED', 'AWAITING_ONCHAIN']);
    const at = tx.$queryRaw.mock.invocationCallOrder[0];
    expect(at).toBeGreaterThan(tx.order.findMany.mock.invocationCallOrder[0]);
    expect(at).toBeLessThan(tx.order.updateManyAndReturn.mock.invocationCallOrder[0]);
  });

  it('takes no capacity lock at all, so a slow sweep can never hold up order creation', async () => {
    const { tx } = build(refused, rowsOf());
    await cancelPreChainOrdersOfRefused(tx);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('writes the audit rows after the cancel, in the same transaction, one per cancelled order', async () => {
    const { tx, audits, calls } = build(refused, rowsOf());
    await cancelPreChainOrdersOfRefused(tx);
    expect(calls).toEqual(['order.findMany', 'order.updateManyAndReturn', 'audit', 'audit']);
    expect(audits.map((a) => a.targetId).sort()).toEqual(['awaiting', 'matched']);
    const expected: Record<string, { before: string; lpId: string }> = {
      matched: { before: 'MATCHED', lpId: 'lp-a' },
      awaiting: { before: 'AWAITING_ONCHAIN', lpId: 'lp-b' },
    };
    for (const a of audits) {
      expect(a).toEqual({
        actorAddress: 'system:provider-stand-down',
        action: 'order.cancelledByStandDown',
        targetType: 'Order',
        targetId: a.targetId,
        before: { status: expected[a.targetId].before },
        after: { status: 'CANCELLED', cause: 'the provider was not in good standing', lpId: expected[a.targetId].lpId },
      });
    }
  });

  it('keeps the person out of the audit row, because the row outlives the person’s right to be forgotten', async () => {
    const { tx, audits } = build(refused, rowsOf());
    await cancelPreChainOrdersOfRefused(tx);
    expect(JSON.stringify(audits)).not.toContain('personId');
  });

  it('writes no audit row for an order the cancel did not reach, and a second sweep cancels nothing', async () => {
    const { tx, audits } = build(refused, rowsOf());
    await cancelPreChainOrdersOfRefused(tx);
    const first = audits.length;
    const again = await cancelPreChainOrdersOfRefused(tx);
    expect(again).toEqual([]);
    expect(audits).toHaveLength(first);
  });

  it('never throws because an order moved on: it reports only what it reached', async () => {
    const rows = rowsOf();
    rows.find((r) => r.id === 'awaiting')!.status = 'FUNDED';
    const { tx } = build(refused, rows);
    const cancelled = await cancelPreChainOrdersOfRefused(tx);
    expect(cancelled.map((o: any) => o.id)).toEqual(['matched']);
    expect(tx.order.findMany.mock.calls[0][0].where.status.in).toEqual(['CREATED', 'MATCHED', 'AWAITING_ONCHAIN']);
  });
});

describe('lockProviderCapacity', () => {
  it('takes the same two-key advisory lock the order creation takes', async () => {
    const tx: any = { $executeRaw: jest.fn(async () => 0) };
    await lockProviderCapacity(tx, 'lp-1');
    const [strings, ...values] = tx.$executeRaw.mock.calls[0];
    expect(strings.join('?')).toContain('pg_advisory_xact_lock(?, hashtext(?))');
    expect(values).toEqual([1, 'lp-1']);
  });
});

describe('announceCancelled', () => {
  const order = (id: string): any => ({ id, status: 'CANCELLED' });

  it('tells every affected party, once per order, with the CANCELLED status', async () => {
    const notifications = { notifyOrderStatus: jest.fn(async () => undefined) } as any;
    await announceCancelled(notifications, new Logger('t'), [order('a'), order('b')]);
    expect(notifications.notifyOrderStatus.mock.calls.map((c: any[]) => [c[0].id, c[1]])).toEqual([
      ['a', 'CANCELLED'],
      ['b', 'CANCELLED'],
    ]);
  });

  it('survives a failing notice and still tries the next order', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const notifications = { notifyOrderStatus: jest.fn().mockRejectedValueOnce(new Error('smtp')).mockResolvedValue(undefined) } as any;
    await expect(announceCancelled(notifications, new Logger('t'), [order('a'), order('b')])).resolves.toBeUndefined();
    expect(notifications.notifyOrderStatus).toHaveBeenCalledTimes(2);
  });
});

describe('the sweep and the gate share one condition', () => {
  it('is the status-or-refusal rule, spelled once', () => {
    expect(STOOD_DOWN_LP_WHERE).toEqual({
      OR: [{ status: { not: 'APPROVED' } }, { person: { is: { kyc: { some: { status: 'REJECTED' } } } } }],
    });
  });
});
