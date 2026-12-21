import { Logger } from '@nestjs/common';
import { nativeToScVal } from '@stellar/stellar-sdk';
import { IndexerService } from './indexer.service';
import { StellarReadService } from '../stellar/stellar-read.service';
import { eventAt, withDefaultPosition } from './indexer-test-kit';
import { eventPosOf } from './event-position';

const TOPIC_TRADE_CREATED = 'AAAADwAAAA10cmFkZV9jcmVhdGVkAAAA';
const TOPIC_FIAT_PAID = 'AAAADwAAAAlmaWF0X3BhaWQAAAA=';
const TOPIC_TRADE_ID = 'AAAADQAAACC/wTx2FfH6j+s3LiPFn43hIOgX8EfX3HT57X89mqxugw==';
const VALUE_EMPTY = 'AAAAEQAAAAEAAAAA';

const eventLedger = () => {
  const seen = new Set<string>();
  return {
    createMany: jest.fn(async ({ data }: any) => {
      const rows = Array.isArray(data) ? data : [data];
      const fresh = rows.filter((r: any) => !seen.has(r.id));
      fresh.forEach((r: any) => seen.add(r.id));
      return { count: fresh.length };
    }),
  };
};

const nonSeedWrites = (prisma: any) =>
  prisma.order.updateMany.mock.calls.filter((c: any) => c[0].data.eventPos === undefined);

const TOPIC_RESOLVED = nativeToScVal('resolved', { type: 'symbol' });
const TOPIC_DISPUTED = nativeToScVal('disputed', { type: 'symbol' });
const TOPIC_RELEASED = nativeToScVal('released', { type: 'symbol' });
const TOPIC_REFUNDED = nativeToScVal('refunded', { type: 'symbol' });
const tradeIdTopic = (hex: string) => nativeToScVal(Buffer.from(hex, 'hex'));

const TRADE_ID_A = 'a'.repeat(64);

function boundTrade(order: any, overrides: Record<string, any> = {}) {
  const isTopUp = order.flow === 'TOP_UP';
  return {
    status: 'FUNDED',
    settledAt: 0,
    usdcAmount: order.usdcAmount,
    fiatAmount: order.fiatAmount,
    fiatCurrency: order.fiatCurrency,
    flow: isTopUp ? 0 : 1,
    usdcProvider: isTopUp ? order.lpWallet : order.userAddress,
    usdcRecipient: isTopUp ? order.userAddress : order.lpWallet,
    confirmer: isTopUp ? order.lpWallet : order.userAddress,
    platformWallet: order.platformWallet,
    lpWallet: order.lpWallet,
    platformFeeBps: order.platformFeeBps,
    lpFeeBps: order.lpFeeBps,
    payDeadline: order.payDeadline,
    confirmDeadline: order.confirmDeadline,
    disputeDeadline: order.disputeDeadline,
    ...overrides,
  };
}

