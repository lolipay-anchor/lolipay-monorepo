import { OrderService } from './order.service';
import {
  makeUserReputationStub,
  onChainTradeFor,
  orderStatusFor,
  orderTxFor,
} from './test-helpers';

const USER_ADDR = 'GUSER';
const LP_ADDR = 'GLP';
const PLATFORM = 'GPLATFORM';
const CONTRACT = 'CREFUSEDPROVIDER';
const USER_PERSON = 'person-user';
const LP_PERSON = 'person-lp';
const USER_BANK = 'BCA 1234567890 a/n Depositor';
const LP_BANK = 'BNI 9876543210 a/n Provider';

function lpRow(status = 'APPROVED', personId: string | null = LP_PERSON) {
  return {
    id: 'lp-1',
    stellarAddress: LP_ADDR,
    status,
    personId,
    online: true,
    approvedAt: new Date(0),
    createdAt: new Date(0),
    disputesLost: 0,
  };
}

function makeOrder(overrides: Partial<any> = {}, lp = lpRow()): any {
  return {
    id: 'order-1',
    tradeId: 'b'.repeat(64),
    contractId: CONTRACT,
    userAddress: USER_ADDR,
    personId: USER_PERSON,
    flow: 'WITHDRAW',
    status: 'FUNDED',
    fiatCurrency: 'IDR',
    usdcAmount: BigInt('100000000'),
    fiatAmount: BigInt('1600000'),
    platformFeeBps: 30,
    lpFeeBps: 120,
    platformWallet: PLATFORM,
    lpWallet: LP_ADDR,
    lpId: 'lp-1',
    userPaymentDetails: USER_BANK,
    lpPaymentDetails: LP_BANK,
    lpPaymentLabel: 'BNI',
    payDeadline: BigInt(Math.floor(Date.now() / 1000) + 1800),
    confirmDeadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
    disputeDeadline: BigInt(Math.floor(Date.now() / 1000) + 7200),
    lp,
    ...overrides,
  };
}

function build(order: any, refusedPersons: string[] = []) {
  const { lp: assignedLp, ...listRow } = order;
  const prisma = {
    kycVerification: {
      findUnique: jest.fn(),
      findFirst: jest.fn(async ({ where }: any) =>
        where.status === 'REJECTED'
          ? refusedPersons.includes(where.personId) ? { personId: where.personId } : null
          : { personId: where.personId },
      ),
    },
    order: {
      findUnique: jest.fn().mockResolvedValue(order),
      update: jest.fn().mockResolvedValue(order),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([listRow]),
    },
    quote: {},
    config: { upsert: jest.fn().mockResolvedValue({ platformWallet: PLATFORM, requireProof: false }) },
    lp: { findUnique: jest.fn().mockResolvedValue(assignedLp) },
  } as any;
  const stellar = {
    getStakeInfo: jest.fn().mockResolvedValue(null),
    getTradeStatus: jest.fn().mockResolvedValue(onChainTradeFor(order, order.status)),
    getTradeStatusStrict: jest.fn().mockResolvedValue(onChainTradeFor(order, order.status)),
  } as any;
  const cfg = { platformWallet: PLATFORM, escrowContractId: CONTRACT, kycRequireAml: true, adminAddresses: [] } as any;
  const status = orderStatusFor(prisma, stellar, cfg);
  jest.spyOn(status, 'refreshOrderStatus').mockImplementation(async (_id: string, opened: any) => opened);
  const svc = new OrderService(
    prisma,
    stellar,
    { pickLp: jest.fn() } as any,
    cfg,
    { getEnabled: jest.fn() } as any,
    { notifyOrderStatus: jest.fn() } as any,
    {} as any,
    makeUserReputationStub(),
    status,
    orderTxFor(prisma, stellar, cfg),
  );
  return { svc, prisma };
}

