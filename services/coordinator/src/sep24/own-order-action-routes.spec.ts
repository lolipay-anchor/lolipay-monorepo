import 'reflect-metadata';
import { ConflictException } from '@nestjs/common';
import { Sep24Service } from './sep24.service';
import { mintInteractiveToken } from './interactive-token';

const ORDER = {
  id: 'order-1',
  status: 'FUNDED',
  personId: 'person-1',
  settledAt: null,
  expiresAt: new Date(Date.now() + 3600_000),
  userClaimedPaidAt: null as Date | null,
  usdcAmount: 25_0000000n,
  fiatAmount: 4_000_000n,
  fiatCurrency: 'IDR',
  platformFeeBps: 50,
  lpFeeBps: 100,
  lockTxHash: null,
  settlementTxHash: null,
  ref: 'REF77',
  payDeadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
  confirmDeadline: BigInt(Math.floor(Date.now() / 1000) + 7200),
};

function build(flow: 'TOP_UP' | 'WITHDRAW', orderPerson: string) {
  const order = { ...ORDER, flow, personId: orderPerson };
  const row = { id: 'tx-1', stellarAccount: 'GABC', personId: 'person-1', orderId: 'order-1', startedAt: new Date(), flow, order };
  const updateMany = jest.fn(async () => ({ count: 1 }));
  const prisma: any = {
    sep24Transaction: { findUnique: jest.fn(async () => row) },
    order: { findUnique: jest.fn(async () => order), updateMany },
    kycVerification: {
      findUnique: jest.fn(async () => null),
      findFirst: jest.fn(async () => null),
      findMany: jest.fn(async () => []),
    },
    $transaction: jest.fn(async (fn: any) => fn({ order: { updateMany, findUnique: jest.fn(async () => null) } })),
  };
  const cfg = {
    anchorBaseUrl: 'https://api.lolipay.app',
    usdcAssetCode: 'USDC',
    usdcAssetIssuer: 'GISSUER',
    networkPassphrase: 'Test SDF Network ; September 2015',
    jwtSecret: ['unit', 'test', 'key', '0123456789'].join('-'),
    jwtIssuer: 'https://lolipay.app',
    jwtAudience: 'lolipay-app',
    kycRequireAml: true,
  } as any;
  const orderTx = { buildCreateTradeTx: jest.fn(async () => 'create-xdr'), buildConfirmReleaseTx: jest.fn(async () => 'release-xdr') };
  const people = { lookupPerson: jest.fn(async () => ({ id: 'person-1' })) } as any;
  const orderStatus = { refreshOrderStatus: jest.fn(async (_i: string, o: any) => o) } as any;
  const svc = new Sep24Service(prisma, cfg, {} as any, {} as any, {} as any, people, orderTx as any, orderStatus, { isConfigured: false } as any);
  return { svc, token: mintInteractiveToken(cfg, 'tx-1', 'GABC'), orderTx, updateMany };
}

describe('the signing and claim routes act only on the order that belongs to the token holder', () => {
  it('fundTx builds nothing for another person\'s order', async () => {
    const { svc, token, orderTx } = build('WITHDRAW', 'person-OTHER');
    await expect(svc.fundTx('tx-1', token)).rejects.toBeInstanceOf(ConflictException);
    expect(orderTx.buildCreateTradeTx).not.toHaveBeenCalled();
  });

  it('releaseTx builds nothing for another person\'s order', async () => {
    const { svc, token, orderTx } = build('WITHDRAW', 'person-OTHER');
    await expect(svc.releaseTx('tx-1', token)).rejects.toBeInstanceOf(ConflictException);
    expect(orderTx.buildConfirmReleaseTx).not.toHaveBeenCalled();
  });

  it('claimPaid marks nothing paid on another person\'s order', async () => {
    const { svc, token, updateMany } = build('TOP_UP', 'person-OTHER');
    await svc.claimPaid('tx-1', token);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('control: the same three routes act on the holder\'s own order', async () => {
    const withdraw = build('WITHDRAW', 'person-1');
    expect(await withdraw.svc.fundTx('tx-1', withdraw.token)).toBe('create-xdr');
    expect(withdraw.orderTx.buildCreateTradeTx).toHaveBeenCalledWith('order-1', expect.any(String));
    expect(await withdraw.svc.releaseTx('tx-1', withdraw.token)).toBe('release-xdr');
    expect(withdraw.orderTx.buildConfirmReleaseTx).toHaveBeenCalledWith('order-1', expect.any(String));
    const deposit = build('TOP_UP', 'person-1');
    await deposit.svc.claimPaid('tx-1', deposit.token).catch(() => undefined);
    expect(deposit.updateMany).toHaveBeenCalledTimes(1);
  });
});