describe('IndexerService.applyEvent', () => {
  function make(
    orderStatus = 'MATCHED',
    opts: {
      cfgOverrides?: any;
      stellarOverrides?: any;
      orderOverrides?: any;
      tradeId?: string;
      updateManyCount?: number;
    } = {},
  ) {
    const order = {
      id: 'ord-1',
      tradeId: opts.tradeId ?? TRADE_ID_A,
      userAddress: 'GUSER',
      lpWallet: 'GLP',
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
      ...opts.orderOverrides,
    };
    let eventPos = BigInt(opts.orderOverrides?.eventPos ?? 0);
    const prisma = {
      indexedEvent: eventLedger(),
      order: {
        findUnique: jest.fn().mockResolvedValue(order),
        update: jest.fn().mockResolvedValue(order),
        updateMany: jest.fn(async ({ where, data }: any) => {
          const lt = where?.eventPos?.lt;
          if (lt !== undefined && !(eventPos < lt)) return { count: 0 };
          const count = opts.updateManyCount ?? 1;
          if (count > 0 && data?.eventPos !== undefined) eventPos = data.eventPos;
          return { count };
        }),
      },
      adminAudit: { create: jest.fn().mockResolvedValue(undefined) },
    } as any;
    const tx = { ...prisma };
    prisma.$transaction = jest.fn(async (fn: any) => fn(tx));
    const cfg = { rpcUrl: 'x', escrowContractId: 'CXXX', escrowContractIdsExtra: [], ...opts.cfgOverrides } as any;
    const notifications = { writeOrderStatus: jest.fn().mockResolvedValue(undefined), writeDisputeDecided: jest.fn().mockResolvedValue(undefined), emitOrderStatus: jest.fn() } as any;
    const stellar = {
      getTradeStatusStrict: jest.fn().mockResolvedValue(boundTrade(order)),
      ...opts.stellarOverrides,
    } as any;
    const userReputation = { recordDisputeLost: jest.fn().mockResolvedValue(undefined) } as any;
    return {
      svc: withDefaultPosition(new IndexerService(prisma, cfg, notifications, stellar, userReputation) as any),
      order,
      eventPos: () => eventPos,
      prisma,
      tx,
      notifications,
      stellar,
      cfg,
      userReputation,
    };
  }

  it('decodes trade_created → FUNDED, advances a pre-FUNDED order, and notifies', async () => {
    const { svc, prisma, notifications, tx } = make('MATCHED');
    const advanced = await svc.applyEvent({
      topic: [TOPIC_TRADE_CREATED, TOPIC_TRADE_ID],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
    });
    expect(advanced).toBe(1);
    expect(prisma.order.findUnique.mock.calls[0][0].where.tradeId).toMatch(/^[0-9a-f]{64}$/);
    expect(prisma.order.updateMany.mock.calls[0][0].data.status).toBe('FUNDED');
    expect(notifications.writeOrderStatus).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'ord-1' }),
      'FUNDED',
    );
    expect(notifications.emitOrderStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'ord-1' }), 'FUNDED');
    expect(notifications.writeOrderStatus.mock.calls[0][0]).toBe(tx);
  });

  const LOCK_HASH = 'ab'.repeat(32);
  const lockWrites = (prisma: any) =>
    prisma.order.updateMany.mock.calls.filter((c: any) => 'lockTxHash' in c[0].data);

  it('records the lock transaction hash on trade_created, lowercased', async () => {
    const { svc, prisma } = make('MATCHED');
    await svc.applyEvent({
      topic: [TOPIC_TRADE_CREATED, TOPIC_TRADE_ID],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
      txHash: LOCK_HASH.toUpperCase(),
    });
    expect(lockWrites(prisma)).toEqual([
      [{ where: { id: 'ord-1', lockTxHash: null }, data: { lockTxHash: LOCK_HASH } }],
    ]);
  });

  it('records the lock hash even when the order is already FUNDED', async () => {
    const { svc, prisma } = make('FUNDED');
    const advanced = await svc.applyEvent({
      topic: [TOPIC_TRADE_CREATED, TOPIC_TRADE_ID],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
      txHash: LOCK_HASH,
    });
    expect(advanced).toBe(0);
    expect(lockWrites(prisma)).toHaveLength(1);
    expect(lockWrites(prisma)[0][0].where).toEqual({ id: 'ord-1', lockTxHash: null });
  });

  it('writes the lock hash only where none is recorded, so an existing one is never overwritten', async () => {
    const { svc, prisma } = make('FUNDED', { orderOverrides: { lockTxHash: 'cd'.repeat(32) } });
    await svc.applyEvent({
      topic: [TOPIC_TRADE_CREATED, TOPIC_TRADE_ID],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
      txHash: LOCK_HASH,
    });
    expect(lockWrites(prisma)).toHaveLength(1);
    expect(lockWrites(prisma).every((c: any) => c[0].where.lockTxHash === null)).toBe(true);
  });

  it('records no lock hash for a malformed hash, for another event, or for a refused contract', async () => {
    for (const txHash of ['not-a-hash', undefined]) {
      const { svc, prisma } = make('MATCHED');
      await svc.applyEvent({ topic: [TOPIC_TRADE_CREATED, TOPIC_TRADE_ID], value: VALUE_EMPTY, contractId: 'CXXX', txHash });
      expect(lockWrites(prisma)).toHaveLength(0);
    }
    const other = make('MATCHED');
    await other.svc.applyEvent({ topic: [TOPIC_FIAT_PAID, TOPIC_TRADE_ID], value: VALUE_EMPTY, contractId: 'CXXX', txHash: LOCK_HASH });
    expect(lockWrites(other.prisma)).toHaveLength(0);
    const wrong = make('MATCHED');
    await wrong.svc.applyEvent({ topic: [TOPIC_TRADE_CREATED, TOPIC_TRADE_ID], value: VALUE_EMPTY, contractId: 'CWRONG', txHash: LOCK_HASH });
    expect(lockWrites(wrong.prisma)).toHaveLength(0);
  });

  it('REFUSES to advance when the on-chain trade is underfunded against the order (X0)', async () => {
    const errSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { svc, order, prisma, notifications, stellar } = make('MATCHED');
    stellar.getTradeStatusStrict.mockImplementation(async () =>
      boundTrade({ ...order, usdcAmount: 1n }),
    );

    const advanced = await svc.applyEvent({
      topic: [TOPIC_TRADE_CREATED, TOPIC_TRADE_ID],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
      txHash: LOCK_HASH,
    });

    expect(advanced).toBe(0);
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
    expect(notifications.writeOrderStatus).not.toHaveBeenCalled();
    expect(notifications.emitOrderStatus).not.toHaveBeenCalled();
    expect(notifications.writeDisputeDecided).not.toHaveBeenCalled();
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('REFUSING to bind'));
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('usdcAmount'));
    errSpy.mockRestore();
  });

  it('REFUSES to advance when the on-chain trade pays a wallet the order never matched (X0)', async () => {
    const errSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { svc, order, prisma, notifications, stellar } = make('MATCHED');
    stellar.getTradeStatusStrict.mockImplementation(async () =>
      boundTrade(order, { usdcRecipient: 'GATTACKER' }),
    );

    const advanced = await svc.applyEvent({
      topic: [TOPIC_TRADE_CREATED, TOPIC_TRADE_ID],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
      txHash: LOCK_HASH,
    });

    expect(advanced).toBe(0);
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
    expect(notifications.writeOrderStatus).not.toHaveBeenCalled();
    expect(notifications.emitOrderStatus).not.toHaveBeenCalled();
    expect(notifications.writeDisputeDecided).not.toHaveBeenCalled();
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('usdcRecipient'));
    errSpy.mockRestore();
  });

  it('fails closed when get_trade returns nothing for an unbound order', async () => {
    const { svc, prisma, notifications, stellar } = make('MATCHED');
    stellar.getTradeStatusStrict.mockResolvedValue(null);

    const advanced = await svc.applyEvent({
      topic: [TOPIC_TRADE_CREATED, TOPIC_TRADE_ID],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
    });

    expect(advanced).toBe(0);
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
    expect(notifications.writeOrderStatus).not.toHaveBeenCalled();
    expect(notifications.emitOrderStatus).not.toHaveBeenCalled();
    expect(notifications.writeDisputeDecided).not.toHaveBeenCalled();
  });

  it('binds against the contract the event came from, not cfg.escrowContractId', async () => {
    const { svc, stellar } = make('MATCHED', { cfgOverrides: { escrowContractIdsExtra: ['CEXTRA'] } });

    await svc.applyEvent({
      topic: [TOPIC_TRADE_CREATED, TOPIC_TRADE_ID],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
    });

    expect(stellar.getTradeStatusStrict).toHaveBeenCalledWith('CXXX', TRADE_ID_A);
  });

  it('does not re-verify an order already bound on chain (FUNDED → FIAT_PAID)', async () => {
    const { svc, prisma, stellar } = make('FUNDED');

    const advanced = await svc.applyEvent({
      topic: [TOPIC_FIAT_PAID, TOPIC_TRADE_ID],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
    });

    expect(advanced).toBe(1);
    expect(stellar.getTradeStatusStrict).not.toHaveBeenCalled();
    expect(prisma.order.updateMany.mock.calls[0][0].data.status).toBe('FIAT_PAID');
  });

  it('keeps the transaction hash the chain reported, because SEP-24 cannot report completed without one', async () => {
    const { svc, prisma } = make('FIAT_PAID');
    const advanced = await svc.applyEvent({
      topic: [TOPIC_RELEASED, tradeIdTopic(TRADE_ID_A)],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
      txHash: 'a1b2c3d4e5f60718293a4b5c6d7e8f901a2b3c4d5e6f708192a3b4c5d6e7f801',
    } as any);
    expect(advanced).toBe(1);
    const written = prisma.order.updateMany.mock.calls[0][0].data;
    expect(written.status).toBe('RELEASED');
    expect(written.settlementTxHash).toBe(
      'a1b2c3d4e5f60718293a4b5c6d7e8f901a2b3c4d5e6f708192a3b4c5d6e7f801',
    );
  });

  it('settles even when the chain reported no hash, rather than refusing the transition', async () => {
    const { svc, prisma } = make('FIAT_PAID');
    await svc.applyEvent({
      topic: [TOPIC_RELEASED, tradeIdTopic(TRADE_ID_A)],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
    } as any);
    const written = prisma.order.updateMany.mock.calls[0][0].data;
    expect(written.status).toBe('RELEASED');
    expect(written.settlementTxHash).toBeUndefined();
  });

  it('does NOT notify (and returns 0) when the order is already ahead — notify-gate fix', async () => {
    const { svc, prisma, notifications } = make('RELEASED');
    const advanced = await svc.applyEvent({
      topic: [TOPIC_FIAT_PAID, TOPIC_TRADE_ID],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
    });
    expect(advanced).toBe(0);
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
    expect(notifications.writeOrderStatus).not.toHaveBeenCalled();
    expect(notifications.emitOrderStatus).not.toHaveBeenCalled();
    expect(notifications.writeDisputeDecided).not.toHaveBeenCalled();
  });

  it('a trade_created event on an AWAITING_ONCHAIN WITHDRAW order DOES advance to FUNDED', async () => {
    const { svc, prisma, notifications } = make('AWAITING_ONCHAIN');
    const advanced = await svc.applyEvent({
      topic: [TOPIC_TRADE_CREATED, TOPIC_TRADE_ID],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
    });
    expect(advanced).toBe(1);
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'ord-1', status: { in: expect.arrayContaining(['AWAITING_ONCHAIN']) } },
      data: { status: 'FUNDED' },
    });
    expect(notifications.writeOrderStatus).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'FUNDED');
    expect(notifications.emitOrderStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'ord-1' }), 'FUNDED');
  });

  it('a genuinely raced-away update (updateMany count 0 despite a stale local status match) does not notify', async () => {
    const { svc, prisma, notifications } = make('MATCHED', { updateManyCount: 0 });
    const advanced = await svc.applyEvent({
      topic: [TOPIC_TRADE_CREATED, TOPIC_TRADE_ID],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
    });
    expect(advanced).toBe(0);
    expect(prisma.order.updateMany).toHaveBeenCalledTimes(1);
    expect(notifications.writeOrderStatus).not.toHaveBeenCalled();
    expect(notifications.emitOrderStatus).not.toHaveBeenCalled();
    expect(notifications.writeDisputeDecided).not.toHaveBeenCalled();
  });

  it('ignores an undecodable / unknown event without touching the DB', async () => {
    const { svc, prisma, notifications } = make();
    const advanced = await svc.applyEvent({ topic: ['not-base64!!', TOPIC_TRADE_ID], value: '' });
    expect(advanced).toBe(0);
    expect(prisma.order.findUnique).not.toHaveBeenCalled();
    expect(notifications.writeOrderStatus).not.toHaveBeenCalled();
    expect(notifications.emitOrderStatus).not.toHaveBeenCalled();
    expect(notifications.writeDisputeDecided).not.toHaveBeenCalled();
  });

  it('decodes released → RELEASED and stamps settledAt (direct settlement, no dispute)', async () => {
    const { svc, prisma, notifications } = make('FIAT_PAID');
    const advanced = await svc.applyEvent({
      topic: [TOPIC_RELEASED, tradeIdTopic(TRADE_ID_A)],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
    });
    expect(advanced).toBe(1);
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'ord-1', status: { in: expect.arrayContaining(['FIAT_PAID']) }, eventPos: { lt: expect.any(BigInt) } },
      data: { status: 'RELEASED', settledStatus: 'RELEASED', settledAt: expect.any(Date) },
    });
    expect(notifications.writeOrderStatus).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'RELEASED');
    expect(notifications.emitOrderStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'ord-1' }), 'RELEASED');
  });

  it('backfills settlementTxHash and notifies when another writer already set RELEASED, so a lost race loses neither', async () => {
    const { svc, prisma, notifications } = make('RELEASED');
    prisma.order.findUnique.mockResolvedValueOnce({
      id: 'ord-1',
      tradeId: TRADE_ID_A,
      status: 'RELEASED',
      settlementTxHash: null,
      userAddress: 'GUSER',
      lpWallet: 'GLP',
      flow: 'TOP_UP',
    });
    prisma.order.updateMany.mockResolvedValueOnce({ count: 1 });
    const advanced = await svc.applyEvent({
      topic: [TOPIC_RELEASED, tradeIdTopic(TRADE_ID_A)],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
      txHash: 'a1b2c3d4e5f60718293a4b5c6d7e8f901a2b3c4d5e6f708192a3b4c5d6e7f801',
    });
    expect(advanced).toBe(0);
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'ord-1', status: 'RELEASED', settlementTxHash: null },
      data: { settlementTxHash: 'a1b2c3d4e5f60718293a4b5c6d7e8f901a2b3c4d5e6f708192a3b4c5d6e7f801' },
    });
    expect(notifications.writeOrderStatus).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'ord-1' }),
      'RELEASED',
    );
    expect(notifications.emitOrderStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'ord-1' }), 'RELEASED');
  });

  it('backfills when another writer wins the race WHILE the indexer awaits the chain, which is the common case', async () => {
    const { svc, prisma, notifications } = make('FIAT_PAID', { updateManyCount: 0 });
    prisma.order.findUnique
      .mockResolvedValueOnce({
        id: 'ord-1',
        tradeId: TRADE_ID_A,
        status: 'FIAT_PAID',
        settlementTxHash: null,
        userAddress: 'GUSER',
        lpWallet: 'GLP',
        flow: 'TOP_UP',
      })
      .mockResolvedValueOnce({
        id: 'ord-1',
        tradeId: TRADE_ID_A,
        status: 'RELEASED',
        settlementTxHash: null,
        userAddress: 'GUSER',
        lpWallet: 'GLP',
        flow: 'TOP_UP',
      });
    prisma.order.updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });
    const advanced = await svc.applyEvent({
      topic: [TOPIC_RELEASED, tradeIdTopic(TRADE_ID_A)],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
      txHash: 'a1b2c3d4e5f60718293a4b5c6d7e8f901a2b3c4d5e6f708192a3b4c5d6e7f801',
    });
    expect(advanced).toBe(0);
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'ord-1', status: 'RELEASED', settlementTxHash: null },
      data: { settlementTxHash: 'a1b2c3d4e5f60718293a4b5c6d7e8f901a2b3c4d5e6f708192a3b4c5d6e7f801' },
    });
    expect(notifications.writeOrderStatus).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'ord-1' }),
      'RELEASED',
    );
    expect(notifications.emitOrderStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'ord-1' }), 'RELEASED');
  });

  it('refuses to store a settlement hash that is not a transaction hash, whatever the RPC said', async () => {
    const { svc, prisma } = make('RELEASED');
    prisma.order.findUnique.mockResolvedValueOnce({
      id: 'ord-1',
      tradeId: TRADE_ID_A,
      status: 'RELEASED',
      settlementTxHash: null,
    });
    await svc.applyEvent({
      topic: [TOPIC_RELEASED, tradeIdTopic(TRADE_ID_A)],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
      txHash: 'not-a-hash',
    });
    expect(nonSeedWrites(prisma)).toEqual([]);
  });

  it('does not touch or re-notify a RELEASED row that already carries a hash', async () => {
    const { svc, prisma, notifications } = make('RELEASED');
    prisma.order.findUnique.mockResolvedValueOnce({
      id: 'ord-1',
      tradeId: TRADE_ID_A,
      status: 'RELEASED',
      settlementTxHash: 'c3d4e5f60718293a4b5c6d7e8f901a2b3c4d5e6f708192a3b4c5d6e7f801a1b2',
    });
    await svc.applyEvent({
      topic: [TOPIC_RELEASED, tradeIdTopic(TRADE_ID_A)],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
      txHash: 'd4e5f60718293a4b5c6d7e8f901a2b3c4d5e6f708192a3b4c5d6e7f801a1b2c3',
    });
    expect(nonSeedWrites(prisma)).toEqual([]);
    expect(notifications.writeOrderStatus).not.toHaveBeenCalled();
    expect(notifications.emitOrderStatus).not.toHaveBeenCalled();
    expect(notifications.writeDisputeDecided).not.toHaveBeenCalled();
  });

  it('carries the chain-latched dispute deadline into the order on a direct settlement', async () => {
    const { svc, prisma, stellar } = make('FIAT_PAID');
    stellar.getTradeStatusStrict.mockResolvedValue({
      status: 'RELEASED',
      settledAt: 1_700_000_000,
      postSettleDeadline: 1_700_003_600n,
    });
    await svc.applyEvent({
      topic: [TOPIC_RELEASED, tradeIdTopic(TRADE_ID_A)],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
    });
    const { data } = prisma.order.updateMany.mock.calls[0][0];
    expect(data.postSettleDeadline).toBe(1_700_003_600n);
    expect(data.settledAt).toEqual(new Date(1_700_000_000 * 1000));
  });

  it('hands the notice writer the settlement it just wrote, so the notice can read the dispute deadline', async () => {
    const { svc, notifications, stellar } = make('FIAT_PAID', { orderOverrides: { settledAt: null, postSettleDeadline: null } });
    stellar.getTradeStatusStrict.mockResolvedValue({
      status: 'RELEASED',
      settledAt: 1_700_000_000,
      postSettleDeadline: 1_700_003_600n,
    });
    await svc.applyEvent({
      topic: [TOPIC_RELEASED, tradeIdTopic(TRADE_ID_A)],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
    });
    const passed = notifications.writeOrderStatus.mock.calls[0][1];
    expect(passed.postSettleDeadline).toBe(1_700_003_600n);
    expect(passed.settledAt).toEqual(new Date(1_700_000_000 * 1000));
  });

  it('does not persist a zero deadline, which only ever means not yet settled', async () => {
    const { svc, prisma, stellar } = make('FIAT_PAID');
    stellar.getTradeStatusStrict.mockResolvedValue({
      status: 'RELEASED',
      settledAt: 1_700_000_000,
      postSettleDeadline: 0n,
    });
    await svc.applyEvent({
      topic: [TOPIC_RELEASED, tradeIdTopic(TRADE_ID_A)],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
    });
    const { data } = prisma.order.updateMany.mock.calls[0][0];
    expect('postSettleDeadline' in data).toBe(false);
  });

  it('leaves the latched deadline unset rather than inventing one when the chain read fails', async () => {
    const { svc, prisma, stellar } = make('FIAT_PAID');
    stellar.getTradeStatusStrict.mockRejectedValue(new Error('rpc down'));
    await svc.applyEvent({
      topic: [TOPIC_RELEASED, tradeIdTopic(TRADE_ID_A)],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
    });
    const { data } = prisma.order.updateMany.mock.calls[0][0];
    expect('postSettleDeadline' in data).toBe(false);
  });

  it('a resolved settlement does not persist a zero deadline either', async () => {
    const { svc, prisma, stellar } = make('DISPUTED');
    stellar.getTradeStatusStrict.mockResolvedValue({
      status: 'RELEASED',
      settledAt: 1_700_000_500,
      postSettleDeadline: 0n,
    });
    await svc.applyEvent({
      id: eventAt(100, 0, 442).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value: nativeToScVal({ released: true, post_settle: false }),
      contractId: 'CXXX',
    });
    const { data } = prisma.order.updateMany.mock.calls[0][0];
    expect('postSettleDeadline' in data).toBe(false);
  });

  it('a dispute resolved into a settlement latches its deadline too', async () => {
    const { svc, prisma, stellar } = make('DISPUTED');
    stellar.getTradeStatusStrict.mockResolvedValue({
      status: 'RELEASED',
      settledAt: 1_700_000_500,
      postSettleDeadline: 1_700_004_100n,
    });
    await svc.applyEvent({
      id: eventAt(100, 0, 458).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value: nativeToScVal({ released: true, post_settle: false }),
      contractId: 'CXXX',
    });
    const { data } = prisma.order.updateMany.mock.calls[0][0];
    expect(data.postSettleDeadline).toBe(1_700_004_100n);
  });

  it('decodes refunded → REFUNDED and stamps settledAt (direct settlement, no dispute)', async () => {
    const { svc, prisma, notifications } = make('FUNDED');
    const advanced = await svc.applyEvent({
      topic: [TOPIC_REFUNDED, tradeIdTopic(TRADE_ID_A)],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
    });
    expect(advanced).toBe(1);
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'ord-1', status: { in: expect.arrayContaining(['FUNDED']) }, eventPos: { lt: expect.any(BigInt) } },
      data: { status: 'REFUNDED', settledStatus: 'REFUNDED', settledAt: expect.any(Date) },
    });
    expect(notifications.writeOrderStatus).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'REFUNDED');
    expect(notifications.emitOrderStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'ord-1' }), 'REFUNDED');
  });

  it('trade_created (FUNDED target) never touches settledAt', async () => {
    const { svc, prisma } = make('MATCHED');
    await svc.applyEvent({
      topic: [TOPIC_TRADE_CREATED, TOPIC_TRADE_ID],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
    });
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'ord-1', status: { in: expect.arrayContaining(['MATCHED']) } },
      data: { status: 'FUNDED' },
    });
  });

  describe('IndexerService.applyEvent — a settling event seeds the order position (ADR 0045 §2, step 3)', () => {
    const TOPIC_EARLY = nativeToScVal('early_released', { type: 'symbol' });
    const at = eventAt;
    const settle = (topic: any, position: any, extra: Record<string, any> = {}) => ({
      topic: [topic, tradeIdTopic(TRADE_ID_A)],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
      ...position,
      ...extra,
    });
    const seedWrites = (prisma: any) =>
      prisma.order.updateMany.mock.calls.filter((c: any) => c[0].where.eventPos !== undefined && c[0].data.status === undefined);

    it.each([
      ['released', TOPIC_RELEASED],
      ['early_released', TOPIC_EARLY],
      ['refunded', TOPIC_REFUNDED],
    ])('a %s event records its position on the order, monotone and with no status in the write', async (_n, topic) => {
      const { svc, prisma, eventPos } = make('FIAT_PAID', { stellarOverrides: { getTradeStatusStrict: jest.fn().mockResolvedValue(null) } });
      await svc.applyEvent(settle(topic, at(500, 3, 1)));
      const pos = eventPosOf(eventAt(500, 3, 1));
      expect(eventPos()).toBe(pos);
      expect(seedWrites(prisma)).toEqual([[{ where: { id: 'ord-1', eventPos: { lt: pos } }, data: { eventPos: pos } }]]);
    });

    it('records the position also when the row already sits at the event\'s target and the hash is already stored', async () => {
      const { svc, eventPos } = make('RELEASED', { orderOverrides: { settlementTxHash: 'ab'.repeat(32) } });
      expect(await svc.applyEvent(settle(TOPIC_RELEASED, at(500), { txHash: 'ab'.repeat(32) }))).toBe(0);
      expect(eventPos()).toBe(eventPosOf(at(500)));
    });

    it('records the position when the row was settled by a page load before the event was indexed', async () => {
      const { svc, eventPos } = make('REFUNDED', { orderOverrides: { settlementTxHash: null } });
      await svc.applyEvent(settle(TOPIC_REFUNDED, at(700, 1, 0)));
      expect(eventPos()).toBe(eventPosOf(at(700, 1, 0)));
    });

    it('never moves the position back when an older settling event is delivered after a newer one', async () => {
      const { svc, eventPos } = make('RELEASED', { orderOverrides: { eventPos: eventPosOf(at(900)) } });
      await svc.applyEvent(settle(TOPIC_RELEASED, at(800)));
      expect(eventPos()).toBe(eventPosOf(at(900)));
    });

    it('refuses a settling event with no usable position instead of settling the order unordered', async () => {
      const { svc, prisma } = make('FIAT_PAID');
      await expect(svc.applyEvent(settle(TOPIC_RELEASED, { id: eventAt(5, 0, 0).id.replace('-', 'x') }))).rejects.toThrow(/position/);
      expect(prisma.order.updateMany).not.toHaveBeenCalled();
    });

    it('a pre-settlement verdict records its position too, because it is a settlement', async () => {
      const { svc, eventPos } = make('DISPUTED', { stellarOverrides: { getTradeStatusStrict: jest.fn().mockResolvedValue(null) } });
      await svc.applyEvent({
        topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
        value: nativeToScVal({ released: true, post_settle: false }),
        contractId: 'CXXX',
        ...at(600, 2, 0),
      });
      expect(eventPos()).toBe(eventPosOf(at(600, 2, 0)));
    });

    it('a refund and its verdict in one operation both land, because the verdict write is not guarded by the position', async () => {
      const { svc, prisma, eventPos } = make('DISPUTED', { stellarOverrides: { getTradeStatusStrict: jest.fn().mockResolvedValue(null) } });
      await svc.applyEvent(settle(TOPIC_REFUNDED, at(600, 2, 0)));
      await svc.applyEvent({
        topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
        value: nativeToScVal({ released: false, post_settle: false }),
        contractId: 'CXXX',
        ...at(600, 2, 1),
      });
      const verdict = prisma.order.updateMany.mock.calls.find((c: any) => c[0].data.resolution === 'refunded');
      expect(verdict).toBeDefined();
      expect(verdict[0].where.eventPos).toBeUndefined();
      expect(eventPos()).toBe(eventPosOf(at(600, 2, 1)));
    });
  });

  describe('IndexerService.applyEvent — a dispute applies in its own order and asks the chain nothing (ADR 0045 §3, step 5)', () => {
    const at = eventAt;
    const raised = (position: any, extra: Record<string, any> = {}) => ({
      topic: [TOPIC_DISPUTED, tradeIdTopic(TRADE_ID_A)],
      value: nativeToScVal(null),
      contractId: 'CXXX',
      ...position,
      ...extra,
    });
    const neverRead = () => ({ getTradeStatusStrict: jest.fn().mockRejectedValue(new Error('rpc down')) });

    it.each(['FUNDED', 'FIAT_PAID', 'DISPUTED'])(
      'a raise on a %s row writes its position and then the status and the event time, in two writes of one transaction, the first requiring a newer position',
      async (status) => {
        const { svc, prisma, notifications, stellar, eventPos, tx } = make(status, { stellarOverrides: neverRead() });
        const eventTime = '2026-03-04T05:06:07.000Z';
        expect(await svc.applyEvent(raised(at(900, 2, 0), { ledgerClosedAt: eventTime }))).toBe(1);
        const pos = eventPosOf(at(900, 2, 0));
        const calls = prisma.order.updateMany.mock.calls;
        expect(calls[0][0]).toEqual({ where: { id: 'ord-1', eventPos: { lt: pos } }, data: { eventPos: pos } });
        expect(calls[1][0]).toEqual({ where: { id: 'ord-1' }, data: { status: 'DISPUTED', disputeAt: new Date(eventTime) } });
        expect(eventPos()).toBe(pos);
        expect(notifications.writeOrderStatus.mock.calls[0][0]).toBe(tx);
        expect(notifications.writeOrderStatus).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'DISPUTED', { disputedAt: new Date(eventTime) });
        expect(notifications.emitOrderStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'ord-1' }), 'DISPUTED');
        expect(stellar.getTradeStatusStrict).not.toHaveBeenCalled();
      },
    );

    it.each(['EXPIRED', 'CANCELLED'])(
      'a raise on a %s row binds the trade once, as before, and still writes its position, then the status and the event time, in two writes of one transaction',
      async (status) => {
        const { svc, prisma, stellar, eventPos } = make(status);
        const eventTime = '2026-03-04T05:06:07.000Z';
        expect(await svc.applyEvent(raised(at(900, 2, 0), { ledgerClosedAt: eventTime }))).toBe(1);
        const pos = eventPosOf(at(900, 2, 0));
        expect(stellar.getTradeStatusStrict).toHaveBeenCalledTimes(1);
        const calls = prisma.order.updateMany.mock.calls;
        expect(calls[0][0]).toEqual({ where: { id: 'ord-1', eventPos: { lt: pos } }, data: { eventPos: pos } });
        expect(calls[1][0]).toEqual({ where: { id: 'ord-1' }, data: { status: 'DISPUTED', disputeAt: new Date(eventTime) } });
        expect(eventPos()).toBe(pos);
      },
    );

    it.each(['RELEASED', 'REFUNDED'])(
      'a raise after settlement (%s) is recorded although the chain cannot be read, so the later verdict has a round to close (RED 9)',
      async (status) => {
        const { svc, prisma, notifications } = make(status, {
          orderOverrides: { eventPos: eventPosOf(at(800)) },
          stellarOverrides: neverRead(),
        });
        expect(await svc.applyEvent(raised(at(900), { ledgerClosedAt: '2026-03-04T05:06:07.000Z' }))).toBe(1);
        expect(prisma.order.updateMany.mock.calls[1][0].data).toMatchObject({ status: 'DISPUTED', disputeAt: new Date('2026-03-04T05:06:07.000Z') });
        expect(notifications.writeOrderStatus).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'DISPUTED', { disputedAt: new Date('2026-03-04T05:06:07.000Z') });
        expect(notifications.emitOrderStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'ord-1' }), 'DISPUTED');
      },
    );

    it('the same raise delivered twice applies once and notifies once', async () => {
      const { svc, notifications } = make('FIAT_PAID');
      expect(await svc.applyEvent(raised(at(900)))).toBe(1);
      expect(await svc.applyEvent(raised(at(900)))).toBe(0);
      expect(notifications.writeOrderStatus).toHaveBeenCalledTimes(1);
    });

    it('a raise redelivered after the order settled is refused by the settlement position, without any chain read (RED 13)', async () => {
      const { svc, notifications, stellar, eventPos } = make('RELEASED', {
        orderOverrides: { eventPos: eventPosOf(at(1000)) },
        stellarOverrides: neverRead(),
      });
      expect(await svc.applyEvent(raised(at(900)))).toBe(0);
      expect(notifications.writeOrderStatus).not.toHaveBeenCalled();
      expect(notifications.emitOrderStatus).not.toHaveBeenCalled();
      expect(notifications.writeDisputeDecided).not.toHaveBeenCalled();
      expect(stellar.getTradeStatusStrict).not.toHaveBeenCalled();
      expect(eventPos()).toBe(eventPosOf(at(1000)));
    });

    it('resolve then raise in one ledger, then a replay of the raise: the raise applies once and the replay does not re-dispute the row (PIN 8)', async () => {
      const { svc, notifications, eventPos } = make('FIAT_PAID', { stellarOverrides: { getTradeStatusStrict: jest.fn().mockResolvedValue(null) } });
      await svc.applyEvent({ topic: [TOPIC_RELEASED, tradeIdTopic(TRADE_ID_A)], value: VALUE_EMPTY, contractId: 'CXXX', ...at(700, 5, 0) });
      expect(eventPos()).toBe(eventPosOf(at(700, 5, 0)));
      notifications.writeOrderStatus.mockClear();
      expect(await svc.applyEvent(raised(at(700, 9, 0)))).toBe(1);
      expect(await svc.applyEvent(raised(at(700, 9, 0)))).toBe(0);
      expect(notifications.writeOrderStatus).toHaveBeenCalledTimes(1);
      expect(eventPos()).toBe(eventPosOf(at(700, 9, 0)));
    });

    it.each(['released', 'refunded'])(
      'a replayed %s event cannot overwrite a newer dispute (B1)',
      async (name) => {
        const topic = nativeToScVal(name, { type: 'symbol' });
        const { svc, prisma, notifications, eventPos } = make('DISPUTED', {
          orderOverrides: { eventPos: eventPosOf(at(103)) },
          updateManyCount: 1,
        });
        expect(await svc.applyEvent({ topic: [topic, tradeIdTopic(TRADE_ID_A)], value: VALUE_EMPTY, contractId: 'CXXX', ...at(101) })).toBe(0);
        const write = prisma.order.updateMany.mock.calls.find((c: any) => c[0].data.status !== undefined);
        expect(write[0].where.eventPos).toEqual({ lt: eventPosOf(at(101)) });
        expect(eventPos()).toBe(eventPosOf(at(103)));
        expect(notifications.writeOrderStatus).not.toHaveBeenCalled();
        expect(notifications.emitOrderStatus).not.toHaveBeenCalled();
        expect(notifications.writeDisputeDecided).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['refund then verdict', true],
      ['verdict then refund', false],
    ])('a refund and its pre-settlement verdict from one operation: the verdict write settles the row in either order, %s (B1)', async (_l, refundFirst) => {
      const { svc, prisma, eventPos } = make('DISPUTED', { stellarOverrides: { getTradeStatusStrict: jest.fn().mockResolvedValue(null) } });
      const refund = () => svc.applyEvent({ topic: [TOPIC_REFUNDED, tradeIdTopic(TRADE_ID_A)], value: VALUE_EMPTY, contractId: 'CXXX', ...at(600, 2, 0) });
      const verdict = () =>
        svc.applyEvent({
          topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
          value: nativeToScVal({ released: false, post_settle: false }),
          contractId: 'CXXX',
          ...at(600, 2, 1),
        });
      if (refundFirst) {
        await refund();
        await verdict();
      } else {
        await verdict();
        expect(await refund()).toBe(0);
      }
      expect(prisma.order.updateMany.mock.calls.some((c: any) => c[0].data.resolution === 'refunded')).toBe(true);
      expect(prisma.order.updateMany.mock.calls.some((c: any) => c[0].data.status === 'REFUNDED')).toBe(true);
      expect(eventPos()).toBe(eventPosOf(at(600, 2, 1)));
    });

    it.each([
      ['refund', TOPIC_REFUNDED],
      ['release', TOPIC_RELEASED],
    ])('a %s and a raise from one operation through a wrapper contract: the raise applies, then a replay of both changes nothing (H1)', async (_l, settleTopic) => {
      const { svc, prisma, notifications, eventPos } = make('FIAT_PAID', { stellarOverrides: { getTradeStatusStrict: jest.fn().mockResolvedValue(null) } });
      const settleEv = () => ({ topic: [settleTopic, tradeIdTopic(TRADE_ID_A)], value: VALUE_EMPTY, contractId: 'CXXX', ...at(800, 4, 0) });
      const raiseEv = () => raised(at(800, 4, 1), { ledgerClosedAt: '2026-03-04T05:06:09.000Z' });
      expect(await svc.applyEvent(settleEv())).toBe(1);
      expect(await svc.applyEvent(raiseEv())).toBe(1);
      expect(eventPos()).toBe(eventPosOf(at(800, 4, 1)));
      expect(notifications.writeOrderStatus).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'DISPUTED', { disputedAt: new Date('2026-03-04T05:06:09.000Z') });
      expect(notifications.emitOrderStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'ord-1' }), 'DISPUTED');
      const writes = prisma.order.updateMany.mock.calls.length;
      expect(await svc.applyEvent(settleEv())).toBe(0);
      expect(await svc.applyEvent(raiseEv())).toBe(0);
      expect(eventPos()).toBe(eventPosOf(at(800, 4, 1)));
      expect(prisma.order.updateMany.mock.calls.slice(writes).every((c: any) => c[0].where.eventPos?.lt !== undefined)).toBe(true);
    });

    it.each([['null chain read', null], ['chain read with settledAt 0', { status: 'RELEASED', settledAt: 0 }]])(
      'a settlement whose %s is dated by its ledger close time, never by the server clock (L1)',
      async (_l, chain) => {
        const { svc, prisma } = make('FIAT_PAID', { stellarOverrides: { getTradeStatusStrict: jest.fn().mockResolvedValue(chain) } });
        expect(await svc.applyEvent({ topic: [TOPIC_RELEASED, tradeIdTopic(TRADE_ID_A)], value: VALUE_EMPTY, contractId: 'CXXX', ...at(800, 4, 0), ledgerClosedAt: '2026-03-04T05:06:07.000Z' })).toBe(1);
        const write = prisma.order.updateMany.mock.calls.find((c: any) => c[0].data.status === 'RELEASED');
        expect(write[0].data.settledAt).toEqual(new Date('2026-03-04T05:06:07.000Z'));
      },
    );

    it('a settlement event with no ledger close time is refused rather than dated by the clock (L1)', async () => {
      const { svc, prisma } = make('FIAT_PAID', { stellarOverrides: { getTradeStatusStrict: jest.fn().mockResolvedValue(null) } });
      await expect(svc.applyEvent({ topic: [TOPIC_RELEASED, tradeIdTopic(TRADE_ID_A)], value: VALUE_EMPTY, contractId: 'CXXX', ...at(800, 4, 0), ledgerClosedAt: undefined })).rejects.toThrow(/close time/);
      expect(prisma.order.updateMany).not.toHaveBeenCalled();
    });

    it('a raise with exactly the settlement time still sends the notice (F2)', async () => {
      const { svc, notifications } = make('RELEASED', { orderOverrides: { settledAt: new Date('2026-03-04T05:06:08.000Z') } });
      expect(await svc.applyEvent(raised(at(900), { ledgerClosedAt: '2026-03-04T05:06:08.000Z' }))).toBe(1);
      expect(notifications.writeOrderStatus).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'DISPUTED', { disputedAt: new Date('2026-03-04T05:06:08.000Z') });
      expect(notifications.emitOrderStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'ord-1' }), 'DISPUTED');
    });

    it('a settlement whose stale chain answer carries settledAt 0 is dated by its ledger close time, in the past (F1)', async () => {
      const { svc, prisma } = make('FIAT_PAID', { stellarOverrides: { getTradeStatusStrict: jest.fn().mockResolvedValue({ status: 'FIAT_PAID', settledAt: 0 }) } });
      await svc.applyEvent({ topic: [TOPIC_RELEASED, tradeIdTopic(TRADE_ID_A)], value: VALUE_EMPTY, contractId: 'CXXX', ...at(810, 0, 0), ledgerClosedAt: '2020-01-02T03:04:05.000Z' });
      const write = prisma.order.updateMany.mock.calls.find((c: any) => c[0].data.status === 'RELEASED');
      expect(write[0].data.settledAt).toEqual(new Date('2020-01-02T03:04:05.000Z'));
    });

    it.each([['null chain read', null], ['stale chain answer with settledAt 0', { status: 'DISPUTED', settledAt: 0 }]])(
      'a pre-settlement verdict with a %s is dated by its ledger close time, in the past, and notifies (F1)',
      async (_l, chain) => {
        const { svc, prisma, notifications } = make('DISPUTED', { stellarOverrides: { getTradeStatusStrict: jest.fn().mockResolvedValue(chain) } });
        await svc.applyEvent({
          topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
          value: nativeToScVal({ released: true, post_settle: false }),
          contractId: 'CXXX',
          ...at(830, 0, 0),
          ledgerClosedAt: '2020-01-02T03:04:05.000Z',
        });
        const write = prisma.order.updateMany.mock.calls.find((c: any) => c[0].data.resolution === 'released');
        expect(write[0].data.settledAt).toEqual(new Date('2020-01-02T03:04:05.000Z'));
        expect(notifications.writeDisputeDecided).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), expect.objectContaining({ arm: 'pre', released: true }));
        expect(notifications.emitOrderStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'ord-1' }), 'RELEASED');
      },
    );

    describe('the deadline a settlement stores is read strictly, past the four-second page cache (row 813)', () => {
      const DEADLINE = 1_800_086_400n;
      const realReader = (afterSettlement: any) => {
        const real = new StellarReadService({} as any);
        const decode = jest
          .spyOn(real as any, 'decodeTradeStatus')
          .mockResolvedValueOnce({ status: 'FIAT_PAID', settledAt: 0 })
          .mockResolvedValue(afterSettlement);
        return { real, decode, overrides: { getTradeStatus: real.getTradeStatus.bind(real), getTradeStatusStrict: real.getTradeStatusStrict.bind(real) } };
      };

      it.each([
        ['released', 'FIAT_PAID', TOPIC_RELEASED, VALUE_EMPTY, 'RELEASED'],
        ['resolved with post_settle false', 'DISPUTED', TOPIC_RESOLVED, nativeToScVal({ released: true, post_settle: false }), 'resolution'],
      ])('a page read caches deadline 0, then %s arrives: the chain deadline is stored', async (_l, status, topic, value, marker) => {
        const { real, overrides } = realReader({ status: 'RELEASED', settledAt: 1_800_000_000, postSettleDeadline: DEADLINE });
        const { svc, prisma } = make(status, { stellarOverrides: overrides });
        await real.getTradeStatus('CXXX', TRADE_ID_A);
        await svc.applyEvent({ topic: [topic, tradeIdTopic(TRADE_ID_A)], value, contractId: 'CXXX', ...at(840, 0, 0) });
        const write = prisma.order.updateMany.mock.calls.find((c: any) => (marker === 'RELEASED' ? c[0].data.status === 'RELEASED' : c[0].data.resolution === 'released'));
        expect(write[0].data.postSettleDeadline).toBe(DEADLINE);
      });

      it.each([
        ['released', 'FIAT_PAID', TOPIC_RELEASED, VALUE_EMPTY, 'RELEASED'],
        ['resolved with post_settle false', 'DISPUTED', TOPIC_RESOLVED, nativeToScVal({ released: true, post_settle: false }), 'resolution'],
      ])('the chain cannot be read while %s settles: the order still settles, with no deadline', async (_l, status, topic, value, marker) => {
        const { svc, prisma } = make(status, { stellarOverrides: { getTradeStatusStrict: jest.fn().mockRejectedValue(new Error('rpc down')) } });
        expect(await svc.applyEvent({ topic: [topic, tradeIdTopic(TRADE_ID_A)], value, contractId: 'CXXX', ...at(850, 0, 0) })).toBe(1);
        const write = prisma.order.updateMany.mock.calls.find((c: any) => (marker === 'RELEASED' ? c[0].data.status === 'RELEASED' : c[0].data.resolution === 'released'));
        expect(write[0].data.postSettleDeadline).toBeUndefined();
      });
    });

    it('a fiat_paid event for an order a raise already moved to DISPUTED writes nothing (H1)', async () => {
      const { svc, prisma } = make('DISPUTED');
      expect(await svc.applyEvent({ topic: [TOPIC_FIAT_PAID, TOPIC_TRADE_ID], value: VALUE_EMPTY, contractId: 'CXXX', ...at(820, 0, 0) })).toBe(0);
      expect(prisma.order.updateMany.mock.calls.filter((c: any) => c[0].data.status === 'FIAT_PAID')).toHaveLength(0);
    });

    it('a raise whose event time is before the order settled flips the row but sends no DISPUTED notice (S1)', async () => {
      const { svc, notifications } = make('RELEASED', { orderOverrides: { settledAt: new Date('2026-03-04T05:06:08.000Z') } });
      expect(await svc.applyEvent(raised(at(900), { ledgerClosedAt: '2026-03-04T05:06:07.000Z' }))).toBe(1);
      expect(notifications.writeOrderStatus).not.toHaveBeenCalled();
      expect(notifications.emitOrderStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'ord-1' }), 'DISPUTED');
      expect(notifications.writeDisputeDecided).not.toHaveBeenCalled();
    });

    it('a raise after the settlement time still sends the notice (S1)', async () => {
      const { svc, notifications } = make('RELEASED', { orderOverrides: { settledAt: new Date('2026-03-04T05:06:08.000Z') } });
      expect(await svc.applyEvent(raised(at(900), { ledgerClosedAt: '2026-03-04T05:06:09.000Z' }))).toBe(1);
      expect(notifications.writeOrderStatus).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'DISPUTED', { disputedAt: new Date('2026-03-04T05:06:09.000Z') });
      expect(notifications.emitOrderStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'ord-1' }), 'DISPUTED');
    });

    it('a raise and its pre-settlement verdict in one ledger both apply', async () => {
      const { svc, prisma, eventPos } = make('FIAT_PAID', { stellarOverrides: { getTradeStatusStrict: jest.fn().mockResolvedValue(null) } });
      expect(await svc.applyEvent(raised(at(700, 1, 0)))).toBe(1);
      await svc.applyEvent({
        topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
        value: nativeToScVal({ released: true, post_settle: false }),
        contractId: 'CXXX',
        ...at(700, 2, 0),
      });
      expect(prisma.order.updateMany.mock.calls.filter((c: any) => c[0].data.resolution === 'released')).toHaveLength(1);
      expect(eventPos()).toBe(eventPosOf(at(700, 2, 0)));
    });

    it('a genuine raise after a refused replay still applies, and the signer reaches the metadata write (RED 13 second half, RED 9 signer)', async () => {
      const { svc, prisma, eventPos } = make('RELEASED', {
        orderOverrides: { eventPos: eventPosOf(at(1000)) },
        stellarOverrides: neverRead(),
      });
      expect(await svc.applyEvent(raised(at(900)))).toBe(0);
      expect(
        await svc.applyEvent(raised(at(1100), { value: nativeToScVal({ by: 'GUSER' }), ledgerClosedAt: '2026-03-04T05:06:07.000Z' })),
      ).toBe(1);
      expect(eventPos()).toBe(eventPosOf(at(1100)));
      const signerWrite = prisma.order.updateMany.mock.calls.find((c: any) => c[0].data.onChainDisputedBy !== undefined);
      expect(signerWrite[0].data.onChainDisputedBy).toBe('GUSER');
    });

    it('refuses a raise with no usable position instead of applying it unordered', async () => {
      const { svc, prisma } = make('FIAT_PAID');
      await expect(svc.applyEvent(raised({ ...eventAt(5, 0, 0), id: undefined }))).rejects.toThrow(/position/);
      expect(prisma.order.updateMany).not.toHaveBeenCalled();
    });
  });
});

