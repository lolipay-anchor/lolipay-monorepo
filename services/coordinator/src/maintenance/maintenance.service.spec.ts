import { Logger } from '@nestjs/common';
import { LOOKBACK_LEDGERS, LEDGER_SECONDS } from '../indexer/indexer.service';
import { MaintenanceService, INDEXED_EVENT_RETENTION_MS } from './maintenance.service';

describe('MaintenanceService', () => {
  type LpFixture = { online: boolean; lastHeartbeatAt: Date | null; email: string | null; alertEmail?: string | null };

  function matchesLeaf(key: string, val: any, cur: LpFixture): boolean {
    if (key === 'online') return cur.online === val;
    if (key === 'lastHeartbeatAt') {
      if (val === null) return cur.lastHeartbeatAt === null;
      if (val && typeof val === 'object' && 'lt' in val) {
        return cur.lastHeartbeatAt !== null && cur.lastHeartbeatAt.getTime() < val.lt.getTime();
      }
      throw new Error(`fake lp.updateMany cannot evaluate lastHeartbeatAt clause ${JSON.stringify(val)}`);
    }
    if (key === 'alertEmail') {
      const keys = Object.keys(val ?? {});
      if (keys.length !== 1 || keys[0] !== 'not' || val.not !== null) {
        throw new Error(`fake lp.updateMany cannot evaluate alertEmail clause ${JSON.stringify(val)}`);
      }
      return (cur.alertEmail ?? null) != null;
    }
    throw new Error(`fake lp.updateMany cannot evaluate where.${key}`);
  }

  function matchesClause(clause: Record<string, any>, cur: LpFixture): boolean {
    return Object.entries(clause).every(([key, val]) => {
      if (key === 'OR') {
        if (!Array.isArray(val)) throw new Error('fake lp.updateMany OR must be an array');
        return val.some((c: any) => matchesClause(c, cur));
      }
      if (key === 'AND') {
        if (!Array.isArray(val)) throw new Error('fake lp.updateMany AND must be an array');
        return val.every((c: any) => matchesClause(c, cur));
      }
      return matchesLeaf(key, val, cur);
    });
  }

  function make(onChain: any = null, throwOnStrict = false, orders?: any[], lpSeed: Record<string, LpFixture> = {}) {
    const lps = new Map<string, LpFixture>();
    for (const [id, seed] of Object.entries(lpSeed)) lps.set(id, { alertEmail: null, ...seed });
    const lpWrites: { id: string; data: any }[] = [];
    const prisma = {
      order: {
        findMany: jest.fn().mockResolvedValue(orders ?? [{ id: 'o1', tradeId: 'abc' }]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      quote: { deleteMany: jest.fn().mockResolvedValue({ count: 7 }) },
      walletLinkChallenge: { deleteMany: jest.fn().mockResolvedValue({ count: 3 }) },
      consumedChallenge: { deleteMany: jest.fn().mockResolvedValue({ count: 1 }) },
      indexedEvent: { deleteMany: jest.fn().mockResolvedValue({ count: 2 }) },
      config: { findUnique: jest.fn().mockResolvedValue({ autoRefund: false }) },
      lp: {
        updateMany: jest.fn().mockImplementation(async ({ where, data }: any) => {
          const { id, ...rest } = where;
          const cur = lps.get(id);
          if (!cur) return { count: 0 };
          if (!matchesClause(rest, cur)) return { count: 0 };
          lpWrites.push({ id, data });
          cur.online = data.online;
          return { count: 1 };
        }),
      },
    } as any;
    const stellar = {
      getTradeStatusStrict: jest.fn(
        throwOnStrict
          ? () => Promise.reject(new Error('rpc down'))
          : () => Promise.resolve(onChain),
      ),
      latestLedgerCloseTime: jest.fn(async () => new Date()),
      readEscrowPlatformDefaults: jest.fn(async () => ({ platformFeeBps: 30, platformWallet: 'GPLATFORM' })),
    } as any;
    const refundSigner = {
      isConfigured: false,
      publicKey: null,
      submitRefund: jest.fn(),
    } as any;
    const cfg = { escrowContractId: 'CESCROW' } as any;
    const notifications = { notifyOrderStatus: jest.fn().mockResolvedValue(undefined) } as any;
    return {
      svc: new MaintenanceService(prisma, stellar, refundSigner, cfg, notifications, { raise: jest.fn(async () => ({ sent: [], cleared: [] })) } as any, { prune: jest.fn(async () => 0), stuckCounts: jest.fn(async () => ({ failed: 0, stalled: 0 })) } as any),
      prisma,
      stellar,
      refundSigner,
      cfg,
      notifications,
      online: { get: (id: string) => lps.get(id)?.online },
      lpWrites,
    };
  }

  const BINDABLE_ORDER = {
    id: 'o1',
    tradeId: 'abc',
    contractId: null,
    status: 'MATCHED',
    userAddress: 'GUSER',
    lpWallet: 'GLP',
    lpId: 'lp1',
    flow: 'TOP_UP',
    usdcAmount: 1_000_000_000n,
    fiatAmount: 16_000_000n,
    fiatCurrency: 'IDR',
    platformFeeBps: 30,
    lpFeeBps: 120,
    platformWallet: 'GPLATFORM',
    payDeadline: 100n,
    confirmDeadline: 200n,
    disputeDeadline: 300n,
  };

  function tradeFor(order: any, overrides: Record<string, any> = {}) {
    return {
      status: 'FUNDED',
      settledAt: 0,
      usdcAmount: order.usdcAmount,
      fiatAmount: order.fiatAmount,
      fiatCurrency: order.fiatCurrency,
      flow: 0,
      usdcProvider: order.lpWallet,
      usdcRecipient: order.userAddress,
      confirmer: order.lpWallet,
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

  it('expires a stale order whose on-chain trade does not belong to it', async () => {
    const squatted = tradeFor(BINDABLE_ORDER, { usdcAmount: 1n });
    const { svc, prisma } = make(squatted, false, [BINDABLE_ORDER]);

    await svc.expireStaleOrders();

    expect(prisma.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'EXPIRED' } }),
    );
  });

  it('does NOT expire an order that is actually funded on-chain under its own trade', async () => {
    const { svc, prisma } = make(tradeFor(BINDABLE_ORDER), false, [BINDABLE_ORDER]);

    await svc.expireStaleOrders();

    expect(prisma.order.updateMany).not.toHaveBeenCalled();
  });

  it('sweeps a full minute behind the order expiry, the contract instant, so a signature the ledger accepted in the last second is never marked EXPIRED before the RPC has seen it', async () => {
    const { svc, prisma, stellar } = make(null);
    const T = 1_800_000_000_000;
    stellar.latestLedgerCloseTime.mockResolvedValue(new Date(T));
    const now = jest.spyOn(Date, 'now').mockReturnValue(T);
    try {
      await svc.expireStaleOrders();
    } finally {
      now.mockRestore();
    }
    const lt: Date = prisma.order.findMany.mock.calls[0][0].where.expiresAt.lt;
    expect(lt.getTime()).toBe(T - 60_000);
  });

  it('measures the minute from the ledger the RPC has actually ingested, not from the wall clock, so a lagging RPC cannot make an accepted signature look absent', async () => {
    const { svc, prisma, stellar } = make(null);
    const T = 1_800_000_000_000;
    stellar.latestLedgerCloseTime.mockResolvedValue(new Date(T - 5 * 60_000));
    const now = jest.spyOn(Date, 'now').mockReturnValue(T);
    try {
      await svc.expireStaleOrders();
    } finally {
      now.mockRestore();
    }
    const lt: Date = prisma.order.findMany.mock.calls[0][0].where.expiresAt.lt;
    expect(lt.getTime()).toBe(T - 5 * 60_000 - 60_000);
  });

  it('expires nothing when the RPC cannot say which ledger it has seen, because absence cannot be told from lag', async () => {
    const { svc, prisma, stellar } = make(null);
    stellar.latestLedgerCloseTime.mockRejectedValue(new Error('rpc down'));
    await svc.expireStaleOrders();
    expect(prisma.order.findMany).not.toHaveBeenCalled();
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
  });

  it('expires a pre-chain order that is NOT on-chain', async () => {
    const { svc, prisma } = make(null);
    await svc.expireStaleOrders();
    const where = prisma.order.findMany.mock.calls[0][0].where;

    expect(where.status.in).toEqual(['CREATED', 'MATCHED', 'AWAITING_ONCHAIN']);
    expect(where.expiresAt.lt).toBeInstanceOf(Date);
    expect(prisma.order.updateMany.mock.calls[0][0].data).toEqual({ status: 'EXPIRED' });
  });


  it('fail-closed: does NOT expire when the strict on-chain read errors', async () => {
    const { svc, prisma } = make(null, true);
    await svc.expireStaleOrders();
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
  });

  it('a MATCHED order whose strict read resolves null (escrow TradeNotFound #5, never funded) IS expired — the root-cause bug', async () => {
    const matchedOrder = {
      id: 'o1',
      tradeId: 'abc',
      status: 'MATCHED',
      userAddress: 'GUSER',
      lpWallet: 'GLP',
      flow: 'TOP_UP',
    };
    const prisma = {
      order: {
        findMany: jest.fn().mockResolvedValue([matchedOrder]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      quote: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      walletLinkChallenge: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      consumedChallenge: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      indexedEvent: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      config: { findUnique: jest.fn().mockResolvedValue({ autoRefund: false }) },
    } as any;

    const stellar = { getTradeStatusStrict: jest.fn().mockResolvedValue(null), latestLedgerCloseTime: jest.fn(async () => new Date()) } as any;
    const refundSigner = { isConfigured: false, publicKey: null, submitRefund: jest.fn() } as any;
    const cfg = { escrowContractId: 'CESCROW' } as any;
    const notifications = { notifyOrderStatus: jest.fn().mockResolvedValue(undefined) } as any;
    const svc = new MaintenanceService(prisma, stellar, refundSigner, cfg, notifications, { raise: jest.fn(async () => ({ sent: [], cleared: [] })) } as any, { prune: jest.fn(async () => 0), stuckCounts: jest.fn(async () => ({ failed: 0, stalled: 0 })) } as any);

    await svc.expireStaleOrders();

    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'o1', status: { in: ['CREATED', 'MATCHED', 'AWAITING_ONCHAIN'] } },
      data: { status: 'EXPIRED' },
    });
  });

  it('expires a stale MATCHED order (TOP_UP/WITHDRAW, LP already matched at creation) and notifies both parties (MATCHED_EXPIRED)', async () => {
    const matchedOrder = {
      id: 'o1',
      tradeId: 'abc',
      status: 'MATCHED',
      userAddress: 'GUSER',
      lpWallet: 'GLP',
      flow: 'TOP_UP',
    };
    const prisma = {
      order: {
        findMany: jest.fn().mockResolvedValue([matchedOrder]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      quote: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      walletLinkChallenge: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      consumedChallenge: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      indexedEvent: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      config: { findUnique: jest.fn().mockResolvedValue({ autoRefund: false }) },
    } as any;
    const stellar = { getTradeStatusStrict: jest.fn().mockResolvedValue(null), latestLedgerCloseTime: jest.fn(async () => new Date()) } as any;
    const refundSigner = { isConfigured: false, publicKey: null, submitRefund: jest.fn() } as any;
    const cfg = { escrowContractId: 'CESCROW' } as any;
    const notifications = { notifyOrderStatus: jest.fn().mockResolvedValue(undefined) } as any;
    const svc = new MaintenanceService(prisma, stellar, refundSigner, cfg, notifications, { raise: jest.fn(async () => ({ sent: [], cleared: [] })) } as any, { prune: jest.fn(async () => 0), stuckCounts: jest.fn(async () => ({ failed: 0, stalled: 0 })) } as any);

    await svc.expireStaleOrders();

    expect(notifications.notifyOrderStatus).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'o1' }),
      'MATCHED_EXPIRED',
      false,
    );
  });

  it('one order failing to notify (expireStaleOrders) does NOT stop the rest of the batch', async () => {
    const orders = [
      { id: 'o-bad', tradeId: 'bad', status: 'MATCHED', userAddress: 'GBAD', lpWallet: 'GLPBAD', flow: 'TOP_UP' },
      { id: 'o-good', tradeId: 'good', status: 'MATCHED', userAddress: 'GGOOD', lpWallet: 'GLPGOOD', flow: 'TOP_UP' },
    ];
    const prisma = {
      order: {
        findMany: jest.fn().mockResolvedValue(orders),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      quote: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      walletLinkChallenge: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      consumedChallenge: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      indexedEvent: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      config: { findUnique: jest.fn().mockResolvedValue({ autoRefund: false }) },
    } as any;
    const stellar = { getTradeStatusStrict: jest.fn().mockResolvedValue(null), latestLedgerCloseTime: jest.fn(async () => new Date()) } as any;
    const refundSigner = { isConfigured: false, publicKey: null, submitRefund: jest.fn() } as any;
    const cfg = { escrowContractId: 'CESCROW' } as any;
    let call = 0;
    const notifications = {
      notifyOrderStatus: jest.fn(async () => {
        call += 1;
        if (call === 1) throw new Error('notify failed');
      }),
    } as any;
    const svc = new MaintenanceService(prisma, stellar, refundSigner, cfg, notifications, { raise: jest.fn(async () => ({ sent: [], cleared: [] })) } as any, { prune: jest.fn(async () => 0), stuckCounts: jest.fn(async () => ({ failed: 0, stalled: 0 })) } as any);

    await svc.expireStaleOrders();

    expect(prisma.order.updateMany).toHaveBeenCalledTimes(2);
    expect(notifications.notifyOrderStatus).toHaveBeenCalledTimes(2);
  });

  it('a CREATED/MATCHED/AWAITING_ONCHAIN expiry notifies with MATCHED_EXPIRED (L1/L2 fix)', async () => {
    const { svc, notifications } = make(null);
    await svc.expireStaleOrders();
    expect(notifications.notifyOrderStatus).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'o1' }),
      'MATCHED_EXPIRED',
      false,
    );
  });

  it('idempotent: a raced-away ACCEPTED order (updateMany count 0) is not notified', async () => {
    const acceptedOrder = {
      id: 'o1',
      tradeId: 'abc',
      status: 'MATCHED',
      userAddress: 'GUSER',
      lpWallet: 'GLP',
      flow: 'WITHDRAW',
    };
    const prisma = {
      order: {
        findMany: jest.fn().mockResolvedValue([acceptedOrder]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      quote: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      walletLinkChallenge: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      consumedChallenge: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      indexedEvent: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      config: { findUnique: jest.fn().mockResolvedValue({ autoRefund: false }) },
    } as any;
    const stellar = { getTradeStatusStrict: jest.fn().mockResolvedValue(null), latestLedgerCloseTime: jest.fn(async () => new Date()) } as any;
    const refundSigner = { isConfigured: false, publicKey: null, submitRefund: jest.fn() } as any;
    const cfg = { escrowContractId: 'CESCROW' } as any;
    const notifications = { notifyOrderStatus: jest.fn().mockResolvedValue(undefined) } as any;
    const svc = new MaintenanceService(prisma, stellar, refundSigner, cfg, notifications, { raise: jest.fn(async () => ({ sent: [], cleared: [] })) } as any, { prune: jest.fn(async () => 0), stuckCounts: jest.fn(async () => ({ failed: 0, stalled: 0 })) } as any);

    await svc.expireStaleOrders();
    expect(notifications.notifyOrderStatus).not.toHaveBeenCalled();
  });

  it('prunes quotes expired more than an hour ago', async () => {
    const { svc, prisma } = make();
    await svc.pruneOldQuotes();
    const arg = prisma.quote.deleteMany.mock.calls[0][0];
    expect(arg.where.expiresAt.lt).toBeInstanceOf(Date);
    expect(Date.now() - arg.where.expiresAt.lt.getTime()).toBeGreaterThanOrEqual(3_600_000 - 5000);
  });

  describe('the presence penalty — ADR 0053: an unanswered TOP_UP takes its provider offline', () => {
    const TOP_UP_ORDER = {
      id: 'o1',
      tradeId: 'abc',
      status: 'MATCHED',
      userAddress: 'GUSER',
      lpWallet: 'GLP',
      flow: 'TOP_UP',
      lpId: 'lp1',
      createdAt: new Date('2024-01-01T00:00:00.000Z'),
    };
    const WITHDRAW_ORDER = { ...TOP_UP_ORDER, flow: 'WITHDRAW' };
    const NO_LP_ORDER = { ...TOP_UP_ORDER, lpId: null };

    const REACHABLE_ABSENT_LP = { online: true, lastHeartbeatAt: null, email: null, alertEmail: 'lp1@example.com' };

    it('selects lpId on the expiry scan, so the presence penalty has something to flip', async () => {
      const { svc, prisma } = make(null, false, [TOP_UP_ORDER], { lp1: REACHABLE_ABSENT_LP });
      await svc.expireStaleOrders();
      expect(prisma.order.findMany.mock.calls[0][0].select.lpId).toBe(true);
    });

    it('selects createdAt on the expiry scan, so the presence penalty has a window to measure absence against', async () => {
      const { svc, prisma } = make(null, false, [TOP_UP_ORDER], { lp1: REACHABLE_ABSENT_LP });
      await svc.expireStaleOrders();
      expect(prisma.order.findMany.mock.calls[0][0].select.createdAt).toBe(true);
    });

    it('P1 — a TOP_UP expired pre-chain sets its ONLINE, unreached provider offline, and notifies WITH the penalty flag', async () => {
      const { svc, prisma, notifications, online } = make(null, false, [TOP_UP_ORDER], { lp1: REACHABLE_ABSENT_LP });
      await svc.expireStaleOrders();

      expect(prisma.order.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: { status: 'EXPIRED' } }),
      );
      expect(prisma.lp.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: 'lp1', online: true }),
          data: { online: false },
        }),
      );
      expect(online.get('lp1')).toBe(false);
      expect(notifications.notifyOrderStatus).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'o1' }),
        'MATCHED_EXPIRED',
        true,
      );
    });

    it('N1 — WITHDRAW is never penalised: the depositor, not the provider, is the one who failed to fund, so the ONLINE provider stays online', async () => {
      const { svc, prisma, notifications, online } = make(null, false, [WITHDRAW_ORDER], { lp1: REACHABLE_ABSENT_LP });
      await svc.expireStaleOrders();

      expect(prisma.lp.updateMany).not.toHaveBeenCalled();
      expect(online.get('lp1')).toBe(true);
      expect(notifications.notifyOrderStatus).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'o1' }),
        'MATCHED_EXPIRED',
        false,
      );
    });

    it('N2 — a mismatched on-chain trade still expires the order, but the provider DID act on chain, so it is never penalised', async () => {
      const mismatched = tradeFor(BINDABLE_ORDER, { usdcAmount: 1n });
      const { svc, prisma, notifications } = make(mismatched, false, [BINDABLE_ORDER], { lp1: REACHABLE_ABSENT_LP });
      await svc.expireStaleOrders();

      expect(prisma.order.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: { status: 'EXPIRED' } }),
      );
      expect(prisma.lp.updateMany).not.toHaveBeenCalled();
      expect(notifications.notifyOrderStatus).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'o1' }),
        'MATCHED_EXPIRED',
        false,
      );
    });

    it('N3 — an order with no matched provider writes no Lp row at all', async () => {
      const { svc, prisma, notifications } = make(null, false, [NO_LP_ORDER], {});
      await svc.expireStaleOrders();

      expect(prisma.lp.updateMany).not.toHaveBeenCalled();
      expect(notifications.notifyOrderStatus).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'o1' }),
        'MATCHED_EXPIRED',
        false,
      );
    });

    it('N4 — a chain read that throws leaves both the order AND its provider untouched (fail-closed)', async () => {
      const { svc, prisma, online } = make(null, true, [TOP_UP_ORDER], { lp1: REACHABLE_ABSENT_LP });
      await svc.expireStaleOrders();

      expect(prisma.order.updateMany).not.toHaveBeenCalled();
      expect(prisma.lp.updateMany).not.toHaveBeenCalled();
      expect(online.get('lp1')).toBe(true);
    });

    it('N5 — a provider already offline is not re-flipped, and the notification carries the non-penalty flag', async () => {
      const { svc, prisma, notifications, online, lpWrites } = make(null, false, [TOP_UP_ORDER], {
        lp1: { ...REACHABLE_ABSENT_LP, online: false },
      });
      await svc.expireStaleOrders();

      expect(prisma.lp.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: 'lp1', online: true }),
          data: { online: false },
        }),
      );
      expect(lpWrites).toHaveLength(0);
      expect(online.get('lp1')).toBe(false);
      expect(notifications.notifyOrderStatus).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'o1' }),
        'MATCHED_EXPIRED',
        false,
      );
    });

    it('A-spared — a provider whose newest heartbeat is later than the order it missed was present sometime in the window, and stays online', async () => {
      const heartbeatDuringWindow = new Date(TOP_UP_ORDER.createdAt.getTime() + 60_000);
      const { svc, notifications, online, lpWrites } = make(null, false, [TOP_UP_ORDER], {
        lp1: { online: true, lastHeartbeatAt: heartbeatDuringWindow, email: 'lp1@example.com' },
      });
      await svc.expireStaleOrders();

      expect(lpWrites).toHaveLength(0);
      expect(online.get('lp1')).toBe(true);
      expect(notifications.notifyOrderStatus).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'o1' }),
        'MATCHED_EXPIRED',
        false,
      );
    });

    it('A-fires — a provider whose newest heartbeat predates the order it missed showed no presence throughout the window, and is penalised', async () => {
      const heartbeatBeforeWindow = new Date(TOP_UP_ORDER.createdAt.getTime() - 60_000);
      const { svc, notifications, online, lpWrites } = make(null, false, [TOP_UP_ORDER], {
        lp1: { online: true, lastHeartbeatAt: heartbeatBeforeWindow, email: null, alertEmail: 'lp1@example.com' },
      });
      await svc.expireStaleOrders();

      expect(online.get('lp1')).toBe(false);
      expect(lpWrites).toEqual([{ id: 'lp1', data: { online: false } }]);
      expect(notifications.notifyOrderStatus).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'o1' }),
        'MATCHED_EXPIRED',
        true,
      );
    });

    it('A-null — a provider with no heartbeat ever recorded has shown no presence at all, and is penalised', async () => {
      const { svc, notifications, online, lpWrites } = make(null, false, [TOP_UP_ORDER], {
        lp1: { online: true, lastHeartbeatAt: null, email: null, alertEmail: 'lp1@example.com' },
      });
      await svc.expireStaleOrders();

      expect(online.get('lp1')).toBe(false);
      expect(lpWrites).toEqual([{ id: 'lp1', data: { online: false } }]);
      expect(notifications.notifyOrderStatus).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'o1' }),
        'MATCHED_EXPIRED',
        true,
      );
    });

    it('B-spared — a provider with no channel on file is never silenced, even though its heartbeat is stale', async () => {
      const heartbeatBeforeWindow = new Date(TOP_UP_ORDER.createdAt.getTime() - 60_000);
      const { svc, notifications, online, lpWrites } = make(null, false, [TOP_UP_ORDER], {
        lp1: { online: true, lastHeartbeatAt: heartbeatBeforeWindow, email: null },
      });
      await svc.expireStaleOrders();

      expect(lpWrites).toHaveLength(0);
      expect(online.get('lp1')).toBe(true);
      expect(notifications.notifyOrderStatus).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'o1' }),
        'MATCHED_EXPIRED',
        false,
      );
    });

    it('a raced-away TOP_UP order (order.updateMany count 0) never reaches the presence penalty, because this pass did not expire it', async () => {
      const { svc, prisma, notifications, lpWrites } = make(null, false, [TOP_UP_ORDER], { lp1: REACHABLE_ABSENT_LP });
      prisma.order.updateMany.mockResolvedValue({ count: 0 });

      await svc.expireStaleOrders();

      expect(prisma.lp.updateMany).not.toHaveBeenCalled();
      expect(lpWrites).toHaveLength(0);
      expect(notifications.notifyOrderStatus).not.toHaveBeenCalled();
    });

    describe('ADR 0054, narrowed — conjunct B is Lp.alertEmail alone; a provider\'s Person.email cannot spare them the sanction', () => {
      async function expectNoSilentFailure(run: () => Promise<void>) {
        const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
        try {
          await run();
          expect(warn).not.toHaveBeenCalledWith(expect.stringMatching(/presence penalty failed/));
        } finally {
          warn.mockRestore();
        }
      }

      it('1 — fires for a provider reachable only by alertEmail, Person.email NULL', async () => {
        await expectNoSilentFailure(async () => {
          const { svc, notifications, online, lpWrites } = make(null, false, [TOP_UP_ORDER], {
            lp1: { online: true, lastHeartbeatAt: null, email: null, alertEmail: 'ops@example.com' },
          });
          await svc.expireStaleOrders();

          expect(online.get('lp1')).toBe(false);
          expect(lpWrites).toEqual([{ id: 'lp1', data: { online: false } }]);
          expect(notifications.notifyOrderStatus).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'o1' }),
            'MATCHED_EXPIRED',
            true,
          );
        });
      });

      it('2 — does NOT fire for a provider reachable only by Person.email, alertEmail NULL: a person\'s identity email is not the provider\'s operational address, and it can be erased by a right the anchor must honour', async () => {
        await expectNoSilentFailure(async () => {
          const { svc, notifications, online, lpWrites } = make(null, false, [TOP_UP_ORDER], {
            lp1: { online: true, lastHeartbeatAt: null, email: 'lp1@example.com', alertEmail: null },
          });
          await svc.expireStaleOrders();

          expect(lpWrites).toHaveLength(0);
          expect(online.get('lp1')).toBe(true);
          expect(notifications.notifyOrderStatus).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'o1' }),
            'MATCHED_EXPIRED',
            false,
          );
        });
      });

      it('3 — does not fire for a provider with neither alertEmail nor Person.email on file', async () => {
        await expectNoSilentFailure(async () => {
          const { svc, notifications, online, lpWrites } = make(null, false, [TOP_UP_ORDER], {
            lp1: { online: true, lastHeartbeatAt: null, email: null, alertEmail: null },
          });
          await svc.expireStaleOrders();

          expect(lpWrites).toHaveLength(0);
          expect(online.get('lp1')).toBe(true);
          expect(notifications.notifyOrderStatus).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'o1' }),
            'MATCHED_EXPIRED',
            false,
          );
        });
      });

      it('4 THE TRAP — a fresh heartbeat spares a provider reachable only via alertEmail; a second OR silently replacing the heartbeat OR would fire here', async () => {
        await expectNoSilentFailure(async () => {
          const heartbeatDuringWindow = new Date(TOP_UP_ORDER.createdAt.getTime() + 60_000);
          const { svc, notifications, online, lpWrites } = make(null, false, [TOP_UP_ORDER], {
            lp1: { online: true, lastHeartbeatAt: heartbeatDuringWindow, email: null, alertEmail: 'ops@example.com' },
          });
          await svc.expireStaleOrders();

          expect(lpWrites).toHaveLength(0);
          expect(online.get('lp1')).toBe(true);
          expect(notifications.notifyOrderStatus).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'o1' }),
            'MATCHED_EXPIRED',
            false,
          );
        });
      });

      it('5 — a provider already offline stays offline and unre-notified even when reachable only via alertEmail', async () => {
        await expectNoSilentFailure(async () => {
          const { svc, notifications, online, lpWrites } = make(null, false, [TOP_UP_ORDER], {
            lp1: { online: false, lastHeartbeatAt: null, email: null, alertEmail: 'ops@example.com' },
          });
          await svc.expireStaleOrders();

          expect(lpWrites).toHaveLength(0);
          expect(online.get('lp1')).toBe(false);
          expect(notifications.notifyOrderStatus).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'o1' }),
            'MATCHED_EXPIRED',
            false,
          );
        });
      });
    });
  });
});

