import { Logger } from '@nestjs/common';
import {
  announceCancelled,
  cancelPreChainOrdersOfPerson,
  lockProviderCapacity,
} from './lp-stand-down';

type Row = { id: string; lpId: string; status: string };

function build(lps: { id: string; personId: string }[], rows: Row[]) {
  const calls: string[] = [];
  const audits: any[] = [];
  const tx: any = {
    adminAudit: {
      createMany: jest.fn(async ({ data }: any) => {
        calls.push('audit');
        audits.push(...data);
        return { count: data.length };
      }),
    },
    $executeRaw: jest.fn(async (_s: TemplateStringsArray, ...v: unknown[]) => {
      calls.push(`lock:${String(v[1])}`);
      return 0;
    }),
    lp: {
      findMany: jest.fn(async ({ where, orderBy }: any) => {
        calls.push('lp.findMany');
        const hit = lps.filter((l) => l.personId === where.personId).map((l) => ({ id: l.id }));
        return orderBy?.id === 'asc' ? hit.sort((a, b) => a.id.localeCompare(b.id)) : hit;
      }),
    },
    order: {
      updateManyAndReturn: jest.fn(async ({ where, data }: any) => {
        calls.push('order.updateManyAndReturn');
        const hit = rows.filter((r) => where.lpId.in.includes(r.lpId) && where.status.in.includes(r.status));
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

describe('a refused person loses the provider orders that are not on chain yet', () => {
  const lps = [
    { id: 'lp-b', personId: 'p1' },
    { id: 'lp-a', personId: 'p1' },
    { id: 'lp-z', personId: 'p2' },
  ];

  it('cancels a MATCHED and an AWAITING_ONCHAIN order of every provider the person holds', async () => {
    const { tx, rows } = build(lps, rowsOf());
    const cancelled = await cancelPreChainOrdersOfPerson(tx, 'p1');
    expect(cancelled.map((o: any) => o.id).sort()).toEqual(['awaiting', 'matched']);
    expect(rows.find((r) => r.id === 'matched')!.status).toBe('CANCELLED');
    expect(rows.find((r) => r.id === 'awaiting')!.status).toBe('CANCELLED');
  });

  it.each(['funded', 'fiat-paid', 'disputed'])('leaves the %s order exactly as it is, because its money is on chain', async (id) => {
    const { tx, rows } = build(lps, rowsOf());
    const before = rows.find((r) => r.id === id)!.status;
    await cancelPreChainOrdersOfPerson(tx, 'p1');
    expect(rows.find((r) => r.id === id)!.status).toBe(before);
  });

  it('leaves another person’s provider order alone', async () => {
    const { tx, rows } = build(lps, rowsOf());
    await cancelPreChainOrdersOfPerson(tx, 'p1');
    expect(rows.find((r) => r.id === 'other')!.status).toBe('MATCHED');
  });

  it('touches no order and takes no lock when the person is not a provider', async () => {
    const { tx } = build(lps, rowsOf());
    await expect(cancelPreChainOrdersOfPerson(tx, 'nobody')).resolves.toEqual([]);
    expect(tx.order.updateManyAndReturn).not.toHaveBeenCalled();
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('takes the capacity locks in provider id order, all before the write', async () => {
    const { tx, calls } = build(lps, rowsOf());
    await cancelPreChainOrdersOfPerson(tx, 'p1');
    expect(calls).toEqual(['lp.findMany', 'lock:lp-a', 'lock:lp-b', 'order.updateManyAndReturn', 'audit']);
  });

  it('writes one audit row per cancelled order naming the refusal as the cause, in the same transaction', async () => {
    const { tx, audits } = build(lps, rowsOf());
    await cancelPreChainOrdersOfPerson(tx, 'p1');
    expect(audits.map((a) => a.targetId).sort()).toEqual(['awaiting', 'matched']);
    for (const a of audits) {
      expect(a).toMatchObject({
        actorAddress: 'system:identity-refusal',
        action: 'order.cancelledByRefusal',
        targetType: 'Order',
        after: { status: 'CANCELLED', cause: 'the provider identity check was refused', personId: 'p1' },
      });
    }
  });

  it('writes no audit row for an order the cancel did not reach', async () => {
    const { tx, audits } = build(lps, rowsOf().filter((r) => r.status !== 'MATCHED' && r.status !== 'AWAITING_ONCHAIN'));
    await cancelPreChainOrdersOfPerson(tx, 'p1');
    expect(audits).toEqual([]);
    expect(tx.adminAudit.createMany).not.toHaveBeenCalled();
  });

  it('never throws because an order moved on: the write is conditioned on the pre-chain statuses and reports only what it reached', async () => {
    const rows = rowsOf();
    rows.find((r) => r.id === 'awaiting')!.status = 'FUNDED';
    const { tx } = build(lps, rows);
    const cancelled = await cancelPreChainOrdersOfPerson(tx, 'p1');
    expect(cancelled.map((o: any) => o.id)).toEqual(['matched']);
    expect(tx.order.updateManyAndReturn.mock.calls[0][0].where.status.in).toEqual(['CREATED', 'MATCHED', 'AWAITING_ONCHAIN']);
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