describe('IndexerService.contractIdsToWatch (Phase 5A multi-contract)', () => {
  it('watches only the current contract when no extras are configured', () => {
    const svc = new IndexerService(
      {} as any,
      { escrowContractId: 'C1', escrowContractIdsExtra: [] } as any,
      {} as any,
      {} as any,
      {} as any,
    ) as any;
    expect(svc.contractIdsToWatch()).toEqual(['C1']);
  });

  it('watches the current contract plus retired ones, deduped', () => {
    const svc = new IndexerService(
      {} as any,
      { escrowContractId: 'C1', escrowContractIdsExtra: ['C2', 'C1'] } as any,
      {} as any,
      {} as any,
      {} as any,
    ) as any;
    expect(svc.contractIdsToWatch()).toEqual(['C1', 'C2']);
  });
});

describe('IndexerService.applyEvent — resolved (post-settlement, Phase 5A)', () => {
  function make(orderStatus: string, opts: Parameters<typeof makeBase>[1] = {}) {
    return makeBase(orderStatus, opts);
  }

  it('will not let a squatted trade drag a cancelled order back onto the books', async () => {
    const { svc, prisma } = make('CANCELLED', {
      stellarOverrides: {
        getTradeStatusStrict: jest.fn().mockResolvedValue({
          status: 'FUNDED',
          settledAt: 0,
          usdcAmount: 1n,
          fiatAmount: 1n,
          fiatCurrency: 'IDR',
          flow: 0,
          usdcProvider: 'GATTACKER',
          usdcRecipient: 'GATTACKER',
          confirmer: 'GATTACKER',
          platformWallet: 'GPLATFORM',
          lpWallet: 'GATTACKER',
          platformFeeBps: 30,
          lpFeeBps: 120,
          payDeadline: 1n,
          confirmDeadline: 2n,
          disputeDeadline: 3n,
        }),
      },
    });
    const value = nativeToScVal({ released: true, post_settle: false });
    const advanced = await svc.applyEvent({
      id: eventAt(100, 0, 549).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CXXX',
    });

    expect(advanced).toBe(0);
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
  });

  it('carries the resolve transaction hash onto a resolver-released order, which never sees a released event', async () => {
    const { svc, prisma } = make('DISPUTED');
    const advanced = await svc.applyEvent({
      id: eventAt(100, 0, 561).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value: nativeToScVal({ released: true, post_settle: false }),
      contractId: 'CXXX',
      txHash: 'b2c3d4e5f60718293a4b5c6d7e8f901a2b3c4d5e6f708192a3b4c5d6e7f801a1',
    });
    expect(advanced).toBe(1);
    const { data } = prisma.order.updateMany.mock.calls[0][0];
    expect(data.status).toBe('RELEASED');
    expect(data.settlementTxHash).toBe('b2c3d4e5f60718293a4b5c6d7e8f901a2b3c4d5e6f708192a3b4c5d6e7f801a1');
  });

  it('leaves the original settlement hash alone on a post-settlement verdict, whose transaction is not the settlement', async () => {
    const { svc, prisma } = make('RELEASED', {
      stellarOverrides: {
        getTradeStatusStrict: jest.fn().mockResolvedValue({
          status: 'RELEASED',
          liabilityEstablished: true,
          slashDeadline: 1_800_000_000n,
        }),
      },
    });
    prisma.order.findUnique.mockResolvedValueOnce({
      id: 'ord-1',
      tradeId: TRADE_ID_A,
      status: 'RELEASED',
      settlementTxHash: 'the-settlement',
      userAddress: 'GUSER',
      lpWallet: 'GLP',
      flow: 'TOP_UP',
    });
    const advanced = await svc.applyEvent({
      id: eventAt(100, 0, 592).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value: nativeToScVal({ released: true, post_settle: true }),
      contractId: 'CXXX',
      txHash: 'b2c3d4e5f60718293a4b5c6d7e8f901a2b3c4d5e6f708192a3b4c5d6e7f801a1',
    });
    expect(advanced).toBe(1);
    const statusWrites = prisma.order.updateMany.mock.calls.filter((c: any) => 'status' in c[0].data);
    expect(statusWrites).toHaveLength(1);
    expect(statusWrites[0][0].data).not.toHaveProperty('settlementTxHash');
  });

  it('records the verdict and the hash when a client poll advanced the row before the resolved event landed', async () => {
    const { svc, prisma } = make('RELEASED');
    prisma.order.findUnique.mockResolvedValueOnce({
      id: 'ord-1',
      tradeId: TRADE_ID_A,
      status: 'RELEASED',
      resolution: null,
      settlementTxHash: null,
      userAddress: 'GUSER',
      lpWallet: 'GLP',
      flow: 'TOP_UP',
    });
    const advanced = await svc.applyEvent({
      id: eventAt(100, 0, 616).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value: nativeToScVal({ released: true, post_settle: false }),
      contractId: 'CXXX',
      txHash: 'B2C3D4E5F60718293A4B5C6D7E8F901A2B3C4D5E6F708192A3B4C5D6E7F801A1',
    });
    expect(advanced).toBe(1);
    const { where, data } = prisma.order.updateMany.mock.calls[0][0];
    expect(where.OR).toEqual(expect.arrayContaining([{ status: 'RELEASED', resolution: null }]));
    expect(data.resolution).toBe('released');
    expect(data.settlementTxHash).toBe('b2c3d4e5f60718293a4b5c6d7e8f901a2b3c4d5e6f708192a3b4c5d6e7f801a1');
  });

  it('records the verdict on a resolver refund, whose Refunded event has already advanced the row', async () => {
    const { svc, prisma } = make('REFUNDED');
    prisma.order.findUnique.mockResolvedValueOnce({
      id: 'ord-1',
      tradeId: TRADE_ID_A,
      status: 'REFUNDED',
      resolution: null,
      settlementTxHash: 'e5f60718293a4b5c6d7e8f901a2b3c4d5e6f708192a3b4c5d6e7f801a1b2c3d4',
      userAddress: 'GUSER',
      lpWallet: 'GLP',
      flow: 'TOP_UP',
    });
    const advanced = await svc.applyEvent({
      id: eventAt(100, 0, 641).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value: nativeToScVal({ released: false, post_settle: false }),
      contractId: 'CXXX',
      txHash: 'e5f60718293a4b5c6d7e8f901a2b3c4d5e6f708192a3b4c5d6e7f801a1b2c3d4',
    });
    expect(advanced).toBe(1);
    const { where, data } = prisma.order.updateMany.mock.calls[0][0];
    expect(where.OR).toEqual(expect.arrayContaining([{ status: 'REFUNDED', resolution: null }]));
    expect(data.resolution).toBe('refunded');
  });

  it('records what the resolver ruled, not how the trade had already settled', async () => {
    const { svc, prisma } = make('DISPUTED', {
      flow: 'TOP_UP',
      stellarOverrides: {
        getTradeStatusStrict: jest.fn().mockResolvedValue({
          status: 'RELEASED',
          liabilityEstablished: true,
          slashDeadline: 1_800_000_000n,
        }),
      },
    });
    const value = nativeToScVal({ released: false, post_settle: true });
    await svc.applyEvent({
      id: eventAt(100, 0, 665).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CXXX',
    });

    const data = (prisma.order.updateMany as jest.Mock).mock.calls[0][0].data;
    expect(data.status).toBe('RELEASED');
    expect(data.resolution).toBe('refunded');
  });

  it('lands a verdict on a row the outage left far behind the chain', async () => {
    const { svc, prisma } = make('FIAT_PAID', {
      stellarOverrides: {
        getTradeStatusStrict: jest.fn().mockResolvedValue({
          status: 'RELEASED',
          liabilityEstablished: true,
          slashDeadline: 1_800_000_000n,
        }),
      },
    });
    const value = nativeToScVal({ released: false, post_settle: true });
    await svc.applyEvent({
      id: eventAt(100, 0, 687).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CXXX',
    });

    const call = (prisma.order.updateMany as jest.Mock).mock.calls[0][0];
    expect(call.where).toEqual({ id: 'ord-1' });
    expect(prisma.indexedEvent.createMany).toHaveBeenCalledWith({ data: [{ id: eventAt(100, 0, 687).id }], skipDuplicates: true });
  });

  it('records a post-settlement verdict even when the dispute before it was never indexed', async () => {
    const { svc, prisma } = make('RELEASED', {
      stellarOverrides: {
        getTradeStatusStrict: jest.fn().mockResolvedValue({
          status: 'RELEASED',
          liabilityEstablished: true,
          slashDeadline: 1_800_000_000n,
        }),
      },
    });
    const value = nativeToScVal({ released: false, post_settle: true });
    await svc.applyEvent({
      id: eventAt(100, 0, 708).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CXXX',
    });

    const call = (prisma.order.updateMany as jest.Mock).mock.calls[0][0];
    expect(call.data).toEqual(
      expect.objectContaining({ liabilityEstablished: true, slashDeadline: 1_800_000_000n }),
    );
  });

  it('will still heal an order that was cancelled after its trade had reached the chain', async () => {
    const { svc, prisma } = make('CANCELLED');
    const value = nativeToScVal({ released: false, post_settle: false });
    await svc.applyEvent({
      id: eventAt(100, 0, 723).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CXXX',
    });
    const where = (prisma.order.updateMany as jest.Mock).mock.calls[0][0].where;
    expect(where.OR[0].status.in).toContain('CANCELLED');
  });

  it('post_settle=false (normal dispute resolve): advances DISPUTED → RELEASED via the ordinary monotonic path', async () => {
    const { svc, prisma, notifications, stellar } = make('DISPUTED');
    const value = nativeToScVal({ released: true, post_settle: false });
    const advanced = await svc.applyEvent({
      id: eventAt(100, 0, 735).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CXXX',
    });
    expect(advanced).toBe(1);
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'ord-1', OR: expect.arrayContaining([{ status: { in: ['CREATED', 'MATCHED', 'AWAITING_ONCHAIN', 'FUNDED', 'FIAT_PAID', 'DISPUTED', 'EXPIRED', 'CANCELLED'] }, resolution: null }]) },
      data: { status: 'RELEASED', settledStatus: 'RELEASED', settledAt: expect.any(Date), resolution: 'released' },
    });
    expect(prisma.order.update).not.toHaveBeenCalled();

    expect(stellar.getTradeStatusStrict).toHaveBeenCalledWith('CXXX', TRADE_ID_A);
    expect(notifications.writeDisputeDecided).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), expect.objectContaining({ arm: 'pre', released: true }));
    expect(notifications.emitOrderStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'ord-1' }), 'RELEASED');
  });

  it('OLD-contract event with NO post_settle key at all: treated as post_settle=false (graceful default)', async () => {
    const { svc, prisma, stellar } = make('DISPUTED');
    const value = nativeToScVal({ released: false });
    const advanced = await svc.applyEvent({
      id: eventAt(100, 0, 754).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CXXX',
    });
    expect(advanced).toBe(1);
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'ord-1', OR: expect.arrayContaining([{ status: { in: ['CREATED', 'MATCHED', 'AWAITING_ONCHAIN', 'FUNDED', 'FIAT_PAID', 'DISPUTED', 'EXPIRED', 'CANCELLED'] }, resolution: null }]) },
      data: { status: 'REFUNDED', settledStatus: 'REFUNDED', settledAt: expect.any(Date), resolution: 'refunded' },
    });
    expect(stellar.getTradeStatusStrict).toHaveBeenCalledWith('CXXX', TRADE_ID_A);
  });

  it('replayed resolved event on an already-terminal (RELEASED) order: guarded updateMany no-ops, no duplicate notify', async () => {
    const { svc, prisma, notifications, stellar } = make('RELEASED', { updateManyCount: 0 });
    const value = nativeToScVal({ released: true, post_settle: false });
    const advanced = await svc.applyEvent({
      id: eventAt(100, 0, 770).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CXXX',
    });
    expect(advanced).toBe(0);
    expect(notifications.writeOrderStatus).not.toHaveBeenCalled();
    expect(notifications.emitOrderStatus).not.toHaveBeenCalled();
    expect(notifications.writeDisputeDecided).not.toHaveBeenCalled();

    expect(stellar.getTradeStatusStrict).toHaveBeenCalledWith('CXXX', TRADE_ID_A);
  });

  it('post_settle=true: reads on-chain status via the EVENT\'s own contract id (not cfg.escrowContractId) and bypasses the monotonic guard DISPUTED→RELEASED', async () => {
    const { svc, prisma, notifications, stellar } = make('DISPUTED', {
      cfgOverrides: { escrowContractId: 'CCFGDEFAULT' },
      stellarOverrides: { getTradeStatusStrict: jest.fn().mockResolvedValue({ status: 'RELEASED' }) },
      orderContractId: 'CEVENTCONTRACT',
    });

    const value = nativeToScVal({ released: false, post_settle: true });
    const advanced = await svc.applyEvent({
      id: eventAt(100, 0, 789).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CEVENTCONTRACT',
    });
    expect(advanced).toBe(1);
    expect(stellar.getTradeStatusStrict).toHaveBeenCalledWith('CEVENTCONTRACT', TRADE_ID_A);

    expect(stellar.getTradeStatusStrict).toHaveBeenCalledTimes(1);

    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'ord-1' },
      data: { status: 'RELEASED', settledStatus: 'RELEASED', settledAt: expect.any(Date), resolution: 'refunded' },
    });
    expect(prisma.indexedEvent.createMany).toHaveBeenCalledWith({ data: [{ id: eventAt(100, 0, 789).id }], skipDuplicates: true });
    expect(prisma.order.update).not.toHaveBeenCalled();
    expect(notifications.writeDisputeDecided).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), expect.objectContaining({ arm: 'post', released: false, settledStatus: 'RELEASED' }));
    expect(notifications.emitOrderStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'ord-1' }), 'RELEASED');
  });

  it('post_settle=true, order already NOT DISPUTED (re-seen event / already reconciled): updateMany no-ops, no notify', async () => {
    const { svc, prisma, notifications, stellar } = make('DISPUTED', {
      updateManyCount: 0,
      stellarOverrides: { getTradeStatusStrict: jest.fn().mockResolvedValue({ status: 'REFUNDED' }) },
      orderContractId: 'CEVENTCONTRACT',
    });
    const value = nativeToScVal({ released: false, post_settle: true });
    const advanced = await svc.applyEvent({
      id: eventAt(100, 0, 814).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CEVENTCONTRACT',
    });
    expect(advanced).toBe(0);
    expect(notifications.writeOrderStatus).not.toHaveBeenCalled();
    expect(notifications.emitOrderStatus).not.toHaveBeenCalled();
    expect(notifications.writeDisputeDecided).not.toHaveBeenCalled();
  });

  it('post_settle=true, on-chain read fails: throws so the batch replays instead of losing the event', async () => {
    const { svc, prisma, notifications } = make('DISPUTED', {
      stellarOverrides: { getTradeStatusStrict: jest.fn().mockRejectedValue(new Error('rpc down')) },
      orderContractId: 'CEVENTCONTRACT',
    });
    const value = nativeToScVal({ released: true, post_settle: true });
    await expect(
      svc.applyEvent({
        id: eventAt(100, 0, 830).id,
        topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
        value,
        contractId: 'CEVENTCONTRACT',
      }),
    ).rejects.toThrow('rpc down');
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
    expect(notifications.writeOrderStatus).not.toHaveBeenCalled();
    expect(notifications.emitOrderStatus).not.toHaveBeenCalled();
    expect(notifications.writeDisputeDecided).not.toHaveBeenCalled();
  });

  it.each(['FUNDED', 'FIAT_PAID'])(
    'post_settle=true, on-chain status is not a terminal status (%s): hard no-op',
    async (onChainStatus) => {
      const { svc, prisma, notifications, stellar } = make('DISPUTED', {
        stellarOverrides: { getTradeStatusStrict: jest.fn().mockResolvedValue({ status: onChainStatus }) },
        orderContractId: 'CEVENTCONTRACT',
      });
      const value = nativeToScVal({ released: true, post_settle: true });
      const advanced = await svc.applyEvent({
        id: eventAt(100, 0, 848).id,
        topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
        value,
        contractId: 'CEVENTCONTRACT',
      });
      expect(advanced).toBe(0);
      expect(prisma.order.updateMany).not.toHaveBeenCalled();
      expect(notifications.writeOrderStatus).not.toHaveBeenCalled();
      expect(notifications.emitOrderStatus).not.toHaveBeenCalled();
      expect(notifications.writeDisputeDecided).not.toHaveBeenCalled();
    },
  );
});

