import { BadRequestException, ConflictException } from '@nestjs/common';
import { OrderService } from './order.service';
import { LP_CAPACITY_LOCK_NAMESPACE } from './lp-exposure';
import { providerIdentity } from '../matching/matching.service';
import { orderStatusFor, orderTxFor, verifiedCustomerStub } from './test-helpers';
import {
  LP_CAPACITY_LOST_SENTENCE,
  NO_PROVIDER_SENTENCE,
  interactiveSentenceOf,
} from '../sep24/interactive-sentence';

describe('OrderService.createFromQuote — advisory-lock transaction wiring (SECURITY MEDIUM fix wave)', () => {
  const USER = 'GUSER';
  const LP = 'GLP';
  const PLATFORM = 'GPLATFORM';

  function makeQuote(overrides: Record<string, any> = {}) {
    return {
      id: 'q1',
      userAddress: USER,
      flow: 'TOP_UP',
      rail: 'BANK',
      usdcAmount: 100_000_000n,
      fiatAmount: 1_600_000n,
      fiatCurrency: 'IDR',
      rateSnapshot: '16000',
      platformFeeBps: 30,
      lpFeeBps: 120,
      usedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      ...overrides,
    };
  }

  function makeConfigRow() {
    return {
      id: 1,
      paused: false,
      minOrder: 1n,
      maxOrder: 10_000_000_000n,
      platformWallet: PLATFORM,
      payWindowSecs: 1800,
      confirmWindowSecs: 1800,
      disputeWindowSecs: 1800,
    };
  }

  function makeSvc(opts: {
    quoteOverrides?: Record<string, any>;
    usedInsideTx?: bigint;
    limitBase?: bigint;
    quoteConsumeCount?: number;
    providerStillMatchable?: boolean;
    kycRequireAml?: boolean;
    activeMethodIds?: string[];
    methodNowReads?: { details: string; rail: string; label?: string };
  } = {}) {
    const quote = makeQuote(opts.quoteOverrides);
    const limitBase = opts.limitBase ?? 1_000_000_000n;

    const txQuote = { updateMany: jest.fn().mockResolvedValue({ count: opts.quoteConsumeCount ?? 1 }) };
    const txOrder = {
      create: jest.fn().mockImplementation(({ data }: any) =>
        Promise.resolve({
          id: 'ord-1',
          status: data.status,
          payDeadline: BigInt(0),
          confirmDeadline: BigInt(0),
          disputeDeadline: BigInt(0),
          expiresAt: new Date(),
          createdAt: new Date(),
          ...data,
        }),
      ),
    };
    const txExecuteRaw = jest.fn().mockResolvedValue(0);

    const txQueryRaw = jest.fn().mockResolvedValue([{ total: '0' }]);
    const txLp = {
      count: jest.fn(async ({ where }: any) => {
        if (opts.providerStillMatchable === false) return 0;
        const wanted = where?.paymentMethods?.some?.id;
        const some = where?.paymentMethods?.some;
        if (opts.methodNowReads && some) {
          const row: Record<string, unknown> = { id: 'pm1', active: true, label: 'BCA main', ...opts.methodNowReads };
          return Object.entries(some).every(([k, v]) => row[k] === v) ? 1 : 0;
        }
        if (opts.activeMethodIds && wanted !== undefined) return opts.activeMethodIds.includes(wanted) ? 1 : 0;
        return 1;
      }),
    };
    const tx = { quote: txQuote, order: txOrder, lp: txLp, $executeRaw: txExecuteRaw, $queryRaw: txQueryRaw,
      kycVerification: verifiedCustomerStub() };

    const transactionSpy = jest.fn((cb: (tx: any) => unknown) => cb(tx));

    const prisma = {
      kycVerification: verifiedCustomerStub(),
      quote: {
        findUnique: jest.fn().mockResolvedValue(quote),

        updateMany: jest.fn().mockRejectedValue(new Error('quote.updateMany called OUTSIDE the transaction')),
      },
      order: {
        create: jest.fn().mockRejectedValue(new Error('order.create called OUTSIDE the transaction')),
      },
      config: { upsert: jest.fn().mockResolvedValue(makeConfigRow()) },
      $transaction: transactionSpy,

      $executeRaw: jest.fn().mockRejectedValue(new Error('$executeRaw called OUTSIDE the transaction')),
    } as any;

    const usedInsideTx = opts.usedInsideTx ?? 0n;
    const userReputation = {
      personIdFor: jest.fn().mockResolvedValue('person-test'),
      getReputation: jest.fn().mockResolvedValue({ tier: 'BRONZE', completedTrades: 0, disputesLost: 0, completionRate: null }),
      dailyLimitBaseUnits: jest.fn().mockReturnValue(limitBase),

      used24hBaseUnits: jest.fn((_addr: string, client?: any) =>
        Promise.resolve(client === tx ? usedInsideTx : 0n),
      ),
    } as any;

    const stellar = { getStakeInfo: jest.fn().mockResolvedValue({ staked: '1000000000000', unbonding: '0', unbond_available_at: 0, min_stake: '1', eligible: true }),  hasUsdcTrustline: jest.fn().mockResolvedValue(true) } as any;
    const matching = {
      pickLp: jest.fn().mockResolvedValue({ staked: 1000000000000n, id: 'lp1', stellarAddress: LP, paymentMethodId: 'pm1', details: 'BCA 123', label: 'BCA main' }),
    } as any;
    const cfg = { platformWallet: PLATFORM, kycRequireAml: opts.kycRequireAml } as any;
    const markets = { getEnabled: jest.fn().mockResolvedValue({ code: 'IDR', enabled: true }) } as any;
    const notifications = { notifyOrderStatus: jest.fn().mockResolvedValue(undefined) } as any;
    const storage = {} as any;

    const svc = new OrderService(prisma, stellar, matching, cfg, markets, notifications, storage, userReputation, orderStatusFor(prisma, stellar, cfg), orderTxFor(prisma, stellar, cfg));
    return { svc, prisma, tx, txLp, txQuote, txOrder, txExecuteRaw, transactionSpy, userReputation };
  }

  it('TOP_UP/WITHDRAW path: wraps the critical section in prisma.$transaction exactly once', async () => {
    const { svc, transactionSpy } = makeSvc();
    await svc.createFromQuote(USER, 'q1', 'bank details');
    expect(transactionSpy).toHaveBeenCalledTimes(1);
  });

  it('takes a per-user Postgres advisory xact lock via tx.$executeRaw(pg_advisory_xact_lock(hashtext(...)))', async () => {
    const { svc, txExecuteRaw } = makeSvc();
    await svc.createFromQuote(USER, 'q1', 'bank details');

    expect(txExecuteRaw).toHaveBeenCalledTimes(2);
    const [strings, ...values] = txExecuteRaw.mock.calls[0];
    const sql = strings.join('?');
    expect(sql).toContain('pg_advisory_xact_lock');
    expect(sql).toContain('hashtext');
    expect(values).toContain('person-test');
    expect(values).not.toContain(USER);
  });

  it('locks the person before the provider, so two callers can never take them in opposite orders', async () => {
    const { svc, txExecuteRaw } = makeSvc();
    await svc.createFromQuote(USER, 'q1', 'bank details');

    const keysInOrder = txExecuteRaw.mock.calls.map((call: any[]) => call.slice(1).flat());
    expect(keysInOrder).toEqual([['person-test'], [LP_CAPACITY_LOCK_NAMESPACE, 'lp1']]);
  });

  it('refuses the match when the provider is already committed up to its bond', async () => {
    const { svc, tx } = makeSvc();
    (tx.$queryRaw as jest.Mock).mockResolvedValue([{ total: '999999999999999' }]);

    await expect(svc.createFromQuote(USER, 'q1', 'bank details')).rejects.toThrow(
      'no eligible LP available',
    );
  });

  it.each([true, false])('re-reads the picked provider with the identity rule for kycRequireAml=%s, exactly', async (requireAml) => {
    const { svc, txLp } = makeSvc({ kycRequireAml: requireAml });
    await svc.createFromQuote(USER, 'q1', 'bank details');
    expect(txLp.count).toHaveBeenCalledTimes(1);
    expect(txLp.count).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: 'lp1',
        status: 'APPROVED',
        online: true,
        lastHeartbeatAt: { gt: expect.any(Date) },
        person: providerIdentity(requireAml),
      }),
    });
  });

  it('re-reads the very payment method that was picked, so a provider that switched it off while keeping another on gets no order', async () => {
    const { svc, txLp, txQuote, txOrder } = makeSvc({ activeMethodIds: ['pm2'] });
    await expect(svc.createFromQuote(USER, 'q1', 'bank details')).rejects.toThrow(
      'the matched provider is no longer available',
    );
    expect(txLp.count).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: 'lp1',
        paymentMethods: { some: { id: 'pm1', active: true, details: 'BCA 123', rail: 'BANK', label: 'BCA main' } },
      }),
    });
    expect(txQuote.updateMany).not.toHaveBeenCalled();
    expect(txOrder.create).not.toHaveBeenCalled();
  });

  it('refuses when the provider changed the account details of the picked method between the match and the write', async () => {
    const { svc, txQuote, txOrder } = makeSvc({ methodNowReads: { details: 'BCA 999', rail: 'BANK' } });
    await expect(svc.createFromQuote(USER, 'q1', 'bank details')).rejects.toThrow(
      'the matched provider is no longer available',
    );
    expect(txQuote.updateMany).not.toHaveBeenCalled();
    expect(txOrder.create).not.toHaveBeenCalled();
  });

  it('refuses when the provider renamed the picked method, because the label is copied to the order and shown to the customer', async () => {
    const { svc, txOrder } = makeSvc({ methodNowReads: { details: 'BCA 123', rail: 'BANK', label: 'BCA other' } });
    await expect(svc.createFromQuote(USER, 'q1', 'bank details')).rejects.toThrow(
      'the matched provider is no longer available',
    );
    expect(txOrder.create).not.toHaveBeenCalled();
  });

  it('refuses when the picked method now sits on another rail', async () => {
    const { svc, txOrder } = makeSvc({ methodNowReads: { details: 'BCA 123', rail: 'QRIS' } });
    await expect(svc.createFromQuote(USER, 'q1', 'bank details')).rejects.toThrow(
      'the matched provider is no longer available',
    );
    expect(txOrder.create).not.toHaveBeenCalled();
  });

  it('still opens the order when the picked payment method is the active one', async () => {
    const { svc, txOrder } = makeSvc({ activeMethodIds: ['pm1', 'pm2'] });
    await svc.createFromQuote(USER, 'q1', 'bank details');
    expect(txOrder.create).toHaveBeenCalledTimes(1);
  });

  it('re-reads after the provider capacity lock is taken, so a writer that waits on that lock is seen', async () => {
    const { svc, txLp, txExecuteRaw } = makeSvc();
    await svc.createFromQuote(USER, 'q1', 'bank details');
    expect(txExecuteRaw).toHaveBeenCalledTimes(2);
    expect(txLp.count.mock.invocationCallOrder[0]).toBeGreaterThan(txExecuteRaw.mock.invocationCallOrder[1]);
  });

  it('refuses the order, consumes no quote and writes no order when the picked provider no longer matches, and says nothing about capacity', async () => {
    const { svc, txQuote, txOrder } = makeSvc({ providerStillMatchable: false });

    expect.assertions(5);
    try {
      await svc.createFromQuote(USER, 'q1', 'bank details');
    } catch (e) {
      expect((e as Error).message).toBe('the matched provider is no longer available');
      expect(interactiveSentenceOf(e)).toBe(NO_PROVIDER_SENTENCE);
      expect(interactiveSentenceOf(e)).not.toBe(LP_CAPACITY_LOST_SENTENCE);
    }
    expect(txQuote.updateMany).not.toHaveBeenCalled();
    expect(txOrder.create).not.toHaveBeenCalled();
  });

  it('hands the lost-capacity refusal the sentence that blames the lost headroom, not the matcher\'s global-absence sentence', async () => {
    const { svc, tx } = makeSvc();
    (tx.$queryRaw as jest.Mock).mockResolvedValue([{ total: '999999999999999' }]);

    expect.assertions(2);
    try {
      await svc.createFromQuote(USER, 'q1', 'bank details');
    } catch (e) {
      expect(interactiveSentenceOf(e)).toBe(LP_CAPACITY_LOST_SENTENCE);
      expect(interactiveSentenceOf(e)).not.toBe(NO_PROVIDER_SENTENCE);
    }
  });

  it('never takes the advisory lock (or touches quote/order) on the OUTSIDE-of-tx prisma client', async () => {
    const { svc, prisma } = makeSvc();
    await svc.createFromQuote(USER, 'q1', 'bank details');

    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(prisma.quote.updateMany).not.toHaveBeenCalled();
    expect(prisma.order.create).not.toHaveBeenCalled();
  });

  it('re-reads used24h using the tx client (not this.prisma) as the authoritative check', async () => {
    const { svc, userReputation, tx } = makeSvc({ usedInsideTx: 0n });
    await svc.createFromQuote(USER, 'q1', 'bank details');

    expect(userReputation.used24hBaseUnits).toHaveBeenCalledWith('person-test', tx);
  });

  it('rejects (rolling back the transaction) when the in-tx re-read shows the limit is now exceeded — even though the outer advisory pre-check passed', async () => {
    const { svc, txQuote, txOrder } = makeSvc({
      quoteOverrides: { usdcAmount: 1_000_000_000n },
      usedInsideTx: 500_000_000n,
      limitBase: 1_000_000_000n,
    });

    await expect(svc.createFromQuote(USER, 'q1', 'bank details')).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.createFromQuote(USER, 'q1', 'bank details')).rejects.toThrow('daily limit exceeded');

    expect(txQuote.updateMany).not.toHaveBeenCalled();
    expect(txOrder.create).not.toHaveBeenCalled();
  });

  it('quote-consume race lost inside the SAME transaction still surfaces as 409, after the lock was already taken', async () => {
    const { svc, txExecuteRaw } = makeSvc({ quoteConsumeCount: 0 });
    await expect(svc.createFromQuote(USER, 'q1', 'bank details')).rejects.toBeInstanceOf(ConflictException);

    expect(txExecuteRaw).toHaveBeenCalledTimes(2);
  });

  it('happy path still creates the order via the tx client end-to-end', async () => {
    const { svc, txOrder, txQuote } = makeSvc();
    const result = await svc.createFromQuote(USER, 'q1', 'bank details');
    expect(result.order).toBeTruthy();
    expect(txQuote.updateMany).toHaveBeenCalledWith({ where: { id: 'q1', usedAt: null }, data: expect.any(Object) });
    expect(txOrder.create).toHaveBeenCalledTimes(1);
  });
});
