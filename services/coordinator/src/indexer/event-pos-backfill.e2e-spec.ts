import { readFileSync } from 'fs';
import { join } from 'path';
import { randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { eventPosOf } from './event-position';

const MIGRATION = readFileSync(
  join(__dirname, '../../prisma/migrations/00000000000033_settled_orders_start_at_the_indexer_cursor/migration.sql'),
  'utf8',
);

class Rollback extends Error {}

const toidOf = (ledger: number, transactionIndex: number, operationIndex: number) =>
  (BigInt(ledger) << 32n) | (BigInt(transactionIndex) << 12n) | BigInt(operationIndex);
const cursorOf = (toid: bigint) => `${toid.toString().padStart(19, '0')}-0000000003`;

describe('migration 033 starts every settled order at the indexer cursor, in the position the TypeScript computes (row 721, e2e)', () => {
  let prisma: PrismaService;
  let personId: string;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    personId = (await prisma.person.create({ data: {} })).id;
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function inRolledBackTx<T>(body: (tx: any) => Promise<T>): Promise<T> {
    let out: T | undefined;
    try {
      await prisma.$transaction(async (tx) => {
        out = await body(tx);
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
    return out as T;
  }

  function orderData(overrides: Record<string, any> = {}) {
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 7200);
    return {
      personId,
      userAddress: 'GUSER',
      lpWallet: 'GLP',
      flow: 'TOP_UP' as const,
      status: 'RELEASED' as const,
      tradeId: randomBytes(32).toString('hex'),
      usdcAmount: 10_0000000n,
      fiatAmount: 1_600_000n,
      rail: 'BANK' as const,
      rateSnapshot: '16000',
      platformFeeBps: 30,
      lpFeeBps: 20,
      platformWallet: 'GPLATFORM',
      payDeadline: deadline,
      confirmDeadline: deadline,
      disputeDeadline: deadline,
      expiresAt: new Date(Date.now() + 1_800_000),
      ...overrides,
    };
  }

  async function runWith(cursor: string | null, rows: Record<string, any>[]) {
    return inRolledBackTx(async (tx) => {
      await tx.indexerState.deleteMany({});
      if (cursor !== null) await tx.indexerState.create({ data: { id: 1, cursor } });
      const ids: string[] = [];
      for (const r of rows) ids.push((await tx.order.create({ data: orderData(r) })).id);
      await tx.$executeRawUnsafe(MIGRATION);
      const after = await tx.order.findMany({ where: { id: { in: ids } }, select: { id: true, eventPos: true } });
      return ids.map((id) => after.find((a: any) => a.id === id).eventPos as bigint);
    });
  }

  it.each([
    ['the first operation of a ledger', 4_571_800, 0, 0],
    ['the middle of a ledger', 4_571_800, 7, 3],
    ['a late transaction in a ledger', 4_571_801, 250, 12],
  ])('a settled order takes the position of a cursor at %s, the same number eventPosOf gives the event', async (_l, ledger, tx, op) => {
    const [pos] = await runWith(cursorOf(toidOf(ledger, tx, op)), [{ settledStatus: 'RELEASED' }]);
    expect(pos).toBe(eventPosOf({ ledger, transactionIndex: tx, operationIndex: op }));
  });

  it('a cursor in the form the RPC returns when a page is not full stays below the next ledger', async () => {
    const ledger = 6_335_170;
    const [pos] = await runWith('0027209352259567615-4294967295', [{ settledStatus: 'RELEASED' }]);
    expect(pos).toBe(eventPosOf({ ledger, transactionIndex: 65_535, operationIndex: 4095 }));
    expect(pos < eventPosOf({ ledger: ledger + 1, transactionIndex: 0, operationIndex: 0 })).toBe(true);
  });

  it('reads a live-shaped event id the way the ledger note says: ledger above bit 32, transaction in bits 12 to 31, operation in the low 12', async () => {
    const live = '0019635731483852800-0000000000';
    const n = BigInt(live.split('-')[0]);
    const decoded = { ledger: Number(n >> 32n), transactionIndex: Number((n >> 12n) & 1048575n), operationIndex: Number(n & 4095n) };
    const [pos] = await runWith(live, [{ settledStatus: 'REFUNDED', status: 'REFUNDED' }]);
    expect(pos).toBe(eventPosOf(decoded));
  });

  it('changes nothing when the indexer has no cursor yet, or no state row at all', async () => {
    expect(await runWith(null, [{ settledStatus: 'RELEASED' }])).toEqual([0n]);
    const noCursor = await inRolledBackTx(async (tx) => {
      await tx.indexerState.deleteMany({});
      await tx.indexerState.create({ data: { id: 1, cursor: null } });
      const o = await tx.order.create({ data: orderData({ settledStatus: 'RELEASED' }) });
      await tx.$executeRawUnsafe(MIGRATION);
      return (await tx.order.findUniqueOrThrow({ where: { id: o.id } })).eventPos as bigint;
    });
    expect(noCursor).toBe(0n);
  });

  it('leaves an order that never settled, and an order that already has a position, exactly as they are', async () => {
    const [unsettled, positioned] = await runWith(cursorOf(toidOf(4_571_800, 1, 0)), [
      { status: 'FUNDED' },
      { settledStatus: 'RELEASED', eventPos: 123n },
    ]);
    expect(unsettled).toBe(0n);
    expect(positioned).toBe(123n);
  });
});