it('post_settle=true while the chain shows a newer round open: the verdict is recorded and both parties are told, once', async () => {
  const { svc, prisma, notifications } = makeBase('DISPUTED', {
    stellarOverrides: { getTradeStatusStrict: jest.fn().mockResolvedValue({ status: 'DISPUTED' }) },
    orderContractId: 'CEVENTCONTRACT',
  });
  const event = {
    id: eventAt(100, 0, 849).id,
    topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
    value: nativeToScVal({ released: true, post_settle: true }),
    contractId: 'CEVENTCONTRACT',
  };
  expect(await svc.applyEvent(event)).toBe(1);
  expect(prisma.order.updateMany).toHaveBeenCalledWith({ where: { id: 'ord-1' }, data: { resolution: 'released' } });
  expect(notifications.writeDisputeDecided).toHaveBeenCalledTimes(1);
  expect(notifications.writeDisputeDecided).toHaveBeenCalledWith(
    expect.anything(),
    expect.anything(),
    expect.anything(),
    expect.objectContaining({ arm: 'post', released: true }),
  );
  expect(notifications.writeOrderStatus).not.toHaveBeenCalled();
  expect(notifications.emitOrderStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'ord-1' }), 'DISPUTED');
  expect(await svc.applyEvent(event)).toBe(0);
  expect(notifications.writeDisputeDecided).toHaveBeenCalledTimes(1);
});

