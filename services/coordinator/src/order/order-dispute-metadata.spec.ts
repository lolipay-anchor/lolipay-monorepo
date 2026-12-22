import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { MAX_DISPUTE_WINDOW_SECS } from '../config/contract-limits';
import { OrderService } from './order.service';
import { OrderController } from './order.controller';
import { makeUserReputationStub, orderStatusFor, orderTxFor } from './test-helpers';
import { FakeObjectStorage } from '../storage/object-storage.fake';

describe('OrderService — dispute metadata + post-settle window (Phase 5B Task 4)', () => {
  const USER_ADDR = 'GUSER';
  const LP_ADDR = 'GLP';
  const STRANGER_ADDR = 'GSTRANGER';
  const PLATFORM = 'GPLATFORM';
  const FAKE_TRADE_ID = 'a'.repeat(64);
  const CONFIG = { postSettleDisputeWindowSecs: 3600, requireProof: false };

  function makeOrder(overrides: Partial<any> = {}): any {
    return {
      id: 'order-1',
      tradeId: FAKE_TRADE_ID,
      contractId: 'CTEST',
      userAddress: USER_ADDR,
      flow: 'WITHDRAW',
      status: 'FIAT_PAID',
      fiatCurrency: 'IDR',
      usdcAmount: BigInt('100000000'),
      fiatAmount: BigInt('1600000'),
      rateSnapshot: '16000',
      platformFeeBps: 30,
      lpFeeBps: 120,
      platformWallet: PLATFORM,
      lpWallet: LP_ADDR,
      lpId: 'lp1',
      lp: { stellarAddress: LP_ADDR, online: true, approvedAt: new Date(), createdAt: new Date() },
      settledAt: null,
      disputeBy: null,
      disputeReason: null,
      disputeNote: null,
      disputeEvidenceUrl: null,
      disputeAt: null,
      resolution: null,
      payDeadline: BigInt(Math.floor(Date.now() / 1000) + 1800),
      confirmDeadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
      disputeDeadline: BigInt(Math.floor(Date.now() / 1000) + 7200),
      rail: 'BANK',
      expiresAt: new Date(),
      createdAt: new Date(),
      ...overrides,
    };
  }

  function makeSvc(
    orderOverrides: Partial<any> = {},
    opts: {
      updateManyCount?: number;
      configOverrides?: Partial<any>;
      stellarOverrides?: any;
      findManyOrders?: any[];
    } = {},
  ) {
    let current = makeOrder(orderOverrides);
    const prisma = {
      order: {
        findUnique: jest.fn().mockImplementation(() => Promise.resolve({ ...current })),
        update: jest.fn().mockImplementation(({ data }: any) => {
          current = { ...current, ...data };
          return Promise.resolve({ ...current });
        }),
        updateMany: jest.fn().mockImplementation(({ where, data }: any) => {
          const statusMatches = !('status' in where) || current.status === where.status;
          const disputeByMatches = !('disputeBy' in where) || current.disputeBy === where.disputeBy;
          const disputeReasonMatches = !('disputeReason' in where) || current.disputeReason === where.disputeReason;
          const orMatches =
            !where.OR || where.OR.some((c: any) => Object.entries(c).every(([k, v]) => current[k] === v));
          const count =
            opts.updateManyCount ??
            (statusMatches && disputeByMatches && disputeReasonMatches && orMatches ? 1 : 0);
          if (count > 0) current = { ...current, ...data };
          return Promise.resolve({ count });
        }),
        findMany: jest.fn().mockResolvedValue(opts.findManyOrders ?? []),
        count: jest.fn().mockResolvedValue(0),
      },
      quote: {},
      config: {
        upsert: jest.fn().mockResolvedValue({ ...CONFIG, ...opts.configOverrides }),
      },
      lp: { findUnique: jest.fn() },
      adminAudit: { create: jest.fn().mockResolvedValue({}) },
      $transaction: jest.fn(),
    } as any;
    prisma.$transaction.mockImplementation((fn: any) => fn(prisma));

    const stellar = {
      buildMarkFiatPaidTx: jest.fn().mockResolvedValue({ xdr: 'x', networkPassphrase: 'p' }),
      buildCreateTradeTx: jest.fn().mockResolvedValue({ xdr: 'x', networkPassphrase: 'p' }),
      buildConfirmReleaseTx: jest.fn().mockResolvedValue({ xdr: 'x', networkPassphrase: 'p' }),
      buildRaiseDisputeTx: jest.fn().mockResolvedValue({ xdr: 'DISPUTE_XDR', networkPassphrase: 'p' }),
      buildResolveTx: jest.fn().mockResolvedValue({ xdr: 'x', networkPassphrase: 'p' }),
      getTradeStatus: jest.fn().mockResolvedValue(null),
      getTradeStatusStrict: jest.fn().mockImplementation(async () =>
        current.settledAt && (current.status === 'RELEASED' || current.status === 'REFUNDED')
          ? { status: current.status, settledAt: 0, postSettleDeadline: BigInt(Math.floor(current.settledAt.getTime() / 1000) + MAX_DISPUTE_WINDOW_SECS) }
          : { status: current.status, settledAt: 0 },
      ),
      ...opts.stellarOverrides,
    } as any;

    const matching = { pickLp: jest.fn() } as any;
    const cfg = {
      platformWallet: PLATFORM,
      escrowContractId: 'CENV',
      adminAddresses: [],
    } as any;
    const markets = { getEnabled: jest.fn().mockResolvedValue({ code: 'IDR', enabled: true }) } as any;
    const notifications = { notifyOrderStatus: jest.fn().mockResolvedValue(undefined) } as any;
    const storage = new FakeObjectStorage();

    return {
      svc: new OrderService(prisma, stellar, matching, cfg, markets, notifications, storage as any, makeUserReputationStub(), orderStatusFor(prisma, stellar, cfg), orderTxFor(prisma, stellar, cfg)),
      tx: orderTxFor(prisma, stellar, cfg),
      prisma,
      stellar,
      storage,
    };
  }

  async function writeEvidenceFile(storage: FakeObjectStorage, key: string): Promise<string> {
    const relative = `evidence/${key}.jpg`;
    await storage.putObject(relative, Buffer.from('fake-jpg'), 'image/jpeg');
    return relative;
  }

  it('order not found → 404', async () => {
    const { svc, tx, prisma } = makeSvc();
    prisma.order.findUnique.mockResolvedValueOnce(null);
    await expect(
      svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', 'never got it', undefined),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a non-party (neither user nor LP) is forbidden', async () => {
    const { svc, tx } = makeSvc();
    await expect(
      svc.postDispute('order-1', STRANGER_ADDR, 'PAYMENT_NOT_RECEIVED', 'never got it', undefined),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('FIAT_PAID: allowed for either party', async () => {
    const { svc, tx } = makeSvc({ status: 'FIAT_PAID' });
    const result = await svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', 'never got it', undefined);
    expect(result.order.dispute_by).toBe('user');
    expect(result.dispute_tx.xdr).toBe('DISPUTE_XDR');
  });

  it('RELEASED within the post-settle window → allowed', async () => {
    const { svc, tx } = makeSvc({ status: 'RELEASED', settledAt: new Date(Date.now() - 60_000) });
    const result = await svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', 'buyer says unpaid', undefined);
    expect(result.order.dispute_by).toBe('user');
  });

  it('RELEASED PAST the post-settle window → 409', async () => {
    const { svc, tx } = makeSvc({ status: 'RELEASED', settledAt: new Date(Date.now() - 999 * 60 * 60 * 1000) });
    await expect(
      svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', 'too late', undefined),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('boundary: a few seconds before the window edge is still disputable (exact-millisecond inclusivity is covered by dispute.util.spec.ts)', async () => {
    const { svc, tx } = makeSvc({
      status: 'REFUNDED',
      settledAt: new Date(Date.now() - (MAX_DISPUTE_WINDOW_SECS - 5) * 1000),
    });
    const result = await svc.postDispute('order-1', LP_ADDR, 'PAYMENT_NOT_RECEIVED', 'edge case', undefined);
    expect(result.order.dispute_by).toBe('lp');
  });

  it('a never-disputable status (e.g. FUNDED) → 409', async () => {
    const { svc, tx } = makeSvc({ status: 'FUNDED' });
    await expect(
      svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', 'too early', undefined),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('the escrow resolver raising a dispute on a FUNDED top-up is refused with 409 and no transaction is built', async () => {
    const { tx, stellar } = makeSvc(
      { flow: 'TOP_UP', status: 'FUNDED' },
      { stellarOverrides: { readEscrowResolver: jest.fn().mockResolvedValue('GRESOLVER') } },
    ) as any;
    await expect(tx.buildRaiseDisputeTx('order-1', 'GRESOLVER')).rejects.toBeInstanceOf(ConflictException);
    expect(stellar.buildRaiseDisputeTx).not.toHaveBeenCalled();
  });

  it('a status nobody can dispute from is refused with the one reload sentence, on both routes', async () => {
    const sentence = 'A dispute cannot be opened on this order now. One may already be open on it, or the time for it may be over. Reload the page to check. If you do not find the order there, write to support@lolipay.app and name case #RDER-1.';
    const { svc, tx } = makeSvc({ status: 'DISPUTED' });
    await expect(svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', 'late', undefined)).rejects.toMatchObject({
      message: sentence,
    });
    await expect(tx.buildRaiseDisputeTx('order-1', USER_ADDR)).rejects.toMatchObject({ message: sentence });
  });

  it('TOP_UP order: WITHDRAW-only reason (PAYMENT_NOT_RECEIVED) is rejected → 400', async () => {
    const { svc, tx } = makeSvc({ flow: 'TOP_UP', status: 'FIAT_PAID' });
    await expect(
      svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', 'wrong reason for this flow', undefined),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('TOP_UP order: USDC_NOT_RELEASED is accepted', async () => {
    const { svc, tx } = makeSvc({ flow: 'TOP_UP', status: 'FIAT_PAID' });
    const result = await svc.postDispute('order-1', USER_ADDR, 'USDC_NOT_RELEASED', 'no usdc arrived', undefined);
    expect(result.order.dispute_reason).toBe('USDC_NOT_RELEASED');
  });

  it('WITHDRAW order: TOP_UP-only reason (USDC_NOT_RELEASED) is rejected → 400', async () => {
    const { svc, tx } = makeSvc({ flow: 'WITHDRAW', status: 'FIAT_PAID' });
    await expect(
      svc.postDispute('order-1', USER_ADDR, 'USDC_NOT_RELEASED', 'wrong reason for this flow', undefined),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('WITHDRAW order: FAKE_PROOF is accepted', async () => {
    const { svc, tx } = makeSvc({ flow: 'WITHDRAW', status: 'FIAT_PAID' });
    const result = await svc.postDispute('order-1', USER_ADDR, 'FAKE_PROOF', 'the screenshot looks edited', undefined);
    expect(result.order.dispute_reason).toBe('FAKE_PROOF');
  });

  it.each(['TOP_UP', 'WITHDRAW'])('OTHER is accepted for every flow (%s)', async (flow) => {
    const { svc, tx } = makeSvc({ flow, status: 'FIAT_PAID' });
    const result = await svc.postDispute('order-1', USER_ADDR, 'OTHER', 'something else entirely', undefined);
    expect(result.order.dispute_reason).toBe('OTHER');
  });

  it('a whitespace-only note is rejected (trims to empty) → 400', async () => {
    const { svc, tx } = makeSvc({ status: 'FIAT_PAID' });
    await expect(svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', '   ', undefined)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('note is trimmed before persisting', async () => {
    const { svc, tx } = makeSvc({ status: 'FIAT_PAID' });
    const result = await svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', '  needs review  ', undefined);
    expect(result.order.dispute_note).toBe('needs review');
  });

  it('a second submission after disputeBy is already set → 409 (read-time check)', async () => {
    const { svc, tx } = makeSvc({ status: 'FIAT_PAID', disputeBy: 'user' });
    await expect(
      svc.postDispute('order-1', LP_ADDR, 'PAYMENT_NOT_RECEIVED', 'lp disagrees', undefined),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('a race where disputeBy gets set between read and write → 409 (write-time guard), not a crash', async () => {
    const { svc, tx } = makeSvc({ status: 'FIAT_PAID' }, { updateManyCount: 0 });
    await expect(
      svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', 'raced', undefined),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('accepts a second filing from the party who filed before, because an unsigned filing is only a draft', async () => {
    const { svc } = makeSvc({
      status: 'FIAT_PAID',
      disputeBy: 'lp',
      disputeReason: null,
      disputeNote: null,
      disputeEvidenceUrl: null,
    });
    const result = await svc.postDispute('ord-1', 'GLP', 'WRONG_AMOUNT', 'my account', undefined);
    expect(result.order.dispute_reason).toBe('WRONG_AMOUNT');
    expect(result.order.dispute_note).toBe('my account');
  });

  it('the user may replace a draft the provider left, even though disputeReason is null', async () => {
    const { svc } = makeSvc({
      status: 'FIAT_PAID',
      disputeBy: 'lp',
      disputeReason: null,
    });
    const result = await svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', 'my account stands', undefined);
    expect(result.order.dispute_by).toBe('user');
    expect(result.order.dispute_note).toBe('my account stands');
  });

  it('the SAME party filing again, with a reason already on file, replaces the draft', async () => {
    const { svc } = makeSvc({
      status: 'FIAT_PAID',
      disputeBy: 'user',
      disputeReason: 'PAYMENT_NOT_RECEIVED',
    });
    const result = await svc.postDispute('order-1', USER_ADDR, 'WRONG_AMOUNT', 'trying again', undefined);
    expect(result.order.dispute_reason).toBe('WRONG_AMOUNT');
  });

  it.each([
    ['FIAT_PAID', {}],
    ['RELEASED', { settledAt: new Date(Date.now() - 60_000) }],
  ])('filing without signing and filing again stores the second filing (%s)', async (status, extra) => {
    const { svc } = makeSvc({ status, ...extra });
    await svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', 'first try', undefined);
    const second = await svc.postDispute('order-1', USER_ADDR, 'WRONG_AMOUNT', 'second try', undefined);
    expect(second.order.dispute_reason).toBe('WRONG_AMOUNT');
    expect(second.order.dispute_note).toBe('second try');
  });

  it('the provider files and then the user files: the user text is the one stored', async () => {
    const { svc, prisma } = makeSvc({ status: 'FIAT_PAID' });
    await svc.postDispute('order-1', LP_ADDR, 'WRONG_AMOUNT', 'provider text', undefined);
    const result = await svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', 'user text', undefined);
    expect(result.order.dispute_by).toBe('user');
    expect(result.order.dispute_note).toBe('user text');
    expect(prisma.order.updateMany).toHaveBeenCalledTimes(2);
  });

  it('the user files and then the provider files: 409, the user text stays, and the provider can still sign', async () => {
    const { svc, tx, prisma } = makeSvc({ status: 'FIAT_PAID' });
    await svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', 'user text', undefined);
    await expect(
      svc.postDispute('order-1', LP_ADDR, 'WRONG_AMOUNT', 'provider text', undefined),
    ).rejects.toThrow('The user has already written a reason for a dispute on this order, so yours was not saved. That alone does not open a dispute. To open one yourself, use "Open dispute" on this order in the provider app.');
    const stored = await prisma.order.findUnique({ where: { id: 'order-1' } });
    expect(stored.disputeNote).toBe('user text');
    expect(stored.disputeBy).toBe('user');
    const signing = await tx.buildRaiseDisputeTx('order-1', LP_ADDR);
    expect(signing.xdr).toBe('DISPUTE_XDR');
  });

  it('the write names the status it read and lets a provider replace only an empty filing or its own', async () => {
    const { svc, prisma } = makeSvc({ status: 'FIAT_PAID' });
    await svc.postDispute('order-1', LP_ADDR, 'WRONG_AMOUNT', 'provider text', undefined);
    const where = prisma.order.updateMany.mock.calls[0][0].where;
    expect(where.status).toBe('FIAT_PAID');
    expect(where.OR).toEqual([{ disputeBy: null }, { disputeBy: 'lp' }]);
  });

  describe('a filing that replaces an earlier account leaves that account in the audit log', () => {
    const REPLACED = 'order.disputeFilingReplaced';

    it('the user replacing the provider draft records the provider role, reason, note and evidence pointer', async () => {
      const { svc, prisma } = makeSvc({
        status: 'FIAT_PAID',
        disputeBy: 'lp',
        disputeReason: 'WRONG_AMOUNT',
        disputeNote: 'provider words',
        disputeEvidenceUrl: 'evidence/order-1-lp.jpg',
      });
      await svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', 'user words', undefined);
      expect(prisma.adminAudit.create).toHaveBeenCalledTimes(1);
      const row = prisma.adminAudit.create.mock.calls[0][0].data;
      expect(row).toMatchObject({ action: REPLACED, targetType: 'Order', targetId: 'order-1', actorAddress: USER_ADDR });
      expect(row.before).toMatchObject({
        disputeBy: 'lp',
        disputeReason: 'WRONG_AMOUNT',
        disputeNote: 'provider words',
        disputeEvidenceUrl: 'evidence/order-1-lp.jpg',
      });
    });

    it('the same party replacing its own indexed account (disputeAt set) is recorded too', async () => {
      const { svc, prisma } = makeSvc({
        status: 'RELEASED',
        settledAt: new Date(Date.now() - 60_000),
        disputeBy: 'user',
        disputeReason: 'PAYMENT_NOT_RECEIVED',
        disputeNote: 'judged words',
        disputeAt: new Date(Date.now() - 3_600_000),
      });
      await svc.postDispute('order-1', USER_ADDR, 'WRONG_AMOUNT', 'rewritten', undefined);
      expect(prisma.adminAudit.create.mock.calls[0][0].data.before).toMatchObject({ disputeNote: 'judged words' });
    });

    it('an indexed account is recorded even when an older round was closed, because the closing may not have been processed yet', async () => {
      const { svc, prisma } = makeSvc({
        status: 'RELEASED',
        settledAt: new Date(Date.now() - 60_000),
        disputeBy: 'user',
        disputeReason: 'OTHER',
        disputeNote: 'judged words',
        disputeAt: new Date(Date.now() - 60_000),
        disputeClosedAt: new Date(Date.now() - 3_600_000),
      });
      await svc.postDispute('order-1', USER_ADDR, 'WRONG_AMOUNT', 'rewrite', undefined);
      expect(prisma.adminAudit.create).toHaveBeenCalledTimes(1);
    });

    it('the same party replacing its own unsigned draft with different words is recorded once, holding the old draft', async () => {
      const { svc, prisma } = makeSvc({ status: 'FIAT_PAID', disputeBy: 'user', disputeReason: 'OTHER', disputeNote: 'draft' });
      await svc.postDispute('order-1', USER_ADDR, 'WRONG_AMOUNT', 'second draft', undefined);
      expect(prisma.adminAudit.create).toHaveBeenCalledTimes(1);
      expect(prisma.adminAudit.create.mock.calls[0][0].data.before).toMatchObject({ disputeReason: 'OTHER', disputeNote: 'draft' });
    });

    it('a first filing is not recorded', async () => {
      const { svc, prisma } = makeSvc({ status: 'FIAT_PAID' });
      await svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', 'first', undefined);
      expect(prisma.adminAudit.create).not.toHaveBeenCalled();
    });

    it('the old account is read inside the transaction and the write is conditional on it', async () => {
      const { svc, prisma } = makeSvc({ status: 'FIAT_PAID', disputeBy: 'lp', disputeReason: 'OTHER', disputeNote: 'provider words' });
      await svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', 'user words', undefined);
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.order.updateMany.mock.calls[0][0].where).toMatchObject({
        disputeBy: 'lp',
        disputeReason: 'OTHER',
        disputeNote: 'provider words',
      });
    });
  });

  it('a refill race (two concurrent refill attempts) → only one wins, the loser gets 409 (write-time guard)', async () => {
    const { svc } = makeSvc(
      { status: 'FIAT_PAID', disputeBy: 'lp', disputeReason: null },
      { updateManyCount: 0 },
    );
    await expect(
      svc.postDispute('order-1', LP_ADDR, 'PAYMENT_NOT_RECEIVED', 'raced refill', undefined),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('the dispute route carries its own tighter rate limit', () => {
    const handler = OrderController.prototype.postDispute;
    expect(Reflect.getMetadata('THROTTLER:LIMITdefault', handler)).toBe(10);
    expect(Reflect.getMetadata('THROTTLER:TTLdefault', handler)).toBe(60_000);
  });

  it('the read, the write and the audit row all go through the transaction client, and the read selects only the filing fields', async () => {
    const { svc, prisma } = makeSvc({
      status: 'FIAT_PAID',
      disputeBy: 'lp',
      disputeReason: 'OTHER',
      disputeNote: 'p',
      disputeEvidenceUrl: 'evidence/order-1-lp.jpg',
    });
    const prior = await prisma.order.findUnique({ where: { id: 'order-1' } });
    const outside = prisma.order.updateMany.mock.calls.length;
    const txClient = {
      order: {
        findUnique: jest.fn().mockResolvedValue(prior),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      adminAudit: { create: jest.fn().mockResolvedValue({}) },
    };
    prisma.$transaction.mockImplementationOnce((fn: any) => fn(txClient));
    prisma.adminAudit.create.mockClear();
    await svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', 'mine', undefined);
    expect(txClient.order.findUnique).toHaveBeenCalledTimes(1);
    expect(txClient.order.findUnique.mock.calls[0][0].select).toEqual({
      disputeBy: true,
      disputeReason: true,
      disputeNote: true,
      disputeEvidenceUrl: true,
      disputeAt: true,
    });
    expect(txClient.order.updateMany).toHaveBeenCalledTimes(1);
    expect(txClient.order.updateMany.mock.calls[0][0].where.disputeEvidenceUrl).toBe('evidence/order-1-lp.jpg');
    expect(txClient.adminAudit.create).toHaveBeenCalledTimes(1);
    expect(prisma.adminAudit.create).not.toHaveBeenCalled();
    expect(prisma.order.updateMany.mock.calls.length).toBe(outside);
  });

  it('the write uses the status the chain refresh produced, not the one the order had when it was loaded', async () => {
    const { svc, prisma } = makeSvc(
      { status: 'FUNDED' },
      { stellarOverrides: { getTradeStatus: jest.fn().mockResolvedValue({ status: 'FIAT_PAID', settledAt: 0 }) } },
    );
    const result = await svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', 'just paid', undefined);
    const filing = prisma.order.updateMany.mock.calls.find((c: any) => c[0].data && 'disputeBy' in c[0].data);
    expect(filing[0].where.status).toBe('FIAT_PAID');
    expect(result.order.dispute_note).toBe('just paid');
  });

  it('replacing a draft clears the old evidence pointer in the write itself', async () => {
    const { svc, prisma } = makeSvc({
      status: 'FIAT_PAID',
      disputeBy: 'lp',
      disputeReason: 'FAKE_PROOF',
      disputeNote: 'p',
      disputeEvidenceUrl: 'evidence/order-1-lp.jpg',
    });
    await svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', 'mine', undefined);
    expect(prisma.order.updateMany.mock.calls[0][0].data.disputeEvidenceUrl).toBeNull();
  });

  it('a user filing that lands between the provider read and the provider write is not overwritten', async () => {
    const { svc, prisma } = makeSvc({ status: 'FIAT_PAID' });
    prisma.$transaction.mockImplementationOnce(async (fn: any) => {
      await prisma.order.update({ where: { id: 'order-1' }, data: { disputeBy: 'user', disputeNote: 'user text' } });
      return fn(prisma);
    });
    await expect(
      svc.postDispute('order-1', LP_ADDR, 'FAKE_PROOF', 'provider text', undefined),
    ).rejects.toBeInstanceOf(ConflictException);
    const stored = await prisma.order.findUnique({ where: { id: 'order-1' } });
    expect(stored.disputeNote).toBe('user text');
    expect(stored.disputeBy).toBe('user');
  });

  it('the row turns DISPUTED between the read and the write: 409 and the filing is untouched', async () => {
    const { svc, prisma } = makeSvc({ status: 'FIAT_PAID' });
    prisma.order.updateMany.mockImplementationOnce(({ where }: any) => {
      expect(where.status).toBe('FIAT_PAID');
      return Promise.resolve({ count: 0 });
    });
    await expect(
      svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', 'too late', undefined),
    ).rejects.toThrow('This order changed before your dispute was sent, so what you wrote was not saved and nothing was signed. Reload the order page. If you can still open a dispute there, try again.');
    const stored = await prisma.order.findUnique({ where: { id: 'order-1' } });
    expect(stored.disputeBy).toBeNull();
  });

  it('evidenceUrl that does not match the CALLER\'s own deterministic path (e.g. the OTHER party\'s file) → 400', async () => {
    const { svc, tx } = makeSvc({ status: 'FIAT_PAID' });

    await expect(
      svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', 'attaching', 'evidence/order-1-lp.jpg'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('evidenceUrl for a DIFFERENT order id → 400', async () => {
    const { svc, tx } = makeSvc({ status: 'FIAT_PAID' });
    await expect(
      svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', 'attaching', 'evidence/order-999-user.jpg'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('a well-formed OWN path that was never actually uploaded (no file on disk) → 400', async () => {
    const { svc, tx } = makeSvc({ status: 'FIAT_PAID' });
    await expect(
      svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', 'attaching', 'evidence/order-1-user.jpg'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('a genuinely-uploaded own evidence file → accepted, disputeEvidenceUrl persisted', async () => {
    const { svc, tx, storage } = makeSvc({ status: 'FIAT_PAID' });
    const relative = await writeEvidenceFile(storage, 'order-1-user');
    const result = await svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', 'see attached', relative);
    expect(result.order.dispute_evidence_url).toBe(relative);
  });

  it('the LP\'s own genuinely-uploaded evidence file → accepted', async () => {
    const { svc, tx, storage } = makeSvc({ status: 'FIAT_PAID' });
    const relative = await writeEvidenceFile(storage, 'order-1-lp');
    const result = await svc.postDispute('order-1', LP_ADDR, 'PAYMENT_NOT_RECEIVED', 'see attached', relative);
    expect(result.order.dispute_by).toBe('lp');
    expect(result.order.dispute_evidence_url).toBe(relative);
  });

  it('returns the unsigned raise-dispute XDR alongside the persisted order (one round-trip)', async () => {
    const { svc, tx, stellar } = makeSvc({ status: 'FIAT_PAID' });
    const result = await svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', 'see notes', undefined);
    expect(result.dispute_tx).toEqual({ xdr: 'DISPUTE_XDR', networkPassphrase: 'p' });
    expect(stellar.buildRaiseDisputeTx).toHaveBeenCalledWith('CTEST', USER_ADDR, FAKE_TRADE_ID);
  });

  it('disputeAt stays null on filing, because only the chain makes a dispute real', async () => {
    const { svc, prisma } = makeSvc({ status: 'FIAT_PAID' });
    const result = await svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', 'see notes', undefined);
    expect(result.order.dispute_at).toBeNull();
    expect(prisma.order.updateMany.mock.calls[0][0].data).not.toHaveProperty('disputeAt');
  });

  it('a party whose post-settlement shot the escrow refuses is turned away before the row is claimed', async () => {
    const { svc, prisma, stellar } = makeSvc({ status: 'RELEASED', settledAt: new Date() });
    stellar.buildRaiseDisputeTx.mockRejectedValueOnce(new Error('simulation failed: HostError: Error(Contract, #19)'));

    await expect(svc.postDispute('order-1', USER_ADDR, 'FAKE_PROOF', 'again', undefined)).rejects.toThrow(
      /already been resolved/i,
    );

    const claims = prisma.order.updateMany.mock.calls.filter((c: any) => c[0].data && 'disputeBy' in c[0].data);
    expect(claims).toHaveLength(0);
  });

  it('a filing after a closed round is accepted and leaves the earlier round\'s time unchanged', async () => {
    const earlier = new Date(Date.now() - 86_400_000);
    const { svc } = makeSvc({
      status: 'RELEASED',
      settledAt: new Date(),
      disputeAt: earlier,
      disputeClosedAt: new Date(Date.now() - 3_600_000),
    });

    const result = await svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', 'again', undefined);

    expect(result.order.dispute_by).toBe('user');
    expect(result.order.dispute_at).toEqual(earlier);
  });

  it('evidence uploaded for the new round, at the marked key, is accepted as the caller\'s own', async () => {
    const closedAt = new Date(1_700_000_000_000);
    const { svc, storage } = makeSvc({ status: 'FIAT_PAID', disputeClosedAt: closedAt });
    const relative = await writeEvidenceFile(storage, 'order-1-user-1700000000000');

    const result = await svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', 'see attached', relative);

    expect(result.order.dispute_evidence_url).toBe(relative);
  });

  it('the earlier round\'s plain key is no longer the caller\'s own once a round has been closed', async () => {
    const { svc, storage } = makeSvc({ status: 'FIAT_PAID', disputeClosedAt: new Date(1_700_000_000_000) });
    const relative = await writeEvidenceFile(storage, 'order-1-user');

    await expect(svc.postDispute('order-1', USER_ADDR, 'PAYMENT_NOT_RECEIVED', 'see attached', relative)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  describe('buildRaiseDisputeTx — relaxed to canDispute (FIAT_PAID or post-settle window)', () => {
    it('FIAT_PAID → still succeeds (unchanged behaviour)', async () => {
      const { svc, tx } = makeSvc({ status: 'FIAT_PAID' });
      const result = await tx.buildRaiseDisputeTx('order-1', USER_ADDR);
      expect(result.xdr).toBe('DISPUTE_XDR');
    });

    it('RELEASED within the post-settle window → NOW succeeds (previously would have 409ed)', async () => {
      const { svc, tx } = makeSvc({ status: 'RELEASED', settledAt: new Date(Date.now() - 60_000) });
      const result = await tx.buildRaiseDisputeTx('order-1', USER_ADDR);
      expect(result.xdr).toBe('DISPUTE_XDR');
    });

    it('RELEASED past the post-settle window → 409', async () => {
      const { svc, tx } = makeSvc({ status: 'RELEASED', settledAt: new Date(Date.now() - 999 * 60 * 60 * 1000) });
      await expect(tx.buildRaiseDisputeTx('order-1', USER_ADDR)).rejects.toBeInstanceOf(ConflictException);
    });

    it('FUNDED (never disputable) → 409', async () => {
      const { svc, tx } = makeSvc({ status: 'FUNDED' });
      await expect(tx.buildRaiseDisputeTx('order-1', USER_ADDR)).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('serializeOrderBase — post_settle_dispute_until', () => {
    it('getOrder: RELEASED within window, not yet disputed → an ISO deadline string', async () => {
      const settledAt = new Date(Date.now() - 60_000);
      const { svc, tx } = makeSvc({ status: 'RELEASED', settledAt });
      const result = await svc.getOrder('order-1', USER_ADDR);
      expect(result.post_settle_dispute_until).toBe(
        new Date(settledAt.getTime() + MAX_DISPUTE_WINDOW_SECS * 1000).toISOString(),
      );
    });

    it('getOrder: RELEASED past the window → null', async () => {
      const settledAt = new Date(Date.now() - 999 * 60 * 60 * 1000);
      const { svc, tx } = makeSvc({ status: 'RELEASED', settledAt });
      const result = await svc.getOrder('order-1', USER_ADDR);
      expect(result.post_settle_dispute_until).toBeNull();
    });

    it('still reports the window while only an unsigned filing is on file, matching what postDispute will accept', async () => {
      const settledAt = new Date(Date.now() - 60_000);
      const { svc, tx } = makeSvc({
        status: 'RELEASED',
        settledAt,
        disputeBy: 'user',
        disputeReason: 'PAYMENT_NOT_RECEIVED',
      });
      const result = await svc.getOrder('order-1', USER_ADDR);
      expect(result.post_settle_dispute_until).toBe(
        new Date(settledAt.getTime() + MAX_DISPUTE_WINDOW_SECS * 1000).toISOString(),
      );
      const _ = tx;
    });

    it('getOrder: a non-settled status (e.g. FIAT_PAID) → null', async () => {
      const { svc, tx } = makeSvc({ status: 'FIAT_PAID' });
      const result = await svc.getOrder('order-1', USER_ADDR);
      expect(result.post_settle_dispute_until).toBeNull();
    });

    it('listOrders: surfaces the same computed field as getOrder', async () => {
      const settledAt = new Date(Date.now() - 60_000);
      const row = makeOrder({ flow: 'TOP_UP', status: 'REFUNDED', settledAt });
      const { svc, tx } = makeSvc({}, { findManyOrders: [row] });
      const [serialized] = await svc.listOrders(USER_ADDR);
      expect(serialized.post_settle_dispute_until).toBe(
        new Date(settledAt.getTime() + MAX_DISPUTE_WINDOW_SECS * 1000).toISOString(),
      );
    });

    it('a resolver-raised dispute is visible, and does not read as a party filing', async () => {
      const settledAt = new Date(Date.now() - 60_000);
      const { svc } = makeSvc({ status: 'RELEASED', settledAt, resolverDisputed: true });
      const result = await svc.getOrder('order-1', USER_ADDR);
      expect(result.resolver_disputed).toBe(true);
      expect(result.dispute_by).toBeNull();
    });

    it('an order nobody escalated reports the flag as false, never undefined', async () => {
      const { svc } = makeSvc({ status: 'RELEASED', settledAt: new Date(Date.now() - 60_000) });
      const result = await svc.getOrder('order-1', USER_ADDR);
      expect(result.resolver_disputed).toBe(false);
    });

    it('the deadline the chain latched wins over the configured window', async () => {
      const settledAt = new Date(Date.now() - 60_000);
      const latched = BigInt(Math.floor(Date.now() / 1000) + 45);
      const { svc } = makeSvc({ status: 'RELEASED', settledAt, postSettleDeadline: latched });
      const result = await svc.getOrder('order-1', USER_ADDR);
      expect(result.post_settle_dispute_until).toBe(
        new Date(Number(latched) * 1000).toISOString(),
      );
    });
  });
});
