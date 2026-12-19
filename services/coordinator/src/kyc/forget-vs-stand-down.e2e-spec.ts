import { INestApplication } from '@nestjs/common';
import { Keypair } from '@stellar/stellar-sdk';
import { randomUUID } from 'crypto';
import { seedVerifiedProvider } from '../../test/e2e-provider';
import { bootAuthApp } from '../auth/auth-test-helpers';
import { PrismaService } from '../prisma/prisma.service';
import { AdminService } from '../admin/admin.service';
import { cancelPreChainOrdersOfRefused } from '../lp/lp-stand-down';
import { Sep12Service } from './sep12.service';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('forgetting a customer and standing a provider down take the same orders without a deadlock', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    app = await bootAuthApp();
    prisma = app.get(PrismaService);
  });
  afterAll(async () => {
    await app.close();
  });

  async function scene() {
    const lp = await seedVerifiedProvider(prisma, { stellarAddress: Keypair.random().publicKey(), contact: 'lp@dl.test' });
    const address = Keypair.random().publicKey();
    const person = await prisma.person.create({ data: {} });
    await prisma.walletLink.create({ data: { stellarAddress: address, personId: person.id, authMethod: 'SEP10' } });
    await prisma.kycVerification.create({
      data: { customerRef: address, personId: person.id, status: 'ACCEPTED', screenedAt: new Date(), verifiedAt: new Date() },
    });
    const [low, high] = [randomUUID(), randomUUID()].sort();
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
    for (const id of [high, low]) {
      await prisma.order.create({
        data: {
          id,
          tradeId: `t-${id}`,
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
          status: 'MATCHED',
          payDeadline: deadline,
          confirmDeadline: deadline,
          disputeDeadline: deadline,
          expiresAt: new Date(Date.now() + 3_600_000),
          lpId: lp.id,
          lpWallet: lp.stellarAddress,
        },
      });
    }
    return { lp, address, low, high };
  }

  async function holding(id: string) {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held!: () => void;
    const has = new Promise<void>((r) => (held = r));
    const tx = prisma.$transaction(async (t) => {
      await t.$queryRaw`SELECT id FROM "Order" WHERE id = ${id} FOR UPDATE`;
      held();
      await gate;
    });
    await has;
    return { release, done: tx };
  }

  const writers: Array<[string, (s: Awaited<ReturnType<typeof scene>>) => Promise<unknown>]> = [
    [
      'the admin suspending the provider',
      (s) => app.get(AdminService).setStatus(s.lp.id, 'SUSPENDED', null, 'GADMIN'),
    ],
    [
      'the stand-down sweep',
      async (s) => {
        await prisma.lp.update({ where: { id: s.lp.id }, data: { status: 'SUSPENDED' } });
        return prisma.$transaction((tx) => cancelPreChainOrdersOfRefused(tx));
      },
    ],
  ];

  it.each(writers)('lets forget and %s both finish when each wants the same two orders', async (_n, write) => {
    const s = await scene();
    const gate = await holding(s.low);

    const forgetting = app.get(Sep12Service).forget(s.address).then((v) => ({ ok: v }), (e) => ({ err: String(e?.message ?? e) }));
    await sleep(500);
    const writing = write(s).then((v) => ({ ok: v }), (e) => ({ err: String(e?.message ?? e) }));
    await sleep(500);

    gate.release();
    await gate.done;
    const [f, w] = await Promise.all([forgetting, writing]);
    expect(f).toHaveProperty('ok');
    expect(w).toHaveProperty('ok');
    expect(await prisma.order.count({ where: { personId: (await prisma.walletLink.findUnique({ where: { stellarAddress: s.address } }))!.personId, status: 'CANCELLED' } })).toBe(2);
  }, 60_000);
});