describe('IndexerService.applyEvent — settledAt uses on-chain settled_at (Analytics-accuracy fix)', () => {
  const ON_CHAIN_SECS = 1_700_000_000;

  it('direct released event: settledAt comes from the on-chain trade.settledAt (converted from unix-seconds)', async () => {
    const { svc, prisma, stellar } = makeBase('FIAT_PAID', {
      stellarOverrides: {
        getTradeStatusStrict: jest.fn().mockResolvedValue({ status: 'RELEASED', settledAt: ON_CHAIN_SECS }),
      },
    });
    const advanced = await svc.applyEvent({
      topic: [TOPIC_RELEASED, tradeIdTopic(TRADE_ID_A)],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
    });
    expect(advanced).toBe(1);
    expect(stellar.getTradeStatusStrict).toHaveBeenCalledWith('CXXX', TRADE_ID_A);
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'ord-1', status: { in: expect.arrayContaining(['FIAT_PAID']) }, eventPos: { lt: expect.any(BigInt) } },
      data: { status: 'RELEASED', settledStatus: 'RELEASED', settledAt: new Date(ON_CHAIN_SECS * 1000) },
    });
  });

  it('direct refunded event: settledAt comes from the on-chain trade.settledAt', async () => {
    const { svc, prisma } = makeBase('FUNDED', {
      stellarOverrides: {
        getTradeStatusStrict: jest.fn().mockResolvedValue({ status: 'REFUNDED', settledAt: ON_CHAIN_SECS }),
      },
    });
    const advanced = await svc.applyEvent({
      topic: [TOPIC_REFUNDED, tradeIdTopic(TRADE_ID_A)],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
    });
    expect(advanced).toBe(1);
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'ord-1', status: { in: expect.arrayContaining(['FUNDED']) }, eventPos: { lt: expect.any(BigInt) } },
      data: { status: 'REFUNDED', settledStatus: 'REFUNDED', settledAt: new Date(ON_CHAIN_SECS * 1000) },
    });
  });

  it('direct released event: on-chain read THROWS — falls back to new Date(), RELEASED transition still happens (never blocked)', async () => {
    const { svc, prisma, notifications } = makeBase('FIAT_PAID', {
      stellarOverrides: { getTradeStatusStrict: jest.fn().mockRejectedValue(new Error('rpc down')) },
    });
    const advanced = await svc.applyEvent({
      topic: [TOPIC_RELEASED, tradeIdTopic(TRADE_ID_A)],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
    });
    expect(advanced).toBe(1);
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'ord-1', status: { in: expect.arrayContaining(['FIAT_PAID']) }, eventPos: { lt: expect.any(BigInt) } },
      data: { status: 'RELEASED', settledStatus: 'RELEASED', settledAt: expect.any(Date) },
    });
    expect(notifications.writeOrderStatus).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'RELEASED');
    expect(notifications.emitOrderStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'ord-1' }), 'RELEASED');
  });

  it('direct released event: on-chain read returns null (not found) — falls back to new Date()', async () => {
    const { svc, prisma } = makeBase('FIAT_PAID', {
      stellarOverrides: { getTradeStatusStrict: jest.fn().mockResolvedValue(null) },
    });
    const advanced = await svc.applyEvent({
      topic: [TOPIC_RELEASED, tradeIdTopic(TRADE_ID_A)],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
    });
    expect(advanced).toBe(1);
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'ord-1', status: { in: expect.arrayContaining(['FIAT_PAID']) }, eventPos: { lt: expect.any(BigInt) } },
      data: { status: 'RELEASED', settledStatus: 'RELEASED', settledAt: expect.any(Date) },
    });
  });

  it('direct released event: on-chain settledAt is 0 (trade struct default, not yet snapshotted) — falls back to new Date()', async () => {
    const { svc, prisma } = makeBase('FIAT_PAID', {
      stellarOverrides: {
        getTradeStatusStrict: jest.fn().mockResolvedValue({ status: 'RELEASED', settledAt: 0 }),
      },
    });
    const advanced = await svc.applyEvent({
      topic: [TOPIC_RELEASED, tradeIdTopic(TRADE_ID_A)],
      value: VALUE_EMPTY,
      contractId: 'CXXX',
    });
    expect(advanced).toBe(1);
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'ord-1', status: { in: expect.arrayContaining(['FIAT_PAID']) }, eventPos: { lt: expect.any(BigInt) } },
      data: { status: 'RELEASED', settledStatus: 'RELEASED', settledAt: expect.any(Date) },
    });
  });

  it('resolved event (post_settle=false, first-time dispute settlement): settledAt comes from the already-read on-chain trade', async () => {
    const { svc, prisma, stellar } = makeBase('DISPUTED', {
      stellarOverrides: {
        getTradeStatusStrict: jest.fn().mockResolvedValue({ status: 'RELEASED', settledAt: ON_CHAIN_SECS }),
      },
    });
    const value = nativeToScVal({ released: true, post_settle: false });
    const advanced = await svc.applyEvent({
      id: eventAt(100, 0, 958).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CXXX',
    });
    expect(advanced).toBe(1);

    expect(stellar.getTradeStatusStrict).toHaveBeenCalledTimes(1);
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'ord-1', OR: expect.arrayContaining([{ status: { in: ['CREATED', 'MATCHED', 'AWAITING_ONCHAIN', 'FUNDED', 'FIAT_PAID', 'DISPUTED', 'EXPIRED', 'CANCELLED'] }, resolution: null }]) },
      data: { status: 'RELEASED', settledStatus: 'RELEASED', settledAt: new Date(ON_CHAIN_SECS * 1000), resolution: 'released' },
    });
  });

  it('resolved event (post_settle=false): on-chain read fails — falls back to new Date(), RELEASED transition still happens', async () => {
    const { svc, prisma, notifications } = makeBase('DISPUTED', {
      stellarOverrides: { getTradeStatusStrict: jest.fn().mockRejectedValue(new Error('rpc down')) },
    });
    const value = nativeToScVal({ released: true, post_settle: false });
    const advanced = await svc.applyEvent({
      id: eventAt(100, 0, 977).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CXXX',
    });
    expect(advanced).toBe(1);
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'ord-1', OR: expect.arrayContaining([{ status: { in: ['CREATED', 'MATCHED', 'AWAITING_ONCHAIN', 'FUNDED', 'FIAT_PAID', 'DISPUTED', 'EXPIRED', 'CANCELLED'] }, resolution: null }]) },
      data: { status: 'RELEASED', settledStatus: 'RELEASED', settledAt: expect.any(Date), resolution: 'released' },
    });
    expect(notifications.writeDisputeDecided).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), expect.objectContaining({ arm: 'pre', released: true }));
    expect(notifications.emitOrderStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'ord-1' }), 'RELEASED');
  });
});

describe('IndexerService.applyEvent — resolved dispute-loss accrual (Phase 6 §10 Task 2, Decision #3)', () => {
  function make(orderStatus: string, opts: Parameters<typeof makeBase>[1] = {}) {
    return makeBase(orderStatus, opts);
  }

  it('TOP_UP resolved refunded → user lost the dispute: recordDisputeLost(userAddress) called once', async () => {
    const { svc, notifications, userReputation } = make('DISPUTED', { flow: 'TOP_UP' });
    const value = nativeToScVal({ released: false, post_settle: false });
    const advanced = await svc.applyEvent({
      id: eventAt(100, 0, 999).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CXXX',
    });
    expect(advanced).toBe(1);
    expect(userReputation.recordDisputeLost).toHaveBeenCalledTimes(1);
    expect(userReputation.recordDisputeLost).toHaveBeenCalledWith('GUSER', 'ord-1');
    expect(notifications.writeDisputeDecided).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), expect.objectContaining({ arm: 'pre', released: false }));
    expect(notifications.emitOrderStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'ord-1' }), 'REFUNDED');
  });

  it('WITHDRAW resolved released → user lost the dispute: recordDisputeLost(userAddress) called once', async () => {
    const { svc, userReputation } = make('DISPUTED', { flow: 'WITHDRAW' });
    const value = nativeToScVal({ released: true, post_settle: false });
    const advanced = await svc.applyEvent({
      id: eventAt(100, 0, 1013).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CXXX',
    });
    expect(advanced).toBe(1);
    expect(userReputation.recordDisputeLost).toHaveBeenCalledTimes(1);
    expect(userReputation.recordDisputeLost).toHaveBeenCalledWith('GUSER', 'ord-1');
  });

  it('WITHDRAW resolved released → user lost the dispute: recordDisputeLost(userAddress) called once', async () => {
    const { svc, userReputation } = make('DISPUTED', { flow: 'WITHDRAW' });
    const value = nativeToScVal({ released: true, post_settle: false });
    const advanced = await svc.applyEvent({
      id: eventAt(100, 0, 1026).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CXXX',
    });
    expect(advanced).toBe(1);
    expect(userReputation.recordDisputeLost).toHaveBeenCalledTimes(1);
    expect(userReputation.recordDisputeLost).toHaveBeenCalledWith('GUSER', 'ord-1');
  });

  it('TOP_UP resolved released (LP lost, not the user) → recordDisputeLost is NOT called', async () => {
    const { svc, userReputation } = make('DISPUTED', { flow: 'TOP_UP' });
    const value = nativeToScVal({ released: true, post_settle: false });
    const advanced = await svc.applyEvent({
      id: eventAt(100, 0, 1039).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CXXX',
    });
    expect(advanced).toBe(1);
    expect(userReputation.recordDisputeLost).not.toHaveBeenCalled();
  });

  it('WITHDRAW resolved refunded (LP lost, not the user) → recordDisputeLost is NOT called', async () => {
    const { svc, userReputation } = make('DISPUTED', { flow: 'WITHDRAW' });
    const value = nativeToScVal({ released: false, post_settle: false });
    const advanced = await svc.applyEvent({
      id: eventAt(100, 0, 1051).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CXXX',
    });
    expect(advanced).toBe(1);
    expect(userReputation.recordDisputeLost).not.toHaveBeenCalled();
  });

  it('WITHDRAW resolved refunded (LP lost, not the user) → recordDisputeLost is NOT called', async () => {
    const { svc, userReputation } = make('DISPUTED', { flow: 'WITHDRAW' });
    const value = nativeToScVal({ released: false, post_settle: false });
    const advanced = await svc.applyEvent({
      id: eventAt(100, 0, 1063).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CXXX',
    });
    expect(advanced).toBe(1);
    expect(userReputation.recordDisputeLost).not.toHaveBeenCalled();
  });

  it('re-seen resolved event on an already-terminal order (guarded updateMany count 0): recordDisputeLost is NOT called again', async () => {
    const { svc, userReputation } = make('REFUNDED', { flow: 'TOP_UP', updateManyCount: 0 });
    const value = nativeToScVal({ released: false, post_settle: false });
    const advanced = await svc.applyEvent({
      id: eventAt(100, 0, 1075).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CXXX',
    });
    expect(advanced).toBe(0);
    expect(userReputation.recordDisputeLost).not.toHaveBeenCalled();
  });

  it('re-seen post_settle resolved event (already reconciled, guarded updateMany count 0): recordDisputeLost is NOT called again', async () => {
    const { svc, userReputation, stellar } = make('DISPUTED', {
      flow: 'WITHDRAW',
      updateManyCount: 0,
      stellarOverrides: { getTradeStatusStrict: jest.fn().mockResolvedValue({ status: 'RELEASED' }) },
      orderContractId: 'CEVENTCONTRACT',
    });
    const value = nativeToScVal({ released: true, post_settle: true });
    const advanced = await svc.applyEvent({
      id: eventAt(100, 0, 1092).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CEVENTCONTRACT',
    });
    expect(advanced).toBe(0);
    expect(stellar.getTradeStatusStrict).toHaveBeenCalled();
    expect(userReputation.recordDisputeLost).not.toHaveBeenCalled();
  });

  it('post-settle: a verdict that overturns a released WITHDRAW blames the LP, never the user who won', async () => {
    const { svc, userReputation, notifications } = make('DISPUTED', {
      flow: 'WITHDRAW',
      stellarOverrides: { getTradeStatusStrict: jest.fn().mockResolvedValue({ status: 'RELEASED' }) },
      orderContractId: 'CEVENTCONTRACT',
    });
    const value = nativeToScVal({ released: false, post_settle: true });
    const advanced = await svc.applyEvent({
      id: eventAt(100, 0, 1109).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CEVENTCONTRACT',
    });
    expect(advanced).toBe(1);
    expect(userReputation.recordDisputeLost).not.toHaveBeenCalled();
    expect(notifications.writeDisputeDecided).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), expect.objectContaining({ arm: 'post', released: false, settledStatus: 'RELEASED' }));
    expect(notifications.emitOrderStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'ord-1' }), 'RELEASED');
  });

  it('post-settle: a verdict that upholds a released WITHDRAW blames the user who lost it', async () => {
    const { svc, userReputation } = make('DISPUTED', {
      flow: 'WITHDRAW',
      stellarOverrides: { getTradeStatusStrict: jest.fn().mockResolvedValue({ status: 'RELEASED' }) },
      orderContractId: 'CEVENTCONTRACT',
    });
    const value = nativeToScVal({ released: true, post_settle: true });
    await svc.applyEvent({
      id: eventAt(100, 0, 1126).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CEVENTCONTRACT',
    });
    expect(userReputation.recordDisputeLost).toHaveBeenCalledTimes(1);
    expect(userReputation.recordDisputeLost).toHaveBeenCalledWith('GUSER', 'ord-1');
  });

  it('post-settle: a verdict that overturns a refunded TOP_UP blames the LP, never the user who won', async () => {
    const { svc, userReputation } = make('DISPUTED', {
      flow: 'TOP_UP',
      stellarOverrides: { getTradeStatusStrict: jest.fn().mockResolvedValue({ status: 'REFUNDED' }) },
      orderContractId: 'CEVENTCONTRACT',
    });
    const value = nativeToScVal({ released: true, post_settle: true });
    const advanced = await svc.applyEvent({
      id: eventAt(100, 0, 1142).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CEVENTCONTRACT',
    });
    expect(advanced).toBe(1);
    expect(userReputation.recordDisputeLost).not.toHaveBeenCalled();
  });

  it('post-settle: the status keeps the settlement direction, the resolution keeps the ruling, and the blame follows the ruling', async () => {
    const { svc, prisma, userReputation } = make('DISPUTED', {
      flow: 'TOP_UP',
      stellarOverrides: { getTradeStatusStrict: jest.fn().mockResolvedValue({ status: 'REFUNDED' }) },
      orderContractId: 'CEVENTCONTRACT',
    });
    await svc.applyEvent({
      id: eventAt(100, 0, 1157).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value: nativeToScVal({ released: true, post_settle: true }),
      contractId: 'CEVENTCONTRACT',
    });
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'ord-1' },
      data: { status: 'REFUNDED', settledStatus: 'REFUNDED', settledAt: expect.any(Date), resolution: 'released' },
    });
    expect(prisma.indexedEvent.createMany).toHaveBeenCalledWith({ data: [{ id: eventAt(100, 0, 1157).id }], skipDuplicates: true });
    expect(userReputation.recordDisputeLost).not.toHaveBeenCalled();
  });

  it('post-settle branch: TOP_UP + on-chain RELEASED → LP lost, recordDisputeLost NOT called', async () => {
    const { svc, userReputation } = make('DISPUTED', {
      flow: 'TOP_UP',
      stellarOverrides: { getTradeStatusStrict: jest.fn().mockResolvedValue({ status: 'RELEASED' }) },
      orderContractId: 'CEVENTCONTRACT',
    });
    const value = nativeToScVal({ released: true, post_settle: true });
    const advanced = await svc.applyEvent({
      id: eventAt(100, 0, 1176).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CEVENTCONTRACT',
    });
    expect(advanced).toBe(1);
    expect(userReputation.recordDisputeLost).not.toHaveBeenCalled();
  });

  it('recordDisputeLost throwing does not prevent the order transition, notification, or advance count', async () => {
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { svc, prisma, notifications, userReputation } = make('DISPUTED', { flow: 'TOP_UP' });
    userReputation.recordDisputeLost.mockRejectedValue(new Error('db down'));
    const value = nativeToScVal({ released: false, post_settle: false });
    const advanced = await svc.applyEvent({
      id: eventAt(100, 0, 1190).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CXXX',
    });
    expect(advanced).toBe(1);
    expect(nonSeedWrites(prisma)).toHaveLength(1);
    expect(notifications.writeDisputeDecided).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), expect.objectContaining({ arm: 'pre', released: false }));
    expect(notifications.emitOrderStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'ord-1' }), 'REFUNDED');
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('recordDisputeLost failed'));
    warnSpy.mockRestore();
  });
});

