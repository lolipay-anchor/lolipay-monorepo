import { NotFoundException } from '@nestjs/common';
import { Sep24Service } from './sep24.service';

const cfg = {
  anchorBaseUrl: 'https://api.lolipay.app',
  usdcAssetCode: 'USDC',
  usdcAssetIssuer: 'GISSUER',
  networkPassphrase: 'Test SDF Network ; September 2015',
  kycRequireAml: true,
  jwtSecret: ['unit', 'test', 'key', '0123456789'].join('-'),
  jwtIssuer: 'https://lolipay.app',
  jwtAudience: 'lolipay-app',
} as any;

const LOCK = 'a'.repeat(64);
const SETTLE = 'b'.repeat(64);
const OWNER = 'GOWNER';

function order(over: Record<string, unknown>) {
  return {
    status: 'RELEASED',
    usdcAmount: 111700000n,
    fiatAmount: 200000n,
    fiatCurrency: 'IDR',
    platformFeeBps: 30,
    lpFeeBps: 120,
    lockTxHash: LOCK,
    settlementTxHash: SETTLE,
    settledAt: new Date('2026-12-19T00:00:00Z'),
    personId: 'person-1',
    ref: 'LP-1',
    payDeadline: 4_000_000_000n,
    confirmDeadline: 4_000_010_000n,
    ...over,
  };
}

function row(flow: 'TOP_UP' | 'WITHDRAW', over: Record<string, unknown> = {}, account = OWNER) {
  return { id: `${flow}-1`, flow, stellarAccount: account, personId: 'person-1', startedAt: new Date('2026-12-18T00:00:00Z'), kycVerified: true, order: order(over) };
}

function matches(r: any, where: any): boolean {
  return Object.entries(where).every(([k, v]: [string, any]) => {
    if (k === 'OR') return v.some((w: any) => matches(r, w));
    if (k === 'order') return matches(r.order, v);
    return r[k] === v;
  });
}

function service(rows: any[]) {
  const prisma: any = {
    sep24Transaction: { findFirst: async ({ where }: any) => rows.find((r) => matches(r, where)) ?? null },
    kycVerification: { findMany: async () => [] },
  };
  return new Sep24Service(prisma, cfg, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, { isConfigured: false } as any);
}

const find = (rows: any[], hash: string, account = OWNER) => service(rows).one(account, { stellar_transaction_id: hash } as any);

describe('finding a transaction by stellar_transaction_id', () => {
  it('finds a withdrawal by its lock hash, which is the hash it serves', async () => {
    const out = await find([row('WITHDRAW')], LOCK);
    expect(out.transaction.id).toBe('WITHDRAW-1');
    expect(out.transaction.stellar_transaction_id).toBe(LOCK);
  });

  it('does not find a finished withdrawal by the settlement hash an earlier version served', async () => {
    await expect(find([row('WITHDRAW')], SETTLE)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('finds a deposit by its settlement hash, and not by its lock hash', async () => {
    const out = await find([row('TOP_UP')], SETTLE);
    expect(out.transaction.id).toBe('TOP_UP-1');
    expect(out.transaction.stellar_transaction_id).toBe(SETTLE);
    await expect(find([row('TOP_UP')], LOCK)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('does not find a refunded deposit by the hash that returned its escrow, because that hash is not served on it', async () => {
    const refunded = row('TOP_UP', { status: 'REFUNDED' });
    expect((await service([refunded]).one(OWNER, { id: 'TOP_UP-1' } as any)).transaction.stellar_transaction_id).toBeNull();
    await expect(find([refunded], SETTLE)).rejects.toBeInstanceOf(NotFoundException);
  });

  it.each([
    ['DISPUTED', 'RELEASED'],
    ['RELEASED', null],
  ])('still finds a deposit at %s settled as %s by its settlement hash', async (status, settledStatus) => {
    const out = await find([row('TOP_UP', { status, settledStatus })], SETTLE);
    expect(out.transaction.id).toBe('TOP_UP-1');
  });

  it.each([
    ['DISPUTED', 'REFUNDED'],
    ['EXPIRED', null],
    ['CANCELLED', null],
  ])('does not find a deposit at %s settled as %s by a hash it does not serve', async (status, settledStatus) => {
    await expect(find([row('TOP_UP', { status, settledStatus })], SETTLE)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('never finds another account\'s transaction, whichever hash is named', async () => {
    await expect(find([row('WITHDRAW', {}, 'GSTRANGER')], LOCK)).rejects.toBeInstanceOf(NotFoundException);
    await expect(find([row('TOP_UP', {}, 'GSTRANGER')], SETTLE)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('serves null, and finds nothing, for a withdrawal recorded before the lock hash was kept', async () => {
    const old = row('WITHDRAW', { lockTxHash: null });
    expect((await service([old]).one(OWNER, { id: 'WITHDRAW-1' } as any)).transaction.stellar_transaction_id).toBeNull();
    await expect(find([old], SETTLE)).rejects.toBeInstanceOf(NotFoundException);
  });
});
