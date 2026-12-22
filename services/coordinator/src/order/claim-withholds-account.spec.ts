import { OrderStatus } from '../generated/prisma/enums';
import { OrderService } from './order.service';
import { serializeOrderBase } from './order.serialize';
import {
  makeUserReputationStub,
  onChainTradeFor,
  orderStatusFor,
  orderTxFor,
} from './test-helpers';

const USER_ADDR = 'GUSER';
const LP_ADDR = 'GLP';
const PLATFORM = 'GPLATFORM';
const CONTRACT = 'CCLAIMWITHHOLD';
const LP_BANK = 'BNI 9876543210 a/n Provider';
const LP_LABEL = 'ZZ-CLAIM-LABEL-7731';
const CLAIMED_AT = new Date('2026-12-22T10:00:00.000Z');
const NOW_S = Math.floor(Date.now() / 1000);

const lp = {
  id: 'lp-1',
  stellarAddress: LP_ADDR,
  status: 'APPROVED',
  personId: 'person-lp',
  online: true,
  approvedAt: new Date(0),
  createdAt: new Date(0),
  disputesLost: 0,
};

const BASE = {
  id: 'order-1',
  tradeId: 'b'.repeat(64),
  contractId: CONTRACT,
  userAddress: USER_ADDR,
  personId: 'person-user',
  flow: 'TOP_UP',
  status: 'FUNDED',
  fiatCurrency: 'IDR',
  usdcAmount: BigInt('100000000'),
  fiatAmount: BigInt('1600000'),
  platformFeeBps: 30,
  lpFeeBps: 120,
  platformWallet: PLATFORM,
  lpWallet: LP_ADDR,
  lpId: 'lp-1',
  userPaymentDetails: null,
  lpPaymentDetails: LP_BANK,
  lpPaymentLabel: LP_LABEL,
  payDeadline: BigInt(NOW_S + 1800),
  confirmDeadline: BigInt(NOW_S + 3600),
  disputeDeadline: BigInt(NOW_S + 7200),
  userClaimedPaidAt: null as Date | null,
  lp,
};

const row = (o: Partial<any> = {}): any => ({ ...BASE, ...o });
const claimed = (o: Partial<any> = {}): any => row({ userClaimedPaidAt: CLAIMED_AT, ...o });

function build(order: any, refreshed?: any) {
  const { lp: assignedLp, ...listRow } = order;
  const prisma = {
    kycVerification: {
      findUnique: jest.fn(),
      findFirst: jest.fn(async ({ where }: any) =>
        where.status === 'REJECTED' ? null : { personId: where.personId },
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
  jest
    .spyOn(status, 'refreshOrderStatus')
    .mockImplementation(async (_id: string, opened: any) => (refreshed ? { ...refreshed, lp: opened.lp } : opened));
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

const wire = (v: unknown) => JSON.parse(JSON.stringify(v));
const WITHHELD_KEYS = ['payment_instructions', 'payment_institution', 'payment_instructions_withheld', 'user_claimed_paid_at'];

function keysDiffering(a: Record<string, any>, b: Record<string, any>): string[] {
  const all = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...all].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])).sort();
}