describe('MaintenanceService.autoRefundExpired', () => {
  function makeOrders(rows: { id: string; tradeId: string }[] = [{ id: 'o1', tradeId: 'trade1' }]) {
    return {
      findMany: jest.fn().mockResolvedValue(rows),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),

      findUnique: jest.fn(({ where }: any) =>
        Promise.resolve({
          id: where.id,
          tradeId: rows.find((r) => r.id === where.id)?.tradeId ?? 'unknown',
          userAddress: 'GUSER',
          lpWallet: 'GLP',
          flow: 'TOP_UP',
        }),
      ),
    };
  }

  function make(opts: {
    autoRefund?: boolean;
    signerConfigured?: boolean;
    onChainStatus?: string | null;
    onChainThrows?: boolean;
    submitRefundResult?: { status: string; hash: string };
    submitRefundThrows?: boolean;
    orders?: { id: string; tradeId: string }[];
  } = {}) {
    const {
      autoRefund = true,
      signerConfigured = true,
      onChainStatus = 'FUNDED',
      onChainThrows = false,
      submitRefundResult = { status: 'SUCCESS', hash: 'deadbeef' },
      submitRefundThrows = false,
      orders = [{ id: 'o1', tradeId: 'trade1' }],
    } = opts;

    const orderTable = makeOrders(orders);
    const prisma = {
      order: orderTable,
      quote: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      walletLinkChallenge: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      consumedChallenge: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      indexedEvent: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      config: { findUnique: jest.fn().mockResolvedValue({ autoRefund }) },
    } as any;

    const stellar = {
      latestLedgerCloseTime: jest.fn(async () => new Date()),
      getTradeStatusStrict: jest.fn(async () => {
        if (onChainThrows) throw new Error('rpc down');
        return onChainStatus ? { status: onChainStatus } : null;
      }),
    } as any;

    const refundSigner = {
      isConfigured: signerConfigured,
      publicKey: signerConfigured ? 'GSIGNERPUBKEY' : null,
      submitRefund: jest.fn(async () => {
        if (submitRefundThrows) throw new Error('submit failed');
        return submitRefundResult;
      }),
    } as any;

    const cfg = { escrowContractId: 'CESCROW' } as any;
    const notifications = { notifyOrderStatus: jest.fn().mockResolvedValue(undefined) } as any;

    return {
      svc: new MaintenanceService(prisma, stellar, refundSigner, cfg, notifications, { raise: jest.fn(async () => ({ sent: [], cleared: [] })) } as any, { prune: jest.fn(async () => 0), stuckCounts: jest.fn(async () => ({ failed: 0, stalled: 0 })) } as any),
      prisma,
      stellar,
      refundSigner,
      cfg,
      orderTable,
      notifications,
    };
  }

  it('records that the refund settled the trade, so the bond it returns stops being counted', async () => {
    const { svc, prisma, stellar } = make();
    (stellar.getTradeStatusStrict as jest.Mock)
      .mockResolvedValueOnce({ status: 'FUNDED' })
      .mockResolvedValueOnce({
        status: 'REFUNDED',
        settledAt: 1_800_000_000,
        postSettleDeadline: 1_800_086_400n,
      });

    await svc.autoRefundExpired();

    expect(prisma.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'REFUNDED',
          settledAt: new Date(1_800_000_000 * 1000),
          postSettleDeadline: 1_800_086_400n,
        }),
      }),
    );
  });

  it('still stamps a settlement time when the chain cannot be read back after the refund', async () => {
    const { svc, prisma, stellar } = make();
    (stellar.getTradeStatusStrict as jest.Mock)
      .mockResolvedValueOnce({ status: 'FUNDED' })
      .mockRejectedValueOnce(new Error('rpc down'));

    await svc.autoRefundExpired();

    const data = (prisma.order.updateMany as jest.Mock).mock.calls[0][0].data;
    expect(data.status).toBe('REFUNDED');
    expect(data.settledAt).toBeInstanceOf(Date);
  });

  it('does nothing when Config.autoRefund is false', async () => {
    const { svc, prisma, refundSigner } = make({ autoRefund: false });
    await svc.autoRefundExpired();
    expect(prisma.order.findMany).not.toHaveBeenCalled();
    expect(refundSigner.submitRefund).not.toHaveBeenCalled();
  });

  it('skips and warns ONCE per boot when the signer is not configured', async () => {
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { svc, prisma } = make({ signerConfigured: false });

    await svc.autoRefundExpired();
    await svc.autoRefundExpired();

    expect(prisma.order.findMany).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });

  it('never asks the chain to refund before the escrow will accept it', async () => {
    const { svc, prisma } = make();
    await svc.autoRefundExpired();
    const arg = prisma.order.findMany.mock.calls[0][0];
    expect(arg.where.status).toBe('FUNDED');
    expect(arg.where.payDeadline).toBeUndefined();
    const nowSecs = BigInt(Math.floor(Date.now() / 1000));
    const [byConfirm, byGrace] = arg.where.OR;
    expect(byConfirm.confirmDeadline.lt).toBeGreaterThan(nowSecs - 5n);
    expect(byConfirm.confirmDeadline.lt).toBeLessThanOrEqual(nowSecs);
    expect(byGrace.flow).toBe('TOP_UP');
    expect(byGrace.payDeadline.lt).toBe(byConfirm.confirmDeadline.lt - 3600n);
    expect(arg.take).toBe(20);
  });

  it('skips an order whose on-chain status is no longer FUNDED (already advanced elsewhere)', async () => {
    const { svc, refundSigner, orderTable } = make({ onChainStatus: 'FIAT_PAID' });
    await svc.autoRefundExpired();
    expect(refundSigner.submitRefund).not.toHaveBeenCalled();
    expect(orderTable.updateMany).not.toHaveBeenCalled();
  });

  it('fail-closed: skips an order when the strict on-chain read errors', async () => {
    const { svc, refundSigner, orderTable } = make({ onChainThrows: true });
    await svc.autoRefundExpired();
    expect(refundSigner.submitRefund).not.toHaveBeenCalled();
    expect(orderTable.updateMany).not.toHaveBeenCalled();
  });

  it('delegates to RefundSignerService.submitRefund(contractId, tradeId) and advances the order to REFUNDED on success', async () => {
    const { svc, refundSigner, orderTable } = make();
    await svc.autoRefundExpired();

    expect(refundSigner.submitRefund).toHaveBeenCalledWith('CESCROW', 'trade1');
    expect(refundSigner.submitRefund).toHaveBeenCalledTimes(1);
    expect(orderTable.updateMany).toHaveBeenCalledWith({
      where: { id: 'o1', status: 'FUNDED' },
      data: expect.objectContaining({ status: 'REFUNDED', settledStatus: 'REFUNDED' }),
    });
  });

  it('records the direction the order settled in, so a later verdict does not have to ask the chain what it already knows', async () => {
    const { svc, orderTable } = make();
    await svc.autoRefundExpired();

    const written = (orderTable.updateMany as jest.Mock).mock.calls[0][0].data;
    expect(written.settledStatus).toBe(written.status);
  });

  describe('M1 fix: notify on auto-refund', () => {
    it('a successful auto-refund reloads the fresh order and calls notifyOrderStatus(order, REFUNDED) exactly once', async () => {
      const { svc, orderTable, notifications } = make();
      await svc.autoRefundExpired();

      expect(orderTable.findUnique).toHaveBeenCalledWith({ where: { id: 'o1' } });
      expect(notifications.notifyOrderStatus).toHaveBeenCalledTimes(1);
      expect(notifications.notifyOrderStatus).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'o1', userAddress: 'GUSER', lpWallet: 'GLP' }),
        'REFUNDED',
      );
    });

    it('a skipped order (on-chain no longer FUNDED) does NOT notify', async () => {
      const { svc, notifications } = make({ onChainStatus: 'FIAT_PAID' });
      await svc.autoRefundExpired();
      expect(notifications.notifyOrderStatus).not.toHaveBeenCalled();
    });

    it('a failed refund (submitRefund throws) does NOT notify', async () => {
      const { svc, notifications } = make({ submitRefundThrows: true });
      await svc.autoRefundExpired();
      expect(notifications.notifyOrderStatus).not.toHaveBeenCalled();
    });

    it('a non-SUCCESS submitRefund result does NOT notify', async () => {
      const { svc, notifications } = make({ submitRefundResult: { status: 'FAILED', hash: 'x' } });
      await svc.autoRefundExpired();
      expect(notifications.notifyOrderStatus).not.toHaveBeenCalled();
    });

    it('a raced-away advance (updateMany count 0, refunded elsewhere first) does NOT notify', async () => {
      const { svc, orderTable, notifications } = make();
      orderTable.updateMany.mockResolvedValue({ count: 0 });
      await svc.autoRefundExpired();
      expect(orderTable.findUnique).not.toHaveBeenCalled();
      expect(notifications.notifyOrderStatus).not.toHaveBeenCalled();
    });

    it('a notify failure is isolated (try/catch) — never breaks the refund it just completed, or the rest of the batch', async () => {
      const orders = [
        { id: 'o1', tradeId: 'trade1' },
        { id: 'o2', tradeId: 'trade2' },
      ];
      const orderTable = makeOrders(orders);
      orderTable.findUnique = jest.fn().mockRejectedValue(new Error('reload failed'));
      const prisma = {
        order: orderTable,
        config: { findUnique: jest.fn().mockResolvedValue({ autoRefund: true }) },
      } as any;
      const stellar = { getTradeStatusStrict: jest.fn().mockResolvedValue({ status: 'FUNDED' }) } as any;
      const refundSigner = {
        isConfigured: true,
        publicKey: 'GSIGNERPUBKEY',
        submitRefund: jest.fn().mockResolvedValue({ status: 'SUCCESS', hash: 'h' }),
      } as any;
      const cfg = { escrowContractId: 'CESCROW' } as any;
      const notifications = { notifyOrderStatus: jest.fn() } as any;
      const svc = new MaintenanceService(prisma, stellar, refundSigner, cfg, notifications, { raise: jest.fn(async () => ({ sent: [], cleared: [] })) } as any, { prune: jest.fn(async () => 0), stuckCounts: jest.fn(async () => ({ failed: 0, stalled: 0 })) } as any);

      await svc.autoRefundExpired();

      expect(refundSigner.submitRefund).toHaveBeenCalledTimes(2);
      expect(orderTable.updateMany).toHaveBeenCalledTimes(2);
      expect(notifications.notifyOrderStatus).not.toHaveBeenCalled();
    });
  });

  it('does NOT advance the order when submitRefund resolves to a non-SUCCESS status', async () => {
    const { svc, orderTable } = make({ submitRefundResult: { status: 'FAILED', hash: 'x' } });
    await svc.autoRefundExpired();
    expect(orderTable.updateMany).not.toHaveBeenCalled();
  });

  it('one order failing (submitRefund throws) does NOT stop the rest of the batch', async () => {
    const orders = [
      { id: 'o-bad', tradeId: 'trade-bad' },
      { id: 'o-good', tradeId: 'trade-good' },
    ];
    const orderTable = makeOrders(orders);
    const prisma = {
      order: orderTable,
      config: { findUnique: jest.fn().mockResolvedValue({ autoRefund: true }) },
    } as any;
    const stellar = {
      getTradeStatusStrict: jest.fn().mockResolvedValue({ status: 'FUNDED' }),
    } as any;
    let call = 0;
    const refundSigner = {
      isConfigured: true,
      publicKey: 'GSIGNERPUBKEY',
      submitRefund: jest.fn(async () => {
        call += 1;
        if (call === 1) throw new Error('submit failed for o-bad');
        return { status: 'SUCCESS', hash: 'good-hash' };
      }),
    } as any;
    const cfg = { escrowContractId: 'CESCROW' } as any;
    const notifications = { notifyOrderStatus: jest.fn().mockResolvedValue(undefined) } as any;
    const svc = new MaintenanceService(prisma, stellar, refundSigner, cfg, notifications, { raise: jest.fn(async () => ({ sent: [], cleared: [] })) } as any, { prune: jest.fn(async () => 0), stuckCounts: jest.fn(async () => ({ failed: 0, stalled: 0 })) } as any);

    await svc.autoRefundExpired();

    expect(refundSigner.submitRefund).toHaveBeenCalledTimes(2);
    expect(orderTable.updateMany).toHaveBeenCalledTimes(1);
    expect(orderTable.updateMany).toHaveBeenCalledWith({
      where: { id: 'o-good', status: 'FUNDED' },
      data: expect.objectContaining({ status: 'REFUNDED' }),
    });

    expect(notifications.notifyOrderStatus).toHaveBeenCalledTimes(1);
    expect(notifications.notifyOrderStatus).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'o-good' }),
      'REFUNDED',
    );
  });

  it('sweeps expired wallet-link challenges on the same hourly pass', async () => {
    const { svc, prisma } = make();

    await svc.pruneOldQuotes();

    const arg = prisma.walletLinkChallenge.deleteMany.mock.calls[0][0];
    expect(arg.where.expiresAt.lt).toBeInstanceOf(Date);
    expect(arg.where.expiresAt.lt.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it('sweeps spent SEP-10 challenges on the same hourly pass', async () => {
    const { svc, prisma } = make();

    await svc.pruneOldQuotes();

    const arg = prisma.consumedChallenge.deleteMany.mock.calls[0][0];
    expect(arg.where.expiresAt.lt).toBeInstanceOf(Date);
  });

  it('keeps indexed chain events for longer than a cold start can reach back, so the ledger is never pruned out from under a replay', () => {
    expect(INDEXED_EVENT_RETENTION_MS).toBeGreaterThan(LOOKBACK_LEDGERS * LEDGER_SECONDS * 1000);
  });

  it('sweeps indexed chain events past the replay window, so the ledger that makes a verdict idempotent cannot grow without bound', async () => {
    const { svc, prisma } = make();

    await svc.pruneOldQuotes();

    const arg = prisma.indexedEvent.deleteMany.mock.calls[0][0];
    const cutoff = arg.where.createdAt.lt as Date;
    expect(cutoff).toBeInstanceOf(Date);
    const ageDays = (Date.now() - cutoff.getTime()) / 86_400_000;
    expect(ageDays).toBeGreaterThan(6.9);
    expect(ageDays).toBeLessThan(7.1);
  });
});

describe('the escrow config drift tick tells a human when the row and the contract disagree, because every funding then reverts and boot no longer refuses', () => {
  function drift(row: any, stellar: Record<string, any> = {}) {
    const raise = jest.fn(async () => ({ sent: [], cleared: [] }));
    const prisma = { config: { findUnique: jest.fn(async () => row) } } as any;
    const st = { readEscrowPlatformDefaults: jest.fn(async () => ({ platformFeeBps: 30, platformWallet: 'GPLATFORM' })), ...stellar } as any;
    const svc = new MaintenanceService(prisma, st, { isConfigured: false } as any, { escrowContractId: 'CESCROW' } as any, { notifyOrderStatus: jest.fn() } as any, { raise } as any, { prune: jest.fn(async () => 0), stuckCounts: jest.fn(async () => ({ failed: 0, stalled: 0 })) } as any);
    return { svc, raise, st };
  }

  it('clears when the row matches the contract', async () => {
    const { svc, raise, st } = drift({ platformFeeBps: 30, platformWallet: 'GPLATFORM' });
    await svc.alertOnEscrowConfigDrift();
    expect(raise).toHaveBeenCalledWith(['escrow_config_drift'], [], expect.any(Set));
    expect((raise.mock.calls[0] as any[])[2].size).toBe(0);
    expect(st.readEscrowPlatformDefaults).toHaveBeenCalledWith('CESCROW');
  });

  it('raises an urgent alert naming both values when the fee differs', async () => {
    const { svc, raise } = drift({ platformFeeBps: 40, platformWallet: 'GPLATFORM' });
    await svc.alertOnEscrowConfigDrift();
    const found = (raise.mock.calls[0] as any[])[1];
    expect(found).toHaveLength(1);
    expect(found[0].urgency).toBe('urgent');
    expect(found[0].text).toMatch(/platformFeeBps \(40\)/);
    expect(found[0].text).toMatch(/default_platform_fee_bps \(30\)/);
  });

  it('raises when the wallet differs', async () => {
    const { svc, raise } = drift({ platformFeeBps: 30, platformWallet: 'GOTHER' });
    await svc.alertOnEscrowConfigDrift();
    const found = (raise.mock.calls[0] as any[])[1];
    expect(found.map((a: any) => a.key)).toEqual(['escrow_config_drift:platformWallet']);
    expect(found[0].text).toMatch(/platformWallet \(GOTHER\) differs from the escrow contract default_platform_wallet \(GPLATFORM\)/);
  });

  it('a contract wallet on chain is named as a divergence the admin API cannot cure, so nobody is told to patch a row that will be refused', async () => {
    const { svc, raise } = drift({ platformFeeBps: 30, platformWallet: 'GPLATFORM' }, { readEscrowPlatformDefaults: jest.fn(async () => ({ platformFeeBps: 30, platformWallet: 'CCONTRACT' })) });
    await svc.alertOnEscrowConfigDrift();
    const found = (raise.mock.calls[0] as any[])[1];
    expect(found.map((a: any) => a.key)).toEqual(['escrow_config_drift:platformWallet']);
    expect(found[0].text).toMatch(/cannot be patched to match/);
    expect(found[0].text).not.toMatch(/until the row is patched/);
  });

  it('pages when the contract cannot be read, because this tick is the only check left now that boot no longer refuses, and marks the family incomplete so nothing clears', async () => {
    const { svc, raise } = drift({ platformFeeBps: 30, platformWallet: 'GPLATFORM' }, { readEscrowPlatformDefaults: jest.fn(async () => { throw new Error('rpc down'); }) });
    await svc.alertOnEscrowConfigDrift();
    const found = (raise.mock.calls[0] as any[])[1];
    const incomplete = (raise.mock.calls[0] as any[])[2] as Set<string>;
    expect(incomplete.has('escrow_config_drift')).toBe(true);
    expect(found.map((a: any) => a.key)).toEqual(['escrow_config_drift:unreadable']);
    expect(found[0].urgency).toBe('urgent');
    expect(found[0].text).not.toMatch(/rpc down/);
    expect(found[0].text).toMatch(/the contract could not be read$/);
  });

  it('names the database when the Config read is what failed, and keeps the real error in the local log only', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { svc, raise, st } = drift(null);
    (svc as any).prisma = { config: { findUnique: jest.fn(async () => { throw new Error('Can not reach database server'); }) } };
    await svc.alertOnEscrowConfigDrift();
    const logged = warn.mock.calls.map((c) => String(c[0])).join('\n');
    warn.mockRestore();
    const text = (raise.mock.calls[0] as any[])[1][0].text;
    expect(text).toMatch(/the database could not be read$/);
    expect(text).not.toMatch(/Can not reach/);
    expect(logged).toContain('Can not reach database server');
    expect(st.readEscrowPlatformDefaults).not.toHaveBeenCalled();
  });

  it('keeps what the failure said out of the alert, because it leaves the host', async () => {
    const SEED = `S${'B'.repeat(55)}`;
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { svc, raise } = drift({ platformFeeBps: 30, platformWallet: 'GPLATFORM' }, { readEscrowPlatformDefaults: jest.fn(async () => { throw new Error(`Unsupported address type: ${SEED} and ${SEED.toLowerCase()}`); }) });
    await svc.alertOnEscrowConfigDrift();
    const logged = warn.mock.calls.map((c) => String(c[0])).join('\n');
    warn.mockRestore();
    const text = (raise.mock.calls[0] as any[])[1][0].text;
    expect(text).not.toContain(SEED);
    expect(logged).not.toContain(SEED);
    expect(logged.toLowerCase()).not.toContain(SEED.toLowerCase());
    expect(logged).toContain('Unsupported address type');
    expect(text).not.toBe('');
    expect(logged).toContain('alertOnEscrowConfigDrift');
  });

  it('a missing Config row is blindness, not agreement: it pages and clears nothing', async () => {
    const { svc, raise, st } = drift(null);
    await svc.alertOnEscrowConfigDrift();
    const found = (raise.mock.calls[0] as any[])[1];
    const incomplete = (raise.mock.calls[0] as any[])[2] as Set<string>;
    expect(incomplete.has('escrow_config_drift')).toBe(true);
    expect(found.map((a: any) => a.key)).toEqual(['escrow_config_drift:unreadable']);
    expect(found[0].text).toMatch(/Config row is missing/);
    expect(st.readEscrowPlatformDefaults).not.toHaveBeenCalled();
  });
});