describe('IndexerService.applyEvent — disputed metadata reconciliation (INERT-METADATA GRIEFING fix)', () => {
  function makeWithMetadata(orderOverrides: Record<string, any> = {}) {
    const order: Record<string, any> = {
      id: 'ord-1',
      tradeId: TRADE_ID_A,
      contractId: null,
      userAddress: 'GUSER',
      lpWallet: 'GLP',
      flow: 'WITHDRAW',
      status: 'FIAT_PAID',
      disputeAt: null,
      disputeBy: null,
      disputeReason: null,
      disputeNote: null,
      disputeEvidenceUrl: null,
      resolverDisputed: false,
      ...orderOverrides,
    };
    const prisma = {
      indexedEvent: eventLedger(),
      order: {
        findUnique: jest.fn().mockImplementation(() => Promise.resolve({ ...order })),
        update: jest.fn(),
        updateMany: jest.fn().mockImplementation(({ where, data }: any) => {
          if (where.eventPos?.lt !== undefined) {
            if (!(BigInt(order.eventPos ?? 0) < where.eventPos.lt)) return Promise.resolve({ count: 0 });
            Object.assign(order, data);
            return Promise.resolve({ count: 1 });
          }
          if ('status' in where) {
            const matches =
              typeof where.status === 'string' ? order.status === where.status : (where.status?.in ?? []).includes(order.status);
            if (!matches) return Promise.resolve({ count: 0 });
            Object.assign(order, data);
            return Promise.resolve({ count: 1 });
          }
          if ('disputeBy' in where) {
            if (order.disputeBy !== where.disputeBy) return Promise.resolve({ count: 0 });
            Object.assign(order, data);
            return Promise.resolve({ count: 1 });
          }
          if ('resolverDisputed' in where) {
            if (order.resolverDisputed !== where.resolverDisputed) {
              return Promise.resolve({ count: 0 });
            }
            Object.assign(order, data);
            return Promise.resolve({ count: 1 });
          }
          if (Object.keys(where).length === 1 && 'id' in where) {
            Object.assign(order, data);
            return Promise.resolve({ count: 1 });
          }
          return Promise.resolve({ count: 0 });
        }),
      },
    } as any;
    prisma.adminAudit = { create: jest.fn().mockResolvedValue(undefined) };
    prisma.$transaction = jest.fn(async (fn: any) => fn(prisma));
    const cfg = { rpcUrl: 'x', escrowContractId: 'CXXX', escrowContractIdsExtra: [] } as any;
    const notifications = { writeOrderStatus: jest.fn().mockResolvedValue(undefined), writeDisputeDecided: jest.fn().mockResolvedValue(undefined), emitOrderStatus: jest.fn() } as any;
    const stellar = { getTradeStatusStrict: jest.fn() } as any;
    const userReputation = { recordDisputeLost: jest.fn().mockResolvedValue(undefined) } as any;
    return {
      svc: withDefaultPosition(new IndexerService(prisma, cfg, notifications, stellar, userReputation) as any),
      prisma,
      notifications,
      stellar,
      order,
      userReputation,
    };
  }

  it('records who signed on chain and keeps the filing, rather than destroying evidence it cannot replace', async () => {
    const { svc, order } = makeWithMetadata({
      disputeBy: 'user',
      disputeReason: 'PAYMENT_NOT_RECEIVED',
      disputeNote: 'fabricated by A, who never signed',
      disputeEvidenceUrl: 'evidence/ord-1-user.jpg',
    });
    const value = nativeToScVal({ by: 'GLP' });
    const advanced = await svc.applyEvent({
      topic: [TOPIC_DISPUTED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CXXX',
    });
    expect(advanced).toBe(1);
    expect(order.status).toBe('DISPUTED');
    expect(order.onChainDisputedBy).toBe('GLP');
    expect(order.disputeBy).toBe('user');
    expect(order.disputeReason).toBe('PAYMENT_NOT_RECEIVED');
    expect(order.disputeNote).toBe('fabricated by A, who never signed');
    expect(order.disputeEvidenceUrl).toBe('evidence/ord-1-user.jpg');
  });

  it('stores the address the chain reported, not a role this server guessed at', async () => {
    const { svc, order } = makeWithMetadata({ disputeBy: null });
    await svc.applyEvent({
      topic: [TOPIC_DISPUTED, tradeIdTopic(TRADE_ID_A)],
      value: nativeToScVal({ by: 'GSOMEONEELSE' }),
      contractId: 'CXXX',
    });
    expect(order.onChainDisputedBy).toBe('GSOMEONEELSE');
  });

  it('forward path: on-chain disputer MATCHES stored metadata -> no reconciliation, reason/note/evidence untouched', async () => {
    const { svc, order } = makeWithMetadata({
      disputeBy: 'user',
      disputeReason: 'PAYMENT_NOT_RECEIVED',
      disputeNote: 'genuinely mine',
      disputeEvidenceUrl: 'evidence/ord-1-user.jpg',
    });
    const value = nativeToScVal({ by: 'GUSER' });
    const advanced = await svc.applyEvent({
      topic: [TOPIC_DISPUTED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CXXX',
    });
    expect(advanced).toBe(1);
    expect(order.disputeBy).toBe('user');
    expect(order.disputeReason).toBe('PAYMENT_NOT_RECEIVED');
    expect(order.disputeNote).toBe('genuinely mine');
    expect(order.disputeEvidenceUrl).toBe('evidence/ord-1-user.jpg');
  });

  it('records the on-chain signer even when nobody has filed anything off chain', async () => {
    const { svc, order } = makeWithMetadata({ disputeBy: null });
    await svc.applyEvent({
      topic: [TOPIC_DISPUTED, tradeIdTopic(TRADE_ID_A)],
      value: nativeToScVal({ by: 'GLP' }),
      contractId: 'CXXX',
    });
    expect(order.onChainDisputedBy).toBe('GLP');
    expect(order.disputeBy).toBeNull();
    expect(order.disputeReason ?? null).toBeNull();
  });

  it('a disputer this server cannot place is recorded as an escalation, not as a party', async () => {
    const { svc, order } = makeWithMetadata({ disputeBy: null });
    const value = nativeToScVal({ by: 'GSOMEONE_ELSE_ENTIRELY' });
    const advanced = await svc.applyEvent({
      topic: [TOPIC_DISPUTED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CXXX',
    });
    expect(advanced).toBe(1);
    expect(order.resolverDisputed).toBe(true);
    expect(order.disputeBy).toBeNull();
  });

  it('an undecodable/absent `by` (legacy event shape) is a fail-closed no-op — metadata is left exactly as filed', async () => {
    const { svc, prisma, order } = makeWithMetadata({
      disputeBy: 'user',
      disputeReason: 'PAYMENT_NOT_RECEIVED',
    });
    const advanced = await svc.applyEvent({
      topic: [TOPIC_DISPUTED, tradeIdTopic(TRADE_ID_A)],
      value: nativeToScVal(null),
      contractId: 'CXXX',
    });
    expect(advanced).toBe(1);
    expect(order.disputeBy).toBe('user');
    expect(order.disputeReason).toBe('PAYMENT_NOT_RECEIVED');

    expect(prisma.order.updateMany).toHaveBeenCalledTimes(2);
    expect(prisma.order.updateMany.mock.calls[0][0]).toEqual({
      where: { id: 'ord-1', eventPos: { lt: expect.any(BigInt) } },
      data: { eventPos: expect.any(BigInt) },
    });
    expect(prisma.order.updateMany.mock.calls[1][0]).toEqual({
      where: { id: 'ord-1' },
      data: { status: 'DISPUTED', disputeAt: expect.any(Date) },
    });
  });

  it("a resolver dispute of its own is recorded without destroying the party's filing", async () => {
    const { svc, order } = makeWithMetadata({
      disputeBy: 'user',
      disputeReason: 'PAYMENT_NOT_RECEIVED',
    });
    const value = nativeToScVal({ by: 'GSOMEONE_ELSE_ENTIRELY' });
    const advanced = await svc.applyEvent({
      topic: [TOPIC_DISPUTED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CXXX',
    });
    expect(advanced).toBe(1);
    expect(order.resolverDisputed).toBe(true);
    expect(order.disputeBy).toBe('user');
    expect(order.disputeReason).toBe('PAYMENT_NOT_RECEIVED');
  });

  it('records the on-chain signer on the post-settlement path too, without touching the filing', async () => {
    const { svc, order, stellar } = makeWithMetadata({
      status: 'RELEASED',
      disputeBy: 'lp',
      disputeReason: 'WRONG_AMOUNT',
      disputeNote: 'fabricated by the LP, who never signed',
      disputeEvidenceUrl: 'evidence/ord-1-lp.jpg',
    });
    stellar.getTradeStatusStrict.mockResolvedValue({ status: 'DISPUTED' });
    const advanced = await svc.applyEvent({
      topic: [TOPIC_DISPUTED, tradeIdTopic(TRADE_ID_A)],
      value: nativeToScVal({ by: 'GUSER' }),
      contractId: 'CXXX',
    });
    expect(advanced).toBe(1);
    expect(order.onChainDisputedBy).toBe('GUSER');
    expect(order.disputeBy).toBe('lp');
    expect(order.disputeReason).toBe('WRONG_AMOUNT');
    expect(order.disputeEvidenceUrl).toBe('evidence/ord-1-lp.jpg');
  });
});

describe('IndexerService.applyEvent — contractId guard (defense-in-depth)', () => {
  it("event from a DIFFERENT contract than the order's own contractId is skipped with a warn log, no DB write", async () => {
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { svc, prisma, notifications } = makeBase('MATCHED', { orderContractId: 'CORDER_OWN' });

    const advanced = await svc.applyEvent({
      topic: [TOPIC_TRADE_CREATED, tradeIdTopic(TRADE_ID_A)],
      value: VALUE_EMPTY,
      contractId: 'CSOME_OTHER_CONTRACT',
    });

    expect(advanced).toBe(0);
    expect(prisma.order.update).not.toHaveBeenCalled();
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
    expect(notifications.writeOrderStatus).not.toHaveBeenCalled();
    expect(notifications.emitOrderStatus).not.toHaveBeenCalled();
    expect(notifications.writeDisputeDecided).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('contract mismatch'));
    warnSpy.mockRestore();
  });

  it('event contractId matching the order\'s own contractId (not cfg.escrowContractId) is applied normally', async () => {
    const { svc, prisma } = makeBase('MATCHED', {
      orderContractId: 'CORDER_OWN',
      cfgOverrides: { escrowContractId: 'CCFGDEFAULT' },
    });

    const advanced = await svc.applyEvent({
      topic: [TOPIC_TRADE_CREATED, tradeIdTopic(TRADE_ID_A)],
      value: VALUE_EMPTY,
      contractId: 'CORDER_OWN',
    });

    expect(advanced).toBe(1);
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'ord-1', status: { in: expect.arrayContaining(['MATCHED']) } },
      data: { status: 'FUNDED' },
    });
  });

  it('event with NO contractId at all (missing/malformed shape) is skipped with a warn log, no DB write (fail-closed)', async () => {
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { svc, prisma, notifications } = makeBase('MATCHED', { orderContractId: 'CORDER_OWN' });

    const advanced = await svc.applyEvent({
      topic: [TOPIC_TRADE_CREATED, tradeIdTopic(TRADE_ID_A)],
      value: VALUE_EMPTY,
    });

    expect(advanced).toBe(0);
    expect(prisma.order.update).not.toHaveBeenCalled();
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
    expect(notifications.writeOrderStatus).not.toHaveBeenCalled();
    expect(notifications.emitOrderStatus).not.toHaveBeenCalled();
    expect(notifications.writeDisputeDecided).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('missing contractId'));
    warnSpy.mockRestore();
  });
});

