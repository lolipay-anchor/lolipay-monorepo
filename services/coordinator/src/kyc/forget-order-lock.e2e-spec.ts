import { INestApplication } from '@nestjs/common';
import { Keypair } from '@stellar/stellar-sdk';
import { bootAuthApp } from '../auth/auth-test-helpers';
import { PrismaService } from '../prisma/prisma.service';
import { Sep12Service } from './sep12.service';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('forgetting a customer and a write to FUNDED cannot interleave on a real database', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    app = await bootAuthApp();
    prisma = app.get(PrismaService);
  });
  afterAll(async () => {
    await app.close();
  });

  async function matched(status: 'CREATED' | 'MATCHED' | 'EXPIRED' | 'CANCELLED' = 'MATCHED', deadlineAhead = 3600) {
    const address = Keypair.random().publicKey();
    const person = await prisma.person.create({ data: {} });
    await prisma.walletLink.create({ data: { stellarAddress: address, personId: person.id, authMethod: 'SEP10' } });
    await prisma.kycVerification.create({
      data: { customerRef: address, personId: person.id, status: 'ACCEPTED', screenedAt: new Date(), verifiedAt: new Date() },
    });
    const deadline = BigInt(Math.floor(Date.now() / 1000) + deadlineAhead);
    const order = await prisma.order.create({
      data: {
        tradeId: `t-${person.id}`.slice(0, 64),
        userAddress: address,
        personId: person.id,
        flow: 'WITHDRAW',
        rail: 'BANK',
        usdcAmount: 100_0000000n,
        fiatAmount: 1_600_000n,
        rateSnapshot: '16000',
        platformFeeBps: 30,
        lpFeeBps: 120,
        platformWallet: 'GPLATFORM',
        status,
        payDeadline: deadline,
        confirmDeadline: deadline,
        disputeDeadline: deadline,
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });
    return { address, order };
  }

  it('makes the delete wait for a FUNDED write that is already under way, and then refuses', async () => {
    const { address, order } = await matched();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let writerHasRow!: () => void;
    const rowHeld = new Promise<void>((r) => (writerHasRow = r));
    const writer = prisma.$transaction(async (tx) => {
      await tx.order.update({ where: { id: order.id }, data: { status: 'FUNDED' } });
      writerHasRow();
      await held;
    });
    await rowHeld;

    let settled = false;
    const forgetting = app.get(Sep12Service).forget(address).then(
      () => ((settled = true), 'forgotten'),
      (e) => ((settled = true), e.getStatus?.() ?? 'error'),
    );
    await sleep(800);
    expect(settled).toBe(false);
    expect(await prisma.kycVerification.count({ where: { customerRef: address } })).toBe(1);

    release();
    await writer;
    expect(await forgetting).toBe(409);
    expect(await prisma.kycVerification.count({ where: { customerRef: address } })).toBe(1);
  }, 30_000);

  it.each(['MATCHED', 'CREATED', 'EXPIRED', 'CANCELLED'] as const)('makes a FUNDED write wait for a delete that is already under way, so the account is gone before the provider can be shown it (from %s)', async (from) => {
    const { address, order } = await matched(from);
    const sep12 = app.get(Sep12Service);
    const real = prisma.$transaction.bind(prisma) as any;
    let deleting!: () => void;
    const inDelete = new Promise<void>((r) => (deleting = r));
    const spy = jest.spyOn(prisma, '$transaction').mockImplementation(((fn: any, ...rest: any[]) =>
      real(async (tx: any) => {
        const slow = new Proxy(tx.kycVerification, {
          get: (t, k) =>
            k === 'deleteMany'
              ? async (...a: any[]) => {
                  const out = await t.deleteMany(...a);
                  deleting();
                  await sleep(1200);
                  return out;
                }
              : t[k],
        });
        return fn(new Proxy(tx, { get: (t, k) => (k === 'kycVerification' ? slow : t[k]) }));
      }, ...rest)) as any);

    const forgetting = sep12.forget(address);
    await inDelete;
    spy.mockRestore();

    let wrote = false;
    const writing = prisma.order
      .updateMany({ where: { id: order.id, status: from }, data: { status: 'FUNDED' } })
      .then((r) => ((wrote = true), r));
    await sleep(600);
    expect(wrote).toBe(false);

    expect(await forgetting).toBe(1);
    expect((await writing).count).toBe(1);
    expect(await prisma.kycVerification.count({ where: { customerRef: address } })).toBe(0);
  }, 30_000);

  async function forgetWhileHeld(status: 'EXPIRED' | 'CANCELLED', deadlineAhead: number) {
    const { address, order } = await matched(status, deadlineAhead);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held!: () => void;
    const has = new Promise<void>((r) => (held = r));
    const holder = prisma.$transaction(async (t) => {
      await t.$queryRaw`SELECT id FROM "Order" WHERE id = ${order.id} FOR UPDATE`;
      held();
      await gate;
    });
    await has;
    let settled = false;
    const forgetting = app.get(Sep12Service).forget(address).then(() => (settled = true));
    await sleep(800);
    const waited = !settled;
    release();
    await holder;
    await forgetting;
    return waited;
  }

  it.each(['EXPIRED', 'CANCELLED'] as const)('does not wait for an old %s order whose confirm deadline has passed', async (status) => {
    expect(await forgetWhileHeld(status, -3600)).toBe(false);
  }, 30_000);

  it.each(['EXPIRED', 'CANCELLED'] as const)('still waits for a %s order whose confirm deadline is ahead', async (status) => {
    expect(await forgetWhileHeld(status, 3600)).toBe(true);
  }, 30_000);
});