describe('a depositor who told the popup they sent the rupiah is no longer shown the provider account by getOrder, and listOrders never carries the account in any status', () => {
  it('C1 withholds the account, the institution and any marker from a claimed, verified depositor before the deadline, and the whole body names neither', async () => {
    const { svc } = build(claimed());
    const body = await svc.getOrder('order-1', USER_ADDR);
    expect(body.payment_instructions).toBeUndefined();
    expect(body.payment_institution).toBeUndefined();
    expect(body.payment_instructions_withheld).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain(LP_BANK);
    expect(JSON.stringify(body)).not.toContain(LP_LABEL);
    expect(wire(body).user_claimed_paid_at).toBe(CLAIMED_AT.toISOString());
  });

  it('C2 reveals the same order to the same depositor when nothing was claimed', async () => {
    const { svc } = build(row());
    const body = await svc.getOrder('order-1', USER_ADDR);
    expect(body.payment_instructions).toBe(LP_BANK);
    expect(body.payment_institution).toBe(LP_LABEL);
  });

  it('C3 still reveals an unclaimed order after the pay deadline, because the window-closed card reads it', async () => {
    const { svc } = build(row({ payDeadline: BigInt(NOW_S - 60) }));
    expect((await svc.getOrder('order-1', USER_ADDR)).payment_instructions).toBe(LP_BANK);
  });

  it('C4 reads the claim from the refreshed row: first read unclaimed, refreshed row claimed, so the account is withheld and the timestamp is the refreshed one', async () => {
    const { svc } = build(row(), claimed());
    const body = await svc.getOrder('order-1', USER_ADDR);
    expect(body.payment_instructions).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain(LP_BANK);
    expect(body.user_claimed_paid_at).toEqual(CLAIMED_AT);
  });

  it('C5 puts the claim on the depositor view of getOrder and listOrders as a time when set and null when not', async () => {
    const set = build(claimed());
    expect(wire(await set.svc.getOrder('order-1', USER_ADDR)).user_claimed_paid_at).toBe(CLAIMED_AT.toISOString());
    expect(wire(await set.svc.listOrders(USER_ADDR))[0].user_claimed_paid_at).toBe(CLAIMED_AT.toISOString());
    const unset = build(row());
    expect((await unset.svc.getOrder('order-1', USER_ADDR)).user_claimed_paid_at).toBeNull();
    expect((await unset.svc.listOrders(USER_ADDR))[0].user_claimed_paid_at).toBeNull();
  });

  it('C5-neg never carries the claim key to the provider caller of getOrder, to any listLpAssignments row, or from the serializer for any viewer', async () => {
    const { svc } = build(claimed());
    expect(await svc.getOrder('order-1', LP_ADDR)).not.toHaveProperty('user_claimed_paid_at');
    const rows = await svc.listLpAssignments(LP_ADDR);
    expect(rows).toHaveLength(1);
    expect(rows[0].order).not.toHaveProperty('user_claimed_paid_at');
    for (const v of ['user', 'lp', 'admin', undefined] as const) {
      expect(serializeOrderBase(claimed(), { postSettleDisputeWindowSecs: 1 }, v)).not.toHaveProperty('user_claimed_paid_at');
    }
  });

  const ALL_STATUSES = Object.values(OrderStatus);
  const REVEALING = ['DISPUTED', 'FIAT_PAID', 'FUNDED', 'REFUNDED', 'RELEASED'];

  it('C6-set reveals to an unclaimed depositor in exactly FUNDED, FIAT_PAID, RELEASED, REFUNDED and DISPUTED, across every OrderStatus value', async () => {
    const account: string[] = [];
    const institution: string[] = [];
    for (const status of ALL_STATUSES) {
      const body = await build(row({ status })).svc.getOrder('order-1', USER_ADDR);
      if (body.payment_instructions === LP_BANK) account.push(status);
      if (body.payment_institution === LP_LABEL) institution.push(status);
    }
    expect(ALL_STATUSES.length).toBeGreaterThan(REVEALING.length);
    expect(account.sort()).toEqual(REVEALING);
    expect(institution.sort()).toEqual(REVEALING);
  });

  it.each(ALL_STATUSES.filter((s) => !REVEALING.includes(s)))('C6 in %s: the unclaimed depositor getOrder body carries no account, account digits or institution', async (status) => {
    const text = JSON.stringify(await build(row({ status })).svc.getOrder('order-1', USER_ADDR));
    expect(text).not.toContain(LP_BANK);
    expect(text).not.toContain(LP_LABEL);
    expect(text).not.toContain('9876543210');
  });

  it.each(ALL_STATUSES)('C1 and C6 in %s: the claimed depositor body carries no account, institution, marker or provider string', async (status) => {
    const { svc } = build(claimed({ status }));
    const body = await svc.getOrder('order-1', USER_ADDR);
    expect(body.payment_instructions).toBeUndefined();
    expect(body.payment_institution).toBeUndefined();
    expect(body.payment_instructions_withheld).toBeUndefined();
    const text = JSON.stringify(body);
    expect(text).not.toContain(LP_BANK);
    expect(text).not.toContain(LP_LABEL);
    expect(text).not.toContain('9876543210');
    expect(text).not.toContain('payment_instructions');
    expect(text).not.toContain('payment_institution');
    expect(wire(body).user_claimed_paid_at).toBe(CLAIMED_AT.toISOString());
  });

  it.each(ALL_STATUSES)('C7 in %s: the depositor listOrders body carries no account, account digits, institution or either key name, claimed or not', async (status) => {
    for (const make of [row, claimed]) {
      const { svc } = build(make({ status }));
      const rows = await svc.listOrders(USER_ADDR);
      expect(rows).toHaveLength(1);
      const text = JSON.stringify(rows);
      expect(text).not.toContain(LP_BANK);
      expect(text).not.toContain(LP_LABEL);
      expect(text).not.toContain('9876543210');
      expect(text).not.toContain('payment_instructions');
      expect(text).not.toContain('payment_institution');
    }
  });

  it('C-2 twin: the provider caller of getOrder gets a deep-equal body whether or not the order is claimed', async () => {
    const a = await build(row()).svc.getOrder('order-1', LP_ADDR);
    const b = await build(claimed()).svc.getOrder('order-1', LP_ADDR);
    expect(wire(b)).toEqual(wire(a));
  });

  it('C-2 twin: every listLpAssignments row is deep-equal whether or not the order is claimed', async () => {
    const a = await build(row()).svc.listLpAssignments(LP_ADDR);
    const b = await build(claimed()).svc.listLpAssignments(LP_ADDR);
    expect(a.length).toBeGreaterThan(0);
    expect(wire(b)).toEqual(wire(a));
  });

  it('C-2 twin: the depositor getOrder differs between claimed and unclaimed only in the account, institution, marker and claim keys', async () => {
    const a = await build(row()).svc.getOrder('order-1', USER_ADDR);
    const b = await build(claimed()).svc.getOrder('order-1', USER_ADDR);
    expect(keysDiffering(wire(a), wire(b))).toEqual([...WITHHELD_KEYS].filter((k) => k !== 'payment_instructions_withheld').sort());
  });

  it('C-2 twin: serializeOrderBase for every viewer is deep-equal for the claimed and unclaimed row', () => {
    for (const v of ['user', 'lp', 'admin', undefined] as const) {
      const cfg = { postSettleDisputeWindowSecs: 1 };
      expect(wire(serializeOrderBase(claimed(), cfg, v))).toEqual(wire(serializeOrderBase(row(), cfg, v)));
    }
  });
});