describe('IndexerService.applyEvent — disputed/resolved split-replay window (self-heal)', () => {
  it('disputed processed without its paired resolved in the same batch leaves DISPUTED; a later resolved batch settles it', async () => {
    const order = {
      id: 'ord-1',
      tradeId: TRADE_ID_A,
      contractId: 'CEVENTCONTRACT',
      userAddress: 'GUSER',
      lpWallet: 'GLP',
      flow: 'TOP_UP',
      status: 'RELEASED',
    };
    const prisma = {
      indexedEvent: eventLedger(),
      order: {
        findUnique: jest.fn().mockImplementation(() => Promise.resolve(order)),
        update: jest.fn().mockResolvedValue(order),

        updateMany: jest.fn().mockImplementation(({ where, data }: any) => {
          const matches =
            where.status === undefined
              ? true
              : typeof where.status === 'string'
                ? order.status === where.status
                : (where.status?.in ?? []).includes(order.status);
          if (!matches) return Promise.resolve({ count: 0 });
          Object.assign(order, data);
          return Promise.resolve({ count: 1 });
        }),
      },
    } as any;
    prisma.adminAudit = { create: jest.fn().mockResolvedValue(undefined) };
    prisma.$transaction = jest.fn(async (fn: any) => fn(prisma));
    const cfg = { rpcUrl: 'x', escrowContractId: 'CEVENTCONTRACT', escrowContractIdsExtra: [] } as any;
    const notifications = { writeOrderStatus: jest.fn().mockResolvedValue(undefined), writeDisputeDecided: jest.fn().mockResolvedValue(undefined), emitOrderStatus: jest.fn() } as any;

    const stellar = {
      getTradeStatusStrict: jest.fn().mockResolvedValue({ status: 'RELEASED' }),
    } as any;
    const userReputation = { recordDisputeLost: jest.fn().mockResolvedValue(undefined) } as any;
    const svc = withDefaultPosition(new IndexerService(prisma, cfg, notifications, stellar, userReputation) as any);

    const advancedDisputed = await svc.applyEvent({
      topic: [TOPIC_DISPUTED, tradeIdTopic(TRADE_ID_A)],
      value: nativeToScVal(null),
      contractId: 'CEVENTCONTRACT',
    });
    expect(advancedDisputed).toBe(1);
    expect(order.status).toBe('DISPUTED');
    expect(notifications.writeOrderStatus).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'DISPUTED', { disputedAt: expect.any(Date) });
    expect(notifications.emitOrderStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'ord-1' }), 'DISPUTED');

    const value = nativeToScVal({ released: true, post_settle: true });
    const advancedResolved = await svc.applyEvent({
      id: eventAt(100, 0, 1657).id,
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value,
      contractId: 'CEVENTCONTRACT',
    });
    expect(advancedResolved).toBe(1);
    expect(order.status).toBe('RELEASED');
    expect(notifications.writeDisputeDecided).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), expect.objectContaining({ arm: 'post', released: true, settledStatus: 'RELEASED' }));
    expect(notifications.emitOrderStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'ord-1' }), 'RELEASED');

    expect(userReputation.recordDisputeLost).not.toHaveBeenCalled();
  });
});

describe('IndexerService.poll — RPC timeout resilience (Ops M-1 fix)', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    jest.resetModules();
  });

  it('a hung server.getEvents() call times out (does not hang forever) and `running` resets so poll() can run again — L-B fix: does NOT cold-start, cursor preserved', async () => {
    jest.useFakeTimers();

    const getEvents = jest.fn().mockImplementation(() => new Promise(() => {}));
    const getLatestLedger = jest.fn().mockResolvedValue({ sequence: 1000 });

    jest.resetModules();
    jest.doMock('@stellar/stellar-sdk/rpc', () => {
      const actual = jest.requireActual('@stellar/stellar-sdk/rpc');
      return { ...actual, Server: jest.fn().mockImplementation(() => ({ getEvents, getLatestLedger })) };
    });
    const { IndexerService: MockedIndexerService } = require('./indexer.service');

    const prisma = {
      indexedEvent: eventLedger(),
      indexerState: {
        findUnique: jest.fn().mockResolvedValue({ cursor: 'CUR1' }),
        upsert: jest.fn().mockResolvedValue(undefined),
      },
    } as any;
    const cfg = { rpcUrl: 'x', escrowContractId: 'CXXX', escrowContractIdsExtra: [] } as any;
    const notifications = {} as any;
    const stellar = {} as any;
    const userReputation = {} as any;
    const svc = new MockedIndexerService(prisma, cfg, notifications, stellar, userReputation) as any;

    expect(svc.running).toBe(false);
    const pollPromise = svc.poll();

    expect(svc.running).toBe(true);

    await jest.advanceTimersByTimeAsync(5000);
    await pollPromise;

    expect(svc.running).toBe(false);
    expect(getEvents).toHaveBeenCalledTimes(1);
    expect(getLatestLedger).not.toHaveBeenCalled();
    expect(prisma.indexerState.upsert).not.toHaveBeenCalled();

    const secondPoll = svc.poll();
    expect(svc.running).toBe(true);
    await jest.advanceTimersByTimeAsync(5000);
    await secondPoll;
    expect(svc.running).toBe(false);
    expect(prisma.indexerState.findUnique).toHaveBeenCalledTimes(2);
  });

  it('a hung server.getLatestLedger() (coldStart, no cursor) times out and `running` resets', async () => {
    jest.useFakeTimers();

    const getLatestLedger = jest.fn().mockImplementation(() => new Promise(() => {}));
    const getEvents = jest.fn();

    jest.resetModules();
    jest.doMock('@stellar/stellar-sdk/rpc', () => {
      const actual = jest.requireActual('@stellar/stellar-sdk/rpc');
      return { ...actual, Server: jest.fn().mockImplementation(() => ({ getEvents, getLatestLedger })) };
    });
    const { IndexerService: MockedIndexerService } = require('./indexer.service');

    const prisma = {
      indexedEvent: eventLedger(),
      indexerState: { findUnique: jest.fn().mockResolvedValue(null) },
    } as any;
    const cfg = { rpcUrl: 'x', escrowContractId: 'CXXX', escrowContractIdsExtra: [] } as any;
    const svc = new MockedIndexerService(prisma, cfg, {} as any, {} as any, {} as any) as any;

    const pollPromise = svc.poll();
    expect(svc.running).toBe(true);

    await jest.advanceTimersByTimeAsync(5000);
    await pollPromise;

    expect(svc.running).toBe(false);
    expect(getEvents).not.toHaveBeenCalled();
    expect(getLatestLedger).toHaveBeenCalledTimes(1);
  });
});

describe('IndexerService.poll — cursor-safe timeout vs genuine retention error (L-B fix)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.resetModules();
  });

  function loadMockedIndexerService(getEvents: jest.Mock, getLatestLedger: jest.Mock) {
    jest.resetModules();
    jest.doMock('@stellar/stellar-sdk/rpc', () => {
      const actual = jest.requireActual('@stellar/stellar-sdk/rpc');
      return { ...actual, Server: jest.fn().mockImplementation(() => ({ getEvents, getLatestLedger })) };
    });
    return require('./indexer.service').IndexerService;
  }

  it('a generic/transient getEvents(cursor) error (not the retention shape) does NOT cold-start: no coldStart call, cursor left unchanged', async () => {
    const getEvents = jest.fn().mockRejectedValue(new Error('socket hang up'));
    const getLatestLedger = jest.fn().mockResolvedValue({ sequence: 1000 });
    const MockedIndexerService = loadMockedIndexerService(getEvents, getLatestLedger);

    const prisma = {
      indexedEvent: eventLedger(),
      indexerState: {
        findUnique: jest.fn().mockResolvedValue({ cursor: 'CUR1' }),
        upsert: jest.fn().mockResolvedValue(undefined),
      },
    } as any;
    const cfg = { rpcUrl: 'x', escrowContractId: 'CXXX', escrowContractIdsExtra: [] } as any;
    const svc = new MockedIndexerService(prisma, cfg, {} as any, {} as any, {} as any) as any;

    await svc.poll();

    expect(getEvents).toHaveBeenCalledTimes(1);
    expect(getLatestLedger).not.toHaveBeenCalled();
    expect(prisma.indexerState.upsert).not.toHaveBeenCalled();
  });

  it('a genuine retention-class error (-32600, "ledger range") DOES cold-start: coldStart + a retry getEvents call, cursor advances', async () => {
    const retentionError = { code: -32600, message: 'startLedger must be within the ledger range: 100 - 200' };
    const getEvents = jest
      .fn()
      .mockRejectedValueOnce(retentionError)
      .mockResolvedValueOnce({ events: [], cursor: 'CUR-COLD' });
    const getLatestLedger = jest.fn().mockResolvedValue({ sequence: 1000 });
    const MockedIndexerService = loadMockedIndexerService(getEvents, getLatestLedger);

    const prisma = {
      indexedEvent: eventLedger(),
      indexerState: {
        findUnique: jest.fn().mockResolvedValue({ cursor: 'CUR1' }),
        upsert: jest.fn().mockResolvedValue(undefined),
      },
    } as any;
    const cfg = { rpcUrl: 'x', escrowContractId: 'CXXX', escrowContractIdsExtra: [] } as any;
    const svc = new MockedIndexerService(prisma, cfg, {} as any, {} as any, {} as any) as any;

    await svc.poll();

    expect(getEvents).toHaveBeenCalledTimes(2);
    expect(getLatestLedger).toHaveBeenCalledTimes(1);
    expect(prisma.indexerState.upsert).toHaveBeenCalledWith({
      where: { id: 1 },
      update: { cursor: 'CUR-COLD' },
      create: { id: 1, cursor: 'CUR-COLD' },
    });
  });

  it('an error object shaped like -32600 but with an UNRELATED message does not cold-start (fail-closed, not just code-matching)', async () => {
    const notRetention = { code: -32600, message: 'invalid contract ID: not-a-real-address' };
    const getEvents = jest.fn().mockRejectedValue(notRetention);
    const getLatestLedger = jest.fn();
    const MockedIndexerService = loadMockedIndexerService(getEvents, getLatestLedger);

    const prisma = {
      indexedEvent: eventLedger(),
      indexerState: {
        findUnique: jest.fn().mockResolvedValue({ cursor: 'CUR1' }),
        upsert: jest.fn().mockResolvedValue(undefined),
      },
    } as any;
    const cfg = { rpcUrl: 'x', escrowContractId: 'CXXX', escrowContractIdsExtra: [] } as any;
    const svc = new MockedIndexerService(prisma, cfg, {} as any, {} as any, {} as any) as any;

    await svc.poll();

    expect(getEvents).toHaveBeenCalledTimes(1);
    expect(getLatestLedger).not.toHaveBeenCalled();
    expect(prisma.indexerState.upsert).not.toHaveBeenCalled();
  });
});

function makeBase(
  orderStatus: string,
  opts: {
    cfgOverrides?: any;
    stellarOverrides?: any;
    updateManyCount?: number;
    orderContractId?: string | null;
    flow?: string;
  } = {},
) {
  const order = {
    id: 'ord-1',
    tradeId: TRADE_ID_A,
    contractId: opts.orderContractId ?? null,
    userAddress: 'GUSER',
    lpWallet: 'GLP',
    flow: opts.flow ?? 'TOP_UP',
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
  };
  const prisma = {
    indexedEvent: eventLedger(),
    order: {
      findUnique: jest.fn().mockResolvedValue(order),
      update: jest.fn().mockResolvedValue(order),
      updateMany: jest.fn().mockResolvedValue({ count: opts.updateManyCount ?? 1 }),
    },
    adminAudit: { create: jest.fn().mockResolvedValue(undefined) },
  } as any;
  const tx = { ...prisma };
  prisma.$transaction = jest.fn(async (fn: any) => fn(tx));
  const cfg = { rpcUrl: 'x', escrowContractId: 'CXXX', escrowContractIdsExtra: [], ...opts.cfgOverrides } as any;
  const notifications = { writeOrderStatus: jest.fn().mockResolvedValue(undefined), writeDisputeDecided: jest.fn().mockResolvedValue(undefined), emitOrderStatus: jest.fn() } as any;
  const stellar = {
    getTradeStatusStrict: jest.fn().mockResolvedValue(boundTrade(order)),
    ...opts.stellarOverrides,
  } as any;
  const userReputation = { recordDisputeLost: jest.fn().mockResolvedValue(undefined) } as any;
  return {
    svc: withDefaultPosition(new IndexerService(prisma, cfg, notifications, stellar, userReputation) as any),
    prisma,
    tx,
    notifications,
    stellar,
    cfg,
    userReputation,
  };
}

