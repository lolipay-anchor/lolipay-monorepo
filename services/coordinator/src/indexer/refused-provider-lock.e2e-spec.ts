import { xdr, nativeToScVal } from '@stellar/stellar-sdk';
import { PrismaService } from '../prisma/prisma.service';
import { seedVerifiedProvider, SeededProvider } from '../../test/e2e-provider';
import { IndexerService } from './indexer.service';
import { onChainTradeFor } from '../order/test-helpers';

const NOW = Math.floor(Date.now() / 1000);
const TOPIC_TRADE_CREATED = 'AAAADwAAAA10cmFkZV9jcmVhdGVkAAAA';
const VALUE_EMPTY = 'AAAAEQAAAAEAAAAA';
const HASH = 'cd'.repeat(32);

describe('a lock that lands after the provider stood down, against a real database', () => {
  const prisma = new PrismaService();
  let lp: SeededProvider;
  let tradeId: string;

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

  const row = (status: string, flow = 'TOP_UP') => {
    tradeId = Buffer.from(Array.from({ length: 32 }, () => Math.floor(Math.random() * 256))).toString('hex');
    return prisma.order.create({
      data: {
        tradeId,
        userAddress: 'GUSER',
        personId: lp.personId,
        lpId: lp.id,
        lpWallet: lp.stellarAddress,
        flow,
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
  };

  const refuse = () =>
    prisma.kycVerification.create({
      data: { customerRef: `${lp.stellarAddress}:r`, personId: lp.personId, status: 'REJECTED' },
    });

  async function land(order: any) {
    const notifications: any = { writeOrderStatus: jest.fn().mockResolvedValue(undefined), writeDisputeDecided: jest.fn().mockResolvedValue(undefined), emitOrderStatus: jest.fn() };
    const stellar: any = {
      getTradeStatus: jest.fn(),
      getTradeStatusStrict: jest.fn().mockResolvedValue(onChainTradeFor(order, 'FUNDED')),
    };
    const cfg: any = { rpcUrl: 'x', escrowContractId: 'CXXX', escrowContractIdsExtra: [] };
    const svc: any = new IndexerService(prisma, cfg, notifications, stellar, {} as any);
    const topicId = Buffer.concat([Buffer.from('AAAADQAAACA=', 'base64'), Buffer.from(order.tradeId, 'hex')]).toString('base64');
    const advanced = await svc.applyEvent({
      id: `0019635731483852800-${String(Math.floor(Math.random() * 1e9)).padStart(10, "0")}`,
      ledger: 100,
      ledgerClosedAt: '2026-01-01T00:00:00.000Z',
      transactionIndex: 0,
      operationIndex: 0,
      topic: [TOPIC_TRADE_CREATED, topicId],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
      txHash: HASH,
    });
    return { advanced, notifications };
  }

  it.each(['MATCHED', 'CANCELLED', 'EXPIRED'])('a refused provider: a %s top-up keeps its status, keeps the hash, and nobody is told', async (status) => {
    const order = await row(status);
    await refuse();
    const { advanced, notifications } = await land(order);
    const after = (await prisma.order.findUnique({ where: { id: order.id } }))!;
    expect(advanced).toBe(0);
    expect(after.status).toBe(status);
    expect(after.lockTxHash).toBe(HASH);
    expect(after.eventPos).toBe(0n);
    expect(notifications.writeOrderStatus).not.toHaveBeenCalled();
    expect(notifications.emitOrderStatus).not.toHaveBeenCalled();
  });

  let eventNo = 0;
  async function mark(order: any, name: string, chain: string) {
    const trade: any = { ...onChainTradeFor(order, chain as any), settledAt: 0 };
    const stellar: any = { getTradeStatus: jest.fn(async () => trade), getTradeStatusStrict: jest.fn(async () => trade) };
    const cfg: any = { rpcUrl: 'x', escrowContractId: 'CXXX', escrowContractIdsExtra: [] };
    const svc: any = new IndexerService(prisma, cfg, { writeOrderStatus: jest.fn().mockResolvedValue(undefined), writeDisputeDecided: jest.fn().mockResolvedValue(undefined), emitOrderStatus: jest.fn() } as any, stellar, { recordDisputeLost: jest.fn() } as any);
    await svc.applyEvent({
      id: `0019635731483852800-${String(++eventNo).padStart(10, '0')}`,
      ledgerClosedAt: '2026-01-01T00:00:00.000Z',
      topic: [nativeToScVal(name, { type: 'symbol' }), xdr.ScVal.scvBytes(Buffer.from(order.tradeId, 'hex'))],
      value: nativeToScVal(null),
      contractId: 'CXXX',
      txHash: 'ef'.repeat(32),
    });
    return (await prisma.order.findUnique({ where: { id: order.id } }))!;
  }

  it.each(['CANCELLED', 'EXPIRED'])('a refused provider: a paid mark on chain still reopens a %s top-up', async (status) => {
    const order = await row(status);
    await refuse();
    expect((await mark(order, 'fiat_paid', 'FIAT_PAID')).status).toBe('FIAT_PAID');
  });

  it('a refused provider: a release on chain still settles a CANCELLED top-up', async () => {
    const order = await row('CANCELLED');
    await refuse();
    expect((await mark(order, 'released', 'RELEASED')).status).toBe('RELEASED');
  });

  it('a suspended provider: the same', async () => {
    const order = await row('MATCHED');
    await prisma.lp.update({ where: { id: lp.id }, data: { status: 'SUSPENDED' } });
    await land(order);
    expect((await prisma.order.findUnique({ where: { id: order.id } }))!.status).toBe('MATCHED');
  });

  it.each(['MATCHED', 'CANCELLED'])('an approved provider still reaches FUNDED from %s', async (status) => {
    const order = await row(status);
    const { advanced } = await land(order);
    expect(advanced).toBe(1);
    expect((await prisma.order.findUnique({ where: { id: order.id } }))!.status).toBe('FUNDED');
  });

  it('a withdrawal still reopens when the provider is refused', async () => {
    const order = await row('CANCELLED', 'WITHDRAW');
    await refuse();
    await land(order);
    expect((await prisma.order.findUnique({ where: { id: order.id } }))!.status).toBe('FUNDED');
  });
});
