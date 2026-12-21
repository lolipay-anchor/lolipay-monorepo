import { HttpException } from '@nestjs/common';
import { FakeObjectStorage } from '../storage/object-storage.fake';
import { DISPUTE_HOLDER } from './dispute-statement.sentences';
import { onChainTradeFor, orderProofFor, orderTxFor, verifiedCustomerStub } from './test-helpers';

const NOW = Math.floor(Date.now() / 1000);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16, 0)]);
const jpgFile = () => ({ buffer: JPG, mimetype: 'image/jpeg', size: JPG.length });
const UNCONFIRMED = 'We could not confirm the current state of this order with the chain, so nothing was done and nothing was signed. Try again in a moment.';

function row(overrides: Record<string, any> = {}): any {
  return {
    id: 'order-1',
    tradeId: 'c'.repeat(64),
    contractId: 'CESCROW',
    userAddress: 'GUSER',
    personId: 'person-test',
    flow: 'TOP_UP',
    status: 'FIAT_PAID',
    fiatCurrency: 'IDR',
    usdcAmount: 10_000_000_000n,
    fiatAmount: 163_000_000n,
    platformFeeBps: 30,
    lpFeeBps: 120,
    platformWallet: 'GPLATFORM',
    lpWallet: 'GLP',
    lpId: 'lp-1',
    payDeadline: BigInt(NOW + 9000),
    confirmDeadline: BigInt(NOW + 8000),
    disputeDeadline: BigInt(NOW + 7000),
    settledAt: null,
    postSettleDeadline: null,
    disputeAt: null,
    lp: { id: 'lp-1', stellarAddress: 'GLP' },
    ...overrides,
  };
}

function make(stale: any, chainStatus: string, txFails: boolean) {
  let current = stale;
  const prisma: any = {
    kycVerification: verifiedCustomerStub(),
    lp: { findUnique: jest.fn().mockResolvedValue({ status: 'APPROVED', personId: null }) },
    order: {
      findUnique: jest.fn().mockImplementation(async () => current),
      updateMany: jest.fn().mockImplementation(async ({ data }: any) => {
        current = { ...current, ...data };
        return { count: 1 };
      }),
    },
  };
  prisma.$transaction = jest.fn((cb: any) => (txFails ? Promise.reject(new Error('db down')) : cb(prisma)));
  const trade = onChainTradeFor(stale, chainStatus, { settledAt: NOW - 100, postSettleDeadline: BigInt(NOW + 3600) });
  const stellar: any = {
    getTradeStatus: jest.fn().mockResolvedValue(trade),
    getTradeStatusStrict: jest.fn().mockResolvedValue(trade),
    buildRaiseDisputeTx: jest.fn().mockResolvedValue({ xdr: 'x', networkPassphrase: 'np' }),
    buildMarkFiatPaidTx: jest.fn().mockResolvedValue({ xdr: 'x', networkPassphrase: 'np' }),
    buildConfirmReleaseTx: jest.fn().mockResolvedValue({ xdr: 'x', networkPassphrase: 'np' }),
  };
  const cfg: any = { platformWallet: 'GPLATFORM', escrowContractId: 'CESCROW' };
  const storage = new FakeObjectStorage();
  return {
    proof: orderProofFor(prisma, stellar, cfg, storage),
    tx: orderTxFor(prisma, stellar, cfg),
    storage,
    stellar,
  };
}

const refusal = async (p: Promise<unknown>) => {
  const e: any = await p.then(() => null, (x) => x);
  expect(e).toBeInstanceOf(HttpException);
  return e as HttpException;
};

describe('a status refresh that could not be written fails closed', () => {
  it('control: when the write lands, the USDC holder is refused as the holder, 409', async () => {
    const { proof, storage } = make(row(), 'RELEASED', false);
    const e = await refusal(proof.uploadDisputeEvidence('order-1', 'GUSER', jpgFile()));
    expect(e.getStatus()).toBe(409);
    expect(e.message).toBe(DISPUTE_HOLDER('order-1'));
    expect(await storage.listKeys('evidence/')).toEqual([]);
  });

  it('the holder dispute evidence is refused 503 and nothing is stored when the write failed on a chain-RELEASED TOP_UP', async () => {
    const { proof, storage } = make(row(), 'RELEASED', true);
    const e = await refusal(proof.uploadDisputeEvidence('order-1', 'GUSER', jpgFile()));
    expect(e.getStatus()).toBe(503);
    expect(e.message).toBe(UNCONFIRMED);
    expect(await storage.listKeys('evidence/')).toEqual([]);
  });

  it('payment proof is refused 503 when the write failed and the chain is already past FUNDED', async () => {
    const { proof } = make(row({ flow: 'WITHDRAW', status: 'FUNDED', userAddress: 'GUSER' }), 'FIAT_PAID', true);
    const e = await refusal(proof.uploadProof('order-1', 'GLP', jpgFile()));
    expect(e.getStatus()).toBe(503);
    expect(e.message).toBe(UNCONFIRMED);
  });

  it('building a confirm-release is refused 503, not built on a stale FIAT_PAID, when the write failed', async () => {
    const { tx, stellar } = make(row(), 'RELEASED', true);
    const e = await refusal(tx.buildConfirmReleaseTx('order-1', 'GLP'));
    expect(e.getStatus()).toBe(503);
    expect(stellar.buildConfirmReleaseTx).not.toHaveBeenCalled();
  });
});