describe('IndexerService.applyEvent — a verdict closes the dispute round (ADR 0043)', () => {
  const FILED_AT = new Date('2026-09-07T10:00:00.000Z');
  const filing = {
    disputeBy: 'user',
    disputeReason: 'PAYMENT_NOT_RECEIVED',
    disputeNote: 'no money arrived',
    disputeEvidenceUrl: 'evidence/ord-1-user.jpg',
    disputeAt: FILED_AT,
    onChainDisputedBy: 'GUSER',
  };

  async function withRow(orderStatus: string, row: Record<string, any>, stellarOverrides: Record<string, any> = {}) {
    const base = makeBase(orderStatus, {
      stellarOverrides: {
        getTradeStatusStrict: jest.fn().mockResolvedValue({ settledAt: 1_700_000_000, postSettleDeadline: 1_700_086_400n }),
        ...stellarOverrides,
      },
    });
    const seed = await base.prisma.order.findUnique();
    const matches = (row: any, where: any): boolean =>
      Object.entries(where ?? {}).every(([k, v]: [string, any]) => {
        if (k === 'OR') return (v as any[]).some((clause) => matches(row, clause));
        if (v && typeof v === 'object' && 'in' in v) return (v.in as any[]).includes(row[k]);
        if (v && typeof v === 'object' && 'not' in v) return v.not === null ? row[k] != null : row[k] !== v.not;
        return row[k] === v;
      });
    let current: any = {
      ...seed,
      disputeBy: null,
      disputeReason: null,
      disputeNote: null,
      disputeEvidenceUrl: null,
      disputeAt: null,
      onChainDisputedBy: null,
      disputeClosedAt: null,
      resolution: null,
      ...row,
    };
    const tx = {
      indexedEvent: eventLedger(),
      order: {
        findUnique: jest.fn().mockImplementation(async () => ({ ...current })),
        updateMany: jest.fn().mockImplementation(async ({ where, data }: any) => {
          if (!matches(current, where)) return { count: 0 };
          current = { ...current, ...data };
          return { count: 1 };
        }),
      },
      adminAudit: { create: jest.fn().mockResolvedValue(undefined) },
    };
    base.prisma.$transaction = jest.fn(async (fn: any) => fn(tx));
    base.prisma.order.findUnique.mockImplementation(async () => ({ ...current }));
    return { ...base, tx, row: () => current };
  }

  const verdict = (post_settle = false) => ({
    id: eventAt(100, 0, 1951).id,
    topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
    value: nativeToScVal({ released: true, post_settle }),
    contractId: 'CXXX',
  });

  it('nulls the filing, keeps its time and its evidence, sets the marker and records the round — every write on the transaction client', async () => {
    const { svc, prisma, tx, row } = await withRow('DISPUTED', filing);

    expect(await svc.applyEvent(verdict())).toBe(1);

    expect(prisma.order.updateMany).not.toHaveBeenCalled();
    expect(tx.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'RELEASED', resolution: 'released' }) }),
    );
    expect(row()).toMatchObject({
      status: 'RELEASED',
      disputeBy: null,
      disputeReason: null,
      disputeNote: null,
      onChainDisputedBy: null,
      disputeEvidenceUrl: 'evidence/ord-1-user.jpg',
      disputeAt: FILED_AT,
    });
    expect(row().disputeClosedAt).toBeInstanceOf(Date);

    expect(tx.adminAudit.create).toHaveBeenCalledTimes(1);
    const { data } = tx.adminAudit.create.mock.calls[0][0];
    expect(data).toMatchObject({ actorAddress: 'CXXX', action: 'order.disputeRoundClosed', targetType: 'Order', targetId: 'ord-1', after: null });
    expect(data.before).toEqual({
      disputeBy: 'user',
      disputeReason: 'PAYMENT_NOT_RECEIVED',
      disputeNote: 'no money arrived',
      disputeEvidenceUrl: 'evidence/ord-1-user.jpg',
      disputeAt: '2026-09-07T10:00:00.000Z',
      onChainDisputedBy: 'GUSER',
      disputeLpStatement: null,
      disputeLpStatementFile: null,
      disputeUserStatement: null,
      disputeUserStatementFile: null,
    });
  });

  it('records the statements and their files of the closed round in the audit row and nulls all four columns', async () => {
    const { svc, tx, row } = await withRow('DISPUTED', {
      ...filing,
      disputeLpStatement: 'lp says',
      disputeLpStatementFile: 'evidence/ord-1-lp-statement.jpg',
      disputeUserStatement: 'user says',
      disputeUserStatementFile: 'evidence/ord-1-user-statement.jpg',
    });

    expect(await svc.applyEvent(verdict())).toBe(1);

    expect(row()).toMatchObject({
      disputeLpStatement: null,
      disputeLpStatementFile: null,
      disputeUserStatement: null,
      disputeUserStatementFile: null,
    });
    const { data } = tx.adminAudit.create.mock.calls[0][0];
    expect(data.before).toMatchObject({
      disputeLpStatement: 'lp says',
      disputeLpStatementFile: 'evidence/ord-1-lp-statement.jpg',
      disputeUserStatement: 'user says',
      disputeUserStatementFile: 'evidence/ord-1-user-statement.jpg',
    });
  });

  it('closes the round from FIAT_PAID too, when the verdict lands before the dispute event was indexed', async () => {
    const { svc, tx, row } = await withRow('FIAT_PAID', filing);

    expect(await svc.applyEvent(verdict())).toBe(1);

    expect(row()).toMatchObject({ status: 'RELEASED', disputeBy: null, disputeAt: FILED_AT });
    expect(tx.adminAudit.create).toHaveBeenCalledTimes(1);
  });

  it('closes a round the chain raised without a filing on record', async () => {
    const { svc, tx, row } = await withRow('DISPUTED', { onChainDisputedBy: 'GRESOLVER', disputeAt: FILED_AT });

    expect(await svc.applyEvent(verdict())).toBe(1);

    expect(row()).toMatchObject({ onChainDisputedBy: null, disputeAt: FILED_AT });
    expect(row().disputeClosedAt).toBeInstanceOf(Date);
    expect(tx.adminAudit.create).toHaveBeenCalledTimes(1);
    expect(tx.adminAudit.create.mock.calls[0][0].data.before).toMatchObject({ disputeBy: null, onChainDisputedBy: 'GRESOLVER' });
  });

  it('a verdict with no round open writes nothing beyond the status', async () => {
    const { svc, tx, row } = await withRow('DISPUTED', {});

    expect(await svc.applyEvent(verdict())).toBe(1);

    expect(tx.adminAudit.create).not.toHaveBeenCalled();
    expect(row().disputeClosedAt).toBeNull();
  });

  it('a replayed verdict writes no second audit row and does not move the marker', async () => {
    const { svc, tx, row } = await withRow('DISPUTED', filing);
    await svc.applyEvent(verdict());
    const marker = row().disputeClosedAt;
    tx.adminAudit.create.mockClear();

    await svc.applyEvent(verdict());

    expect(tx.adminAudit.create).not.toHaveBeenCalled();
    expect(row().disputeClosedAt).toBe(marker);
  });

  it('a replayed verdict leaves a LATER round untouched, because the chain resolved the round before it and not this one', async () => {
    const { svc, tx, row } = await withRow('DISPUTED', {
      resolution: 'released',
      disputeBy: 'lp',
      disputeReason: 'FAKE_PROOF',
      disputeNote: 'the proof was doctored',
      onChainDisputedBy: 'GLP',
      disputeAt: new Date('2026-09-07T12:00:00.000Z'),
      disputeClosedAt: new Date('2026-09-07T11:00:00.000Z'),
    });

    expect(await svc.applyEvent(verdict())).toBe(0);

    expect(row()).toMatchObject({ status: 'DISPUTED', disputeBy: 'lp', disputeReason: 'FAKE_PROOF', onChainDisputedBy: 'GLP' });
    expect(row().disputeClosedAt).toEqual(new Date('2026-09-07T11:00:00.000Z'));
    expect(tx.adminAudit.create).not.toHaveBeenCalled();
  });

  it('a post-settlement verdict this indexer has already applied leaves the round opened after it untouched', async () => {
    const { svc, tx, row } = await withRow(
      'DISPUTED',
      filing,
      { getTradeStatusStrict: jest.fn().mockResolvedValue({ status: 'RELEASED', liabilityEstablished: true, slashDeadline: 1_700_090_000n }) },
    );

    expect(await svc.applyEvent(verdict(true))).toBe(1);
    const firstClose = row().disputeClosedAt;
    expect(firstClose).toBeInstanceOf(Date);
    expect(tx.adminAudit.create).toHaveBeenCalledTimes(1);

    await tx.order.updateMany({
      where: { id: 'ord-1' },
      data: {
        status: 'DISPUTED',
        disputeBy: 'lp',
        disputeReason: 'FAKE_PROOF',
        disputeNote: 'filed after the verdict',
        onChainDisputedBy: 'GLP',
      },
    });

    expect(await svc.applyEvent(verdict(true))).toBe(0);

    expect(row()).toMatchObject({
      status: 'DISPUTED',
      disputeBy: 'lp',
      disputeNote: 'filed after the verdict',
      onChainDisputedBy: 'GLP',
    });
    expect(row().disputeClosedAt).toEqual(firstClose);
    expect(tx.adminAudit.create).toHaveBeenCalledTimes(1);
  });

  it('stops a replayed pre-settlement verdict at the ledger, before the row write, so a cold start is not reported as a refusal', async () => {
    const { svc, tx } = await withRow('DISPUTED', filing);

    const debug = jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      expect(await svc.applyEvent(verdict())).toBe(1);
      const writesWhenTheVerdictLanded = (tx.order.updateMany as jest.Mock).mock.calls.length;

      expect(await svc.applyEvent(verdict())).toBe(0);

      expect((tx.order.updateMany as jest.Mock).mock.calls.length).toBe(writesWhenTheVerdictLanded);
      expect(tx.adminAudit.create).toHaveBeenCalledTimes(1);
      expect(debug).toHaveBeenCalledWith(expect.stringContaining('has already been applied'));
      expect(warn).not.toHaveBeenCalled();
    } finally {
      debug.mockRestore();
      warn.mockRestore();
    }
  });

  it('records a post-settlement verdict read while a newer round was live, once, and a replay of it changes nothing', async () => {
    const { svc, prisma, notifications } = makeBase('RELEASED', {
      stellarOverrides: {
        getTradeStatusStrict: jest
          .fn()
          .mockResolvedValueOnce({ status: 'DISPUTED' })
          .mockResolvedValue({ status: 'RELEASED', liabilityEstablished: true, slashDeadline: 1_700_090_000n }),
      },
      orderContractId: 'CEVENTCONTRACT',
    });
    const midRound = {
      id: 'ev-refused-mid-round',
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value: nativeToScVal({ released: true, post_settle: true }),
      contractId: 'CEVENTCONTRACT',
    };

    expect(await svc.applyEvent(midRound)).toBe(1);
    expect(await svc.applyEvent(midRound)).toBe(0);

    expect(prisma.order.updateMany.mock.calls.filter((c: any) => c[0].data.resolution !== undefined)).toHaveLength(1);
    expect(prisma.order.updateMany).toHaveBeenCalledWith({ where: { id: 'ord-1' }, data: { resolution: 'released' } });
    expect(notifications.writeOrderStatus).not.toHaveBeenCalled();
    expect(notifications.emitOrderStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'ord-1' }), 'RELEASED');
    expect(notifications.writeDisputeDecided).toHaveBeenCalledTimes(1);
  });

  it('a post-settlement verdict read while a newer round is live closes the old round, keeps the newer one, and tells both parties', async () => {
    const { svc, tx, row, notifications } = await withRow('RELEASED', { ...filing, settledStatus: 'RELEASED' }, {
      getTradeStatusStrict: jest.fn().mockResolvedValue({ status: 'DISPUTED' }),
    });

    expect(await svc.applyEvent(verdict(true))).toBe(1);

    expect(row()).toMatchObject({ status: 'RELEASED', resolution: 'released', disputeBy: null, onChainDisputedBy: null, disputeAt: FILED_AT });
    expect(row().disputeClosedAt).toBeInstanceOf(Date);
    expect(tx.adminAudit.create).toHaveBeenCalledTimes(1);
    expect(notifications.writeDisputeDecided).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ arm: 'post', released: true, settledStatus: 'RELEASED' }),
    );
  });

  it('keeps a post-settlement verdict alive when the chain could not be read at all, because a trade the RPC did not find is not a verdict this indexer has decided', async () => {
    const { svc, prisma } = makeBase('RELEASED', {
      stellarOverrides: {
        getTradeStatusStrict: jest
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValue({ status: 'RELEASED', liabilityEstablished: true, slashDeadline: 1_700_090_000n }),
      },
      orderContractId: 'CEVENTCONTRACT',
    });
    const unread = {
      id: 'ev-chain-unreadable',
      topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
      value: nativeToScVal({ released: true, post_settle: true }),
      contractId: 'CEVENTCONTRACT',
    };

    expect(await svc.applyEvent(unread)).toBe(0);
    expect(prisma.indexedEvent.createMany).not.toHaveBeenCalled();

    expect(await svc.applyEvent(unread)).toBe(1);
  });

  it('claims nothing when the event is refused before the verdict is ever read, so the operator who fixes the binding gets the verdict', async () => {
    const { svc, prisma } = makeBase('MATCHED', {
      stellarOverrides: { getTradeStatusStrict: jest.fn().mockResolvedValue(null) },
      orderContractId: 'CEVENTCONTRACT',
    });

    expect(
      await svc.applyEvent({
        id: 'ev-unbound',
        topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
        value: nativeToScVal({ released: true, post_settle: false }),
        contractId: 'CEVENTCONTRACT',
      }),
    ).toBe(0);

    expect(prisma.indexedEvent.createMany).not.toHaveBeenCalled();
  });

  it('claims nothing when the event came from a contract this order is not bound to', async () => {
    const { svc, prisma } = makeBase('DISPUTED', { orderContractId: 'CEVENTCONTRACT' });

    expect(
      await svc.applyEvent({
        id: 'ev-wrong-contract',
        topic: [TOPIC_RESOLVED, tradeIdTopic(TRADE_ID_A)],
        value: nativeToScVal({ released: true, post_settle: false }),
        contractId: 'CSOMEOTHERCONTRACT',
      }),
    ).toBe(0);

    expect(prisma.indexedEvent.createMany).not.toHaveBeenCalled();
  });

  it('refuses to apply a verdict that arrived without an RPC event id, so the batch retries instead of applying it unidentified', async () => {
    const { svc, tx } = await withRow('DISPUTED', filing);

    await expect(svc.applyEvent({ ...verdict(), id: undefined })).rejects.toThrow(/without an RPC event id/);

    expect(tx.order.updateMany).not.toHaveBeenCalled();
    expect(tx.adminAudit.create).not.toHaveBeenCalled();
  });

  it('applies a post-settlement verdict it has never seen, even though the order page already advanced the row past DISPUTED', async () => {
    const { svc, tx, row } = await withRow(
      'RELEASED',
      {
        resolution: 'released',
        disputeBy: 'lp',
        disputeReason: 'FAKE_PROOF',
        disputeNote: 'filed after the first verdict',
        onChainDisputedBy: 'GLP',
        disputeAt: new Date('2026-09-07T12:00:00.000Z'),
        disputeClosedAt: new Date('2026-09-07T11:00:00.000Z'),
      },
      { getTradeStatusStrict: jest.fn().mockResolvedValue({ status: 'REFUNDED', liabilityEstablished: true, slashDeadline: 1_700_090_000n }) },
    );

    expect(await svc.applyEvent(verdict(true))).toBe(1);

    expect(row()).toMatchObject({
      status: 'REFUNDED',
      resolution: 'released',
      disputeBy: null,
      disputeReason: null,
      disputeNote: null,
      onChainDisputedBy: null,
    });
    expect(row().disputeClosedAt.getTime()).toBeGreaterThan(new Date('2026-09-07T11:00:00.000Z').getTime());
    expect(tx.adminAudit.create).toHaveBeenCalledTimes(1);
  });

  it('closes nothing when the status write matched no row, because a round the chain did not resolve is not this verdict to end', async () => {
    const { svc, tx, row } = await withRow('RELEASED', { ...filing, resolution: 'released' });

    expect(await svc.applyEvent(verdict())).toBe(0);

    expect(row()).toMatchObject({ disputeBy: 'user', disputeReason: 'PAYMENT_NOT_RECEIVED' });
    expect(row().disputeClosedAt).toBeNull();
    expect(tx.adminAudit.create).not.toHaveBeenCalled();
  });

  it('clears the resolver marker too, so a later round the resolver did not raise is not attributed to it', async () => {
    const { svc, row } = await withRow('DISPUTED', { onChainDisputedBy: 'GRESOLVER', resolverDisputed: true, disputeAt: FILED_AT });

    expect(await svc.applyEvent(verdict())).toBe(1);

    expect(row().resolverDisputed).toBe(false);
  });

  it('a post-settlement verdict closes the round the same way', async () => {
    const { svc, prisma, tx, row } = await withRow('RELEASED', filing, {
      getTradeStatusStrict: jest.fn().mockResolvedValue({ status: 'RELEASED', liabilityEstablished: true, slashDeadline: 1_700_090_000n }),
    });

    expect(await svc.applyEvent(verdict(true))).toBe(1);

    expect(prisma.order.updateMany).not.toHaveBeenCalled();
    expect(row()).toMatchObject({ status: 'RELEASED', resolution: 'released', liabilityEstablished: true, disputeBy: null, disputeAt: FILED_AT });
    expect(tx.adminAudit.create).toHaveBeenCalledTimes(1);
  });
});

describe('IndexerService.applyEvent — a dispute after a closed round is stamped with its own event time', () => {
  const OLD = new Date('2026-09-01T00:00:00.000Z');

  it('a chain dispute after a closed round stamps its own event time, not the earlier round\'s time', async () => {
    const { svc, prisma } = makeBase('RELEASED', {
      stellarOverrides: { getTradeStatusStrict: jest.fn().mockResolvedValue({ status: 'DISPUTED' }) },
    });
    const seed = await prisma.order.findUnique();
    prisma.order.findUnique.mockResolvedValue({ ...seed, disputeAt: OLD, disputeBy: null, disputeClosedAt: new Date('2026-09-02T00:00:00.000Z') });
    const eventTime = '2026-09-20T01:02:03.000Z';

    expect(await svc.applyEvent({ topic: [TOPIC_DISPUTED, tradeIdTopic(TRADE_ID_A)], value: nativeToScVal(null), contractId: 'CXXX', ledgerClosedAt: eventTime })).toBe(1);

    expect(prisma.order.updateMany.mock.calls[1][0].data.disputeAt).toEqual(new Date(eventTime));
  });

  it('a chain dispute while a filing is open stamps the event time, not the filing\'s', async () => {
    const { svc, prisma } = makeBase('FIAT_PAID');
    const seed = await prisma.order.findUnique();
    prisma.order.findUnique.mockResolvedValue({ ...seed, disputeAt: OLD, disputeBy: 'user' });
    const eventTime = '2026-09-10T11:12:13.000Z';

    expect(await svc.applyEvent({ topic: [TOPIC_DISPUTED, tradeIdTopic(TRADE_ID_A)], value: nativeToScVal(null), contractId: 'CXXX', ledgerClosedAt: eventTime })).toBe(1);

    expect(prisma.order.updateMany.mock.calls[1][0].data.disputeAt).toEqual(new Date(eventTime));
  });

  it('a dispute event with a known ledgerClosedAt stamps exactly that time', async () => {
    const { svc, prisma } = makeBase('FIAT_PAID');
    const eventTime = '2026-05-06T07:08:09.000Z';

    await svc.applyEvent({ topic: [TOPIC_DISPUTED, tradeIdTopic(TRADE_ID_A)], value: nativeToScVal(null), contractId: 'CXXX', ledgerClosedAt: eventTime });

    expect(prisma.order.updateMany.mock.calls[1][0].data.disputeAt.toISOString()).toBe(eventTime);
  });

  it.each([undefined, 'not a date', ''])('a dispute event with ledgerClosedAt %p is refused, never dated by the server clock', async (bad) => {
    const { svc, prisma } = makeBase('FIAT_PAID');

    await expect(
      svc.applyEvent({ topic: [TOPIC_DISPUTED, tradeIdTopic(TRADE_ID_A)], value: nativeToScVal(null), contractId: 'CXXX', ledgerClosedAt: bad as any }),
    ).rejects.toThrow(/close time/);

    expect(prisma.order.updateMany).not.toHaveBeenCalled();
  });
});
