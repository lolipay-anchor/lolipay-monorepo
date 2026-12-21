import { Logger } from '@nestjs/common';
import { IndexerService } from './indexer.service';
import { withDefaultPosition } from './indexer-test-kit';
import { onChainTradeFor } from '../order/test-helpers';

const TOPIC_TRADE_CREATED = 'AAAADwAAAA10cmFkZV9jcmVhdGVkAAAA';
const TOPIC_TRADE_ID = 'AAAADQAAACC/wTx2FfH6j+s3LiPFn43hIOgX8EfX3HT57X89mqxugw==';
const VALUE_EMPTY = 'AAAAEQAAAAEAAAAA';
const TRADE_ID = 'bfc13c7615f1fa8feb372e23c59f9fe120e817f047d7dc79f9ed7f3d9aac6e83';
const HASH = 'ab'.repeat(32);

type Standing = { status?: string; refused?: boolean; personId?: string | null };

function make(orderStatus: string, standing: Standing = {}, orderOver: Record<string, any> = {}) {
  const order: any = {
    id: 'ord-1',
    tradeId: TRADE_ID,
    userAddress: 'GUSER',
    lpWallet: 'GLP',
    lpId: 'lp-1',
    flow: 'TOP_UP',
    status: orderStatus,
    usdcAmount: 100_0000000n,
    fiatAmount: 1_630_000n,
    fiatCurrency: 'IDR',
    platformFeeBps: 30,
    lpFeeBps: 120,
    platformWallet: 'GPLATFORM',
    payDeadline: 1_800n,
    confirmDeadline: 3_600n,
    disputeDeadline: 10_800n,
    lockTxHash: null,
    ...orderOver,
  };
  const prisma: any = {
    indexedEvent: { createMany: jest.fn(async () => ({ count: 1 })) },
    order: {
      findUnique: jest.fn().mockResolvedValue(order),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    lp: {
      findUnique: jest.fn(async ({ where }: any) =>
        where.id === 'lp-1'
          ? { status: standing.status ?? 'APPROVED', personId: standing.personId === undefined ? 'person-lp' : standing.personId }
          : null,
      ),
    },
    kycVerification: {
      findFirst: jest.fn(async ({ where }: any) =>
        standing.refused && where.status === 'REJECTED' && where.personId === 'person-lp' ? { status: 'REJECTED' } : null,
      ),
    },
    adminAudit: { create: jest.fn() },
  };
  prisma.$transaction = jest.fn(async (fn: any) => fn(prisma));
  const notifications: any = { writeOrderStatus: jest.fn().mockResolvedValue(undefined), writeDisputeDecided: jest.fn().mockResolvedValue(undefined), emitOrderStatus: jest.fn() };
  const stellar: any = {
    getTradeStatus: jest.fn(),
    getTradeStatusStrict: jest.fn().mockResolvedValue(onChainTradeFor(order, 'FUNDED')),
  };
  const cfg: any = { rpcUrl: 'x', escrowContractId: 'CXXX', escrowContractIdsExtra: [] };
  const svc: any = withDefaultPosition(new IndexerService(prisma, cfg, notifications, stellar, {} as any) as any);
  const land = () =>
    svc.applyEvent({ id: '0019635731483852800-0000000000', topic: [TOPIC_TRADE_CREATED, TOPIC_TRADE_ID], value: VALUE_EMPTY, contractId: 'CXXX', txHash: HASH });
  const writes = () => prisma.order.updateMany.mock.calls.map((c: any[]) => c[0]);
  const statusWrites = () => writes().filter((w: any) => w.data.status !== undefined);
  return { land, prisma, notifications, writes, statusWrites };
}

describe('a lock that lands after the provider stood down does not fund a top-up through the indexer', () => {
  beforeEach(() => jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['MATCHED', 'refused', { refused: true }],
    ['CANCELLED', 'refused', { refused: true }],
    ['AWAITING_ONCHAIN', 'refused', { refused: true }],
    ['EXPIRED', 'refused', { refused: true }],
    ['MATCHED', 'suspended', { status: 'SUSPENDED' }],
    ['CANCELLED', 'revoked', { status: 'REVOKED' }],
  ])('a %s top-up of a %s provider: the hash is kept, no status is written, nobody is told', async (status, _n, standing) => {
    const { land, writes, statusWrites, notifications } = make(status, standing as Standing);
    await expect(land()).resolves.toBe(0);
    expect(statusWrites()).toEqual([]);
    expect(writes()).toEqual([{ where: { id: 'ord-1', lockTxHash: null }, data: { lockTxHash: HASH } }]);
    expect(notifications.writeOrderStatus).not.toHaveBeenCalled();
    expect(notifications.emitOrderStatus).not.toHaveBeenCalled();
  });

  it('a replay of the same event does the same and leaves the position alone', async () => {
    const { land, writes } = make('CANCELLED', { refused: true });
    await land();
    await land();
    expect(writes().some((w: any) => w.data.eventPos !== undefined || w.where.eventPos !== undefined)).toBe(false);
  });

  it.each(['MATCHED', 'CANCELLED', 'EXPIRED'])('an approved provider still reaches FUNDED from %s', async (status) => {
    const { land, statusWrites, notifications } = make(status);
    await expect(land()).resolves.toBe(1);
    expect(statusWrites()[0].data.status).toBe('FUNDED');
    expect(notifications.writeOrderStatus).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'FUNDED');
    expect(notifications.emitOrderStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'ord-1' }), 'FUNDED');
  });

  it('an approved provider with no person link is not treated as refused', async () => {
    const { land, statusWrites } = make('MATCHED', { personId: null, refused: true });
    await land();
    expect(statusWrites()[0].data.status).toBe('FUNDED');
  });

  it('a withdrawal still reopens whatever the provider has become', async () => {
    const { land, statusWrites } = make('CANCELLED', { refused: true, status: 'SUSPENDED' }, { flow: 'WITHDRAW' });
    await land();
    expect(statusWrites()[0].data.status).toBe('FUNDED');
  });

  it('an order already FUNDED is not looked up at all', async () => {
    const { land, prisma } = make('FUNDED', { refused: true });
    await land();
    expect(prisma.lp.findUnique).not.toHaveBeenCalled();
  });
});
