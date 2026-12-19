import { PrismaService } from '../prisma/prisma.service';
import { matchableLpWhere } from '../matching/matching.service';
import { seedVerifiedProvider, SeededProvider } from '../../test/e2e-provider';
import { AdminService } from '../admin/admin.service';
import { cancelPreChainOrdersOfRefused, lockProviderCapacity } from './lp-stand-down';
import { providerStoodDown, STOOD_DOWN_LP_WHERE } from './lp-standing';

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
    await prisma.paymentMethod.deleteMany({});
    lp = await seedVerifiedProvider(prisma);
    await prisma.paymentMethod.create({
      data: { lpId: lp.id, rail: 'BANK', label: 'BCA', details: 'BCA 1', active: true },
    });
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

  const refuse = (personId = lp.personId) =>
    prisma.kycVerification.create({
      data: { customerRef: `${lp.stellarAddress}:${Math.random().toString(36).slice(2, 8)}`, personId, status: 'REJECTED' },
    });

  const sweep = () => prisma.$transaction((tx) => cancelPreChainOrdersOfRefused(tx));

  const liveCount = () =>
    prisma.order.count({ where: { lpId: lp.id, status: { in: ['CREATED', 'MATCHED', 'AWAITING_ONCHAIN'] } } });

  it('cancels the orders not on chain, leaves every funded one, and commits', async () => {
    const matched = await orderRow('MATCHED');
    const awaiting = await orderRow('AWAITING_ONCHAIN');
    const funded = await orderRow('FUNDED');
    const paid = await orderRow('FIAT_PAID');
    const disputed = await orderRow('DISPUTED');
    await refuse();

    const cancelled = await sweep();

    expect(cancelled.map((o) => o.id).sort()).toEqual([matched.id, awaiting.id].sort());
    expect(await statusOf(matched.id)).toBe('CANCELLED');
    expect(await statusOf(awaiting.id)).toBe('CANCELLED');
    expect(await statusOf(funded.id)).toBe('FUNDED');
    expect(await statusOf(paid.id)).toBe('FIAT_PAID');
    expect(await statusOf(disputed.id)).toBe('DISPUTED');
  });

  it('writes one audit row per cancelled order and no row that names the person', async () => {
    const matched = await orderRow('MATCHED');
    await refuse();
    await sweep();
    const rows = await prisma.adminAudit.findMany({ where: { action: 'order.cancelledByStandDown', targetId: matched.id } });
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0].after)).not.toContain(lp.personId);
    await sweep();
    expect(await prisma.adminAudit.count({ where: { action: 'order.cancelledByStandDown', targetId: matched.id } })).toBe(1);
  });

  it('touches nothing of a provider whose person has no refusal', async () => {
    const matched = await orderRow('MATCHED');
    const stranger = await prisma.person.create({ data: {} });
    await refuse(stranger.id);
    expect(await sweep()).toEqual([]);
    expect(await statusOf(matched.id)).toBe('MATCHED');
  });

  it('a PENDING provider with no order is never loaded by the sweep', async () => {
    const other = await seedVerifiedProvider(prisma);
    await prisma.lp.update({ where: { id: other.id }, data: { status: 'PENDING' } });
    const matched = await orderRow('MATCHED');
    const seen: string[] = [];
    const cancelled = await prisma.$transaction((tx) => {
      const watched = new Proxy(tx, {
        get: (target: any, key) =>
          key === 'lp' ? new Proxy(target.lp, { get: (l: any, m) => (seen.push(String(m)), l[m]) }) : target[key],
      });
      return cancelPreChainOrdersOfRefused(watched as any);
    });
    expect(cancelled).toEqual([]);
    expect(seen).toEqual([]);
    expect(await statusOf(matched.id)).toBe('MATCHED');
  });

  it('a PENDING provider (re-applied) has its waiting orders cancelled too, and the audit says so truthfully', async () => {
    const matched = await orderRow('MATCHED');
    const funded = await orderRow('FUNDED');
    await prisma.lp.update({ where: { id: lp.id }, data: { status: 'PENDING' } });

    const cancelled = await sweep();

    expect(cancelled.map((o) => o.id)).toEqual([matched.id]);
    expect(await statusOf(matched.id)).toBe('CANCELLED');
    expect(await statusOf(funded.id)).toBe('FUNDED');
    const audit = await prisma.adminAudit.findFirst({ where: { action: 'order.cancelledByStandDown', targetId: matched.id } });
    expect(JSON.stringify(audit!.after)).toContain('the provider was not in good standing');
    expect(JSON.stringify(audit!.after)).not.toContain('refused');
  });

  it.each(['PENDING', 'APPROVED', 'SUSPENDED', 'REVOKED'])(
    'the gate and the sweep agree for a %s provider with and without a refusal',
    async (status) => {
      for (const refused of [false, true]) {
        await prisma.kycVerification.deleteMany({ where: { personId: lp.personId } });
        await prisma.lp.update({ where: { id: lp.id }, data: { status: status as any } });
        if (refused) await refuse();
        const gate = await providerStoodDown(prisma, lp.id);
        const sweepSees = (await prisma.lp.count({ where: { id: lp.id, ...STOOD_DOWN_LP_WHERE } })) > 0;
        expect(sweepSees).toBe(gate);
        expect(gate).toBe(status !== 'APPROVED' || refused);
      }
    },
  );

  async function creationWith(refusalAt: 'before-write' | 'after-commit' | 'before-creation') {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let checked!: () => void;
    const checkedPromise = new Promise<void>((r) => (checked = r));

    if (refusalAt === 'before-creation') await refuse();

    const creator = prisma.$transaction(
      async (tx) => {
        await lockProviderCapacity(tx, lp.id);
        const stillMatchable = await tx.lp.count({ where: { ...matchableLpWhere(true), id: lp.id } });
        checked();
        if (refusalAt === 'before-write') await gate;
        if (stillMatchable === 0) return null;
        return orderRow('MATCHED', tx as any);
      },
      { timeout: 20_000 },
    );

    await checkedPromise;
    if (refusalAt === 'before-write') {
      await refuse();
      release();
    }
    const created = await creator;
    if (refusalAt === 'after-commit') await refuse();
    return created;
  }

  it('a refusal that commits while an order is being created: the order is made, then the sweep cancels it', async () => {
    const created = await creationWith('before-write');
    expect(created).not.toBeNull();
    expect(await liveCount()).toBe(1);
    await sweep();
    expect(await liveCount()).toBe(0);
    expect(await statusOf(created!.id)).toBe('CANCELLED');
  });

  it('a refusal that commits right after the order was committed: the sweep cancels it', async () => {
    const created = await creationWith('after-commit');
    expect(created).not.toBeNull();
    expect(await liveCount()).toBe(1);
    await sweep();
    expect(await statusOf(created!.id)).toBe('CANCELLED');
  });

  it('a refusal that is already committed: the creation re-check refuses, no order is made', async () => {
    const created = await creationWith('before-creation');
    expect(created).toBeNull();
    expect(await liveCount()).toBe(0);
  });

  it('a stand-down that lands while an order is being created leaves no live order', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let creatorHasLock!: () => void;
    const creatorLocked = new Promise<void>((r) => (creatorHasLock = r));

    const creator = prisma.$transaction(
      async (tx) => {
        await lockProviderCapacity(tx, lp.id);
        const stillMatchable = await tx.lp.count({ where: { ...matchableLpWhere(true), id: lp.id } });
        creatorHasLock();
        await held;
        if (stillMatchable === 0) return null;
        return orderRow('MATCHED', tx as any);
      },
      { timeout: 20_000 },
    );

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
    const [created] = await Promise.all([creator, standDown]);

    expect(created).not.toBeNull();
    expect(await liveCount()).toBe(0);
    expect(await statusOf(created!.id)).toBe('CANCELLED');
  });
});
