import { PrismaService } from '../prisma/prisma.service';
import { matchableLpWhere } from '../matching/matching.service';
import { seedVerifiedProvider, SeededProvider } from '../../test/e2e-provider';
import { AdminService } from '../admin/admin.service';
import { cancelPreChainOrdersOfPerson, lockProviderCapacity } from './lp-stand-down';

const NOW = Math.floor(Date.now() / 1000);

describe('a refusal and a provider stand-down against a real database', () => {
  const prisma = new PrismaService();
  let lp: SeededProvider;

  beforeAll(async () => {
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await prisma.order.deleteMany({});
    lp = await seedVerifiedProvider(prisma);
  });

  function orderRow(status: string, tx: Pick<PrismaService, 'order'> = prisma) {
    return tx.order.create({
      data: {
        tradeId: `${Date.now()}${Math.random().toString(36).slice(2)}`,
        userAddress: 'GUSER',
        personId: lp.personId,
        lpId: lp.id,
        lpWallet: lp.stellarAddress,
        flow: 'WITHDRAW',
        rail: 'BANK',
        status,
        usdcAmount: 100n,
        fiatAmount: 1_600_000n,
        rateSnapshot: '16000',
        platformFeeBps: 10,
        lpFeeBps: 10,
        platformWallet: 'GPLATFORM',
        payDeadline: BigInt(NOW + 1800),
        confirmDeadline: BigInt(NOW + 3600),
        disputeDeadline: BigInt(NOW + 7200),
        expiresAt: new Date((NOW + 1800) * 1000),
      } as any,
    });
  }

  const statusOf = async (id: string) => (await prisma.order.findUnique({ where: { id } }))!.status;

  it('cancels the orders not on chain and leaves every funded one, and the transaction still commits', async () => {
    const matched = await orderRow('MATCHED');
    const awaiting = await orderRow('AWAITING_ONCHAIN');
    const funded = await orderRow('FUNDED');
    const paid = await orderRow('FIAT_PAID');
    const disputed = await orderRow('DISPUTED');

    const cancelled = await prisma.$transaction((tx) => cancelPreChainOrdersOfPerson(tx, lp.personId));

    expect(cancelled.map((o) => o.id).sort()).toEqual([matched.id, awaiting.id].sort());
    expect(await statusOf(matched.id)).toBe('CANCELLED');
    expect(await statusOf(awaiting.id)).toBe('CANCELLED');
    expect(await statusOf(funded.id)).toBe('FUNDED');
    expect(await statusOf(paid.id)).toBe('FIAT_PAID');
    expect(await statusOf(disputed.id)).toBe('DISPUTED');
  });

  it('touches no order of a person who is not a provider', async () => {
    const matched = await orderRow('MATCHED');
    const stranger = await prisma.person.create({ data: {} });

    const cancelled = await prisma.$transaction((tx) => cancelPreChainOrdersOfPerson(tx, stranger.id));

    expect(cancelled).toEqual([]);
    expect(await statusOf(matched.id)).toBe('MATCHED');
  });

  it('a refusal that lands while an order is being created leaves no live order, whichever commits first', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let creatorHasLock!: () => void;
    const creatorLocked = new Promise<void>((r) => (creatorHasLock = r));

    const creator = prisma.$transaction(async (tx) => {
      await lockProviderCapacity(tx, lp.id);
      creatorHasLock();
      await held;
      const stillMatchable = await tx.lp.count({
        where: { ...matchableLpWhere(true), id: lp.id },
      });
      if (stillMatchable === 0) return null;
      return orderRow('MATCHED', tx as any);
    }, { timeout: 20_000 });

    await creatorLocked;

    const refusal = prisma.$transaction(async (tx) => {
      await tx.kycVerification.create({
        data: { customerRef: `${lp.stellarAddress}:9`, personId: lp.personId, status: 'REJECTED' },
      });
      return cancelPreChainOrdersOfPerson(tx, lp.personId);
    }, { timeout: 20_000 });

    await new Promise((r) => setTimeout(r, 300));
    release();
    await Promise.all([creator, refusal]);

    const live = await prisma.order.count({ where: { lpId: lp.id, status: { in: ['CREATED', 'MATCHED', 'AWAITING_ONCHAIN'] } } });
    expect(live).toBe(0);
  });

  it('a stand-down that lands while an order is being created leaves no live order', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let creatorHasLock!: () => void;
    const creatorLocked = new Promise<void>((r) => (creatorHasLock = r));

    const creator = prisma.$transaction(async (tx) => {
      await lockProviderCapacity(tx, lp.id);
      creatorHasLock();
      await held;
      return orderRow('MATCHED', tx as any);
    }, { timeout: 20_000 });

    await creatorLocked;

    const admin = new AdminService(
      prisma,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { notifyOrderStatus: jest.fn() } as any,
      {} as any,
    );
    const standDown = admin.setStatus(lp.id, 'SUSPENDED', 'e2e', 'GADMINE2E');

    await new Promise((r) => setTimeout(r, 300));
    release();
    await Promise.all([creator, standDown]);

    const live = await prisma.order.count({ where: { lpId: lp.id, status: { in: ['CREATED', 'MATCHED', 'AWAITING_ONCHAIN'] } } });
    expect(live).toBe(0);
  });
});