describe('a provider whose own identity check was refused gets no bank account, though still APPROVED', () => {
  it('withholds the user bank account from the refused provider on a funded withdrawal', async () => {
    const { svc } = build(makeOrder(), [LP_PERSON]);
    const serialized = await svc.getOrder('order-1', LP_ADDR);
    expect(serialized.payment_instructions).toBeUndefined();
    expect(JSON.stringify(serialized)).not.toContain(USER_BANK);
  });

  it('withholds it on the assignment list too', async () => {
    const { svc } = build(makeOrder(), [LP_PERSON]);
    const rows = await svc.listLpAssignments(LP_ADDR);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0])).not.toContain(USER_BANK);
    expect(rows[0].order.payment_instructions_withheld).toBe('provider_refused');
  });

  it('asks about the refusal once for a whole list of orders', async () => {
    const order = makeOrder();
    const { svc, prisma } = build(order, [LP_PERSON]);
    const { lp: _lp, ...row } = order;
    prisma.order.findMany.mockResolvedValue([row, { ...row, id: 'order-2' }, { ...row, id: 'order-3' }]);
    const rows = await svc.listLpAssignments(LP_ADDR);
    expect(rows).toHaveLength(3);
    const refusalAsks = prisma.kycVerification.findFirst.mock.calls.filter((c: any[]) => c[0].where.status === 'REJECTED');
    expect(refusalAsks).toHaveLength(1);
  });

  it('says provider_refused on the single order too, never kyc_required, which means the depositor’s own check', async () => {
    const { svc } = build(makeOrder(), [LP_PERSON]);
    const serialized = await svc.getOrder('order-1', LP_ADDR);
    expect(serialized.payment_instructions_withheld).toBe('provider_refused');
  });

  it('says nothing about a refusal on an order that is not funded yet, where no account is shown to anyone', async () => {
    const { svc } = build(makeOrder({ status: 'MATCHED' }), [LP_PERSON]);
    const serialized = await svc.getOrder('order-1', LP_ADDR);
    expect(serialized.payment_instructions_withheld).toBeUndefined();
  });

  it('never tells the depositor the provider was refused', async () => {
    const { svc } = build(makeOrder({ flow: 'TOP_UP' }), [LP_PERSON]);
    const serialized = await svc.getOrder('order-1', USER_ADDR);
    expect(JSON.stringify(serialized)).not.toContain('provider_refused');
  });

  it('keeps kyc_required for a provider that is not refused whose depositor is unverified', async () => {
    const { svc, prisma } = build(makeOrder(), []);
    prisma.kycVerification.findFirst.mockResolvedValue(null);
    const serialized = await svc.getOrder('order-1', LP_ADDR);
    expect(serialized.payment_instructions_withheld).toBe('kyc_required');
  });

  it('still hands it to a provider whose check is not refused', async () => {
    const { svc } = build(makeOrder(), []);
    expect((await svc.getOrder('order-1', LP_ADDR)).payment_instructions).toBe(USER_BANK);
    expect((await svc.listLpAssignments(LP_ADDR))[0].order.payment_instructions).toBe(USER_BANK);
  });

  it('asks about the provider’s person, not the depositor’s: a refused provider never blocks the depositor’s own identity', async () => {
    const { svc, prisma } = build(makeOrder(), [LP_PERSON]);
    await svc.getOrder('order-1', LP_ADDR);
    const asked = prisma.kycVerification.findFirst.mock.calls
      .filter((c: any[]) => c[0].where.status === 'REJECTED')
      .map((c: any[]) => c[0].where.personId);
    expect(asked).toContain(LP_PERSON);
  });

  it('leaves the depositor their instructions on a top-up even when the provider is refused', async () => {
    const { svc } = build(makeOrder({ flow: 'TOP_UP' }), [LP_PERSON]);
    const serialized = await svc.getOrder('order-1', USER_ADDR);
    expect(serialized.payment_instructions).toBe(LP_BANK);
  });

  it.each([['refused', 'APPROVED', [LP_PERSON]], ['suspended', 'SUSPENDED', []]])(
    'a refunded top-up of a %s provider no longer hands its account to the depositor',
    async (_n, status, refused) => {
      const { svc } = build(makeOrder({ flow: 'TOP_UP', status: 'REFUNDED' }, lpRow(status)), refused as string[]);
      const serialized = await svc.getOrder('order-1', USER_ADDR);
      expect(serialized.payment_instructions).toBeUndefined();
      expect(serialized.payment_instructions_withheld).toBeUndefined();
      expect(JSON.stringify(serialized)).not.toContain(LP_BANK);
    },
  );

  it('a refunded top-up of a provider in good standing still shows the depositor the account', async () => {
    const { svc } = build(makeOrder({ flow: 'TOP_UP', status: 'REFUNDED' }), []);
    expect((await svc.getOrder('order-1', USER_ADDR)).payment_instructions).toBe(LP_BANK);
  });

  it('a refunded withdrawal shows the user the same view whether or not the provider stood down', async () => {
    const refused = build(makeOrder({ flow: 'WITHDRAW', status: 'REFUNDED' }), [LP_PERSON]);
    const good = build(makeOrder({ flow: 'WITHDRAW', status: 'REFUNDED' }), []);
    const a = await refused.svc.getOrder('order-1', USER_ADDR);
    const b = await good.svc.getOrder('order-1', USER_ADDR);
    expect(a.payment_instructions).toEqual(b.payment_instructions);
  });

  it('still lets the refused provider read the order itself, so a dispute stays arguable', async () => {
    const { svc } = build(makeOrder(), [LP_PERSON]);
    const serialized = await svc.getOrder('order-1', LP_ADDR);
    expect(serialized.id).toBe('order-1');
    expect(serialized.status).toBe('FUNDED');
  });

  it('treats a provider with no person link as not refused, because nothing can refuse it', async () => {
    const { svc, prisma } = build(makeOrder({}, lpRow('APPROVED', null)), []);
    const serialized = await svc.getOrder('order-1', LP_ADDR);
    expect(serialized.payment_instructions).toBe(USER_BANK);
    expect(
      prisma.kycVerification.findFirst.mock.calls.filter((c: any[]) => c[0].where.personId === null),
    ).toHaveLength(0);
  });
});
