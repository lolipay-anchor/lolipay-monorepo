import { readFileSync } from 'fs';
import { join } from 'path';
import { ConflictException } from '@nestjs/common';
import { Sep12Service } from './sep12.service';
import { openOrderRefusalSentence } from './open-order-refusal';
import { DiditRefusalsService } from '../monitoring/didit-refusals.service';

const NOW_SECS = Math.floor(Date.UTC(2026, 11, 19, 21, 0, 0) / 1000);
const DEADLINE = BigInt(Math.floor(Date.UTC(2026, 11, 20, 9, 30, 15) / 1000));

function harness(opts: { person?: any; open?: { confirmDeadline: bigint } | null; viaRow?: { personId: string } | null } = {}) {
  const calls: string[] = [];
  const person = opts.person === undefined ? { id: 'person-1' } : opts.person;
  const tx: any = {
    $executeRaw: jest.fn(async () => (calls.push('lock'), 0)),
    $queryRaw: jest.fn(async () => (calls.push('rowlock'), [])),
    order: { findFirst: jest.fn(async () => (calls.push('order'), opts.open ?? null)) },
    person: { updateMany: jest.fn(async () => (calls.push('person'), { count: 0 })) },
    kycVerification: {
      deleteMany: jest.fn(async () => (calls.push('delete'), { count: 1 })),
      findMany: jest.fn(async () => []),
      updateMany: jest.fn(async () => (calls.push('redact'), { count: 0 })),
    },
  };
  const prisma: any = {
    kycVerification: {
      findUnique: jest.fn(async () => opts.viaRow ?? null),
      deleteMany: jest.fn(async () => (calls.push('outside-delete'), { count: 1 })),
    },
    $transaction: jest.fn(async (fn: any) => fn(tx)),
  };
  const people = { lookupPerson: jest.fn(async () => person) } as any;
  const svc = new Sep12Service(prisma, people, {} as any, { diditEnvironment: 'sandbox' } as any, new DiditRefusalsService());
  return { svc, tx, calls };
}

describe('forgetting a customer is refused while a payment for an open order may be under way', () => {
  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW_SECS * 1000);
  });
  afterEach(() => jest.restoreAllMocks());

  async function refusal(h: ReturnType<typeof harness>) {
    return h.svc.forget('GABC').then(
      () => null,
      (e) => e,
    );
  }

  it('answers 409 with the sentence in both error and message, and deletes nothing', async () => {
    const h = harness({ open: { confirmDeadline: DEADLINE } });
    const e = await refusal(h);
    expect(e).toBeInstanceOf(ConflictException);
    const body = e.getResponse();
    expect(body.statusCode).toBe(409);
    expect(body.error).toBe(openOrderRefusalSentence(DEADLINE));
    expect(body.message).toBe(openOrderRefusalSentence(DEADLINE));
    expect(h.calls).toEqual(['lock', 'rowlock', 'order']);
    expect(h.tx.kycVerification.deleteMany).not.toHaveBeenCalled();
  });

  it('looks only at FUNDED orders of this person whose confirm deadline has not passed, latest first', async () => {
    const h = harness({ open: { confirmDeadline: DEADLINE } });
    await refusal(h);
    expect(h.tx.order.findFirst).toHaveBeenCalledWith({
      where: { personId: 'person-1', status: 'FUNDED', confirmDeadline: { gte: BigInt(NOW_SECS) } },
      orderBy: { confirmDeadline: 'desc' },
      select: { confirmDeadline: true },
    });
  });

  it('takes the person lock, then the row locks, then looks, then deletes, in that order', async () => {
    const h = harness({ open: null });
    await h.svc.forget('GABC');
    expect(h.calls.slice(0, 4)).toEqual(['lock', 'rowlock', 'order', 'delete']);
  });

  const INDEXER_FUNDS_FROM = (() => {
    const src = readFileSync(join(__dirname, '../indexer/indexer.service.ts'), 'utf8');
    const line = src.match(/\bFUNDED:\s*\[([^\]]*)\]/)![1];
    return [...line.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]).sort();
  })();

  it('locks this person\'s orders in every status the indexer moves to FUNDED from, in id order, and no others, so a write to FUNDED waits for the delete', async () => {
    const h = harness({ open: null });
    await h.svc.forget('GABC');
    const [strings, ...values] = h.tx.$queryRaw.mock.calls[0];
    const text = strings.join('?');
    expect(values).toEqual(['person-1', BigInt(NOW_SECS)]);
    expect(text).toMatch(/"confirmDeadline" >= \?/);
    expect(text).toMatch(/FROM "Order"/);
    expect(text).toMatch(/"personId" = \?/);
    const locked = [...text.matchAll(/'([A-Z_]+)'::"OrderStatus"/g)].map((m) => m[1]).sort();
    expect(INDEXER_FUNDS_FROM).toEqual(['AWAITING_ONCHAIN', 'CANCELLED', 'CREATED', 'EXPIRED', 'MATCHED']);
    expect(locked).toEqual(INDEXER_FUNDS_FROM);
    expect(text).not.toContain('FUNDED');
    expect(text).toMatch(/ORDER BY id\s+FOR UPDATE/);
  });

  it('refuses a revoked wallet too, finding the person through the verification row', async () => {
    const h = harness({ person: null, viaRow: { personId: 'person-9' }, open: { confirmDeadline: DEADLINE } });
    const e = await refusal(h);
    expect(e).toBeInstanceOf(ConflictException);
    expect(h.tx.order.findFirst.mock.calls[0][0].where.personId).toBe('person-9');
    expect(h.calls).toEqual(['lock', 'rowlock', 'order']);
  });

  it('still forgets when nothing is open, on both paths', async () => {
    expect(await harness({ open: null }).svc.forget('GABC')).toBe(1);
    expect(await harness({ person: null, viaRow: { personId: 'person-9' }, open: null }).svc.forget('GABC')).toBe(1);
  });

  it('keeps the old answer for a wallet nothing is known about', async () => {
    const h = harness({ person: null, viaRow: null });
    expect(await h.svc.forget('GABC')).toBe(1);
    expect(h.tx.order.findFirst).not.toHaveBeenCalled();
  });
});

describe('the sentence', () => {
  it('names the latest deadline rounded up to the next full minute', () => {
    expect(openOrderRefusalSentence(DEADLINE)).toContain('Ask again after 20 Dec 2026, 09:31 UTC, because');
  });

  it('moves a deadline that falls exactly on a minute to the following one, because the request is still refused at that second', () => {
    const exact = BigInt(Math.floor(Date.UTC(2026, 11, 20, 9, 30, 0) / 1000));
    expect(openOrderRefusalSentence(exact)).toContain('after 20 Dec 2026, 09:31 UTC,');
  });

  it('is the text the copy paper gives', () => {
    expect(openOrderRefusalSentence(DEADLINE)).toBe(
      'Nothing was deleted. You have an open order, and a payment for it may be under way. ' +
        'Ask again after 20 Dec 2026, 09:31 UTC, because this does not happen by itself. ' +
        'If you open another order before then, it can take longer. ' +
        'After the deletion your orders stay, with any payout account you gave for them. ' +
        'If an identity check was refused, that fact stays too.',
    );
  });
});
