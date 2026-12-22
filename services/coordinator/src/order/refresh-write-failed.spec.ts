import { HttpException } from '@nestjs/common';
import { FakeObjectStorage } from '../storage/object-storage.fake';
import { DISPUTE_CANNOT_OPEN, DISPUTE_HOLDER } from './dispute-statement.sentences';
import { disputeUnchecked } from './order-status.service';
import { EVIDENCE_NEEDS_SUPPORT, EVIDENCE_NOT_NOW } from './evidence-upload.sentences';
import { PROOF_NOT_RECORDED, PROOF_NOT_WAITING, PROOF_TIME_OVER, PROOF_UNCHECKED } from './proof-upload.sentences';
import { OrderService } from './order.service';
import { makeUserReputationStub, onChainTradeFor, orderProofFor, orderStatusFor, orderTxFor, verifiedCustomerStub } from './test-helpers';

const NOW = Math.floor(Date.now() / 1000);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16, 0)]);
const jpgFile = () => ({ buffer: JPG, mimetype: 'image/jpeg', size: JPG.length });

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

type Read = 'throw' | null | { status: string; extra?: Record<string, any> };

function make(stale: any, nonStrict: Read, strict: Read, writeFails: boolean) {
  let current = stale;
  const prisma: any = {
    kycVerification: verifiedCustomerStub(),
    lp: { findUnique: jest.fn().mockResolvedValue({ status: 'APPROVED', personId: null }) },
    config: { upsert: jest.fn().mockResolvedValue({ requireProof: true, postSettleDisputeWindowSecs: 3600 }) },
    order: {
      findUnique: jest.fn().mockImplementation(async () => current),
      updateMany: jest.fn().mockImplementation(async ({ data }: any) => {
        current = { ...current, ...data };
        return { count: 1 };
      }),
    },
  };
  let txCalls = 0;
  prisma.$transaction = jest.fn((cb: any) => (writeFails && txCalls++ === 0 ? Promise.reject(new Error('db down')) : cb(prisma)));
  const tradeOf = (r: Exclude<Read, 'throw' | null>) =>
    onChainTradeFor(stale, r.status, {
      settledAt: NOW - 100,
      postSettleDeadline: BigInt(NOW + 3600),
      resolverDeadline: BigInt(NOW + 86400),
      liabilityEstablished: true,
      slashDeadline: BigInt(NOW + 3600),
      ...r.extra,
    });
  const reader = (r: Read) => jest.fn().mockImplementation(async () => (r === 'throw' ? Promise.reject(new Error('rpc down')) : r === null ? null : tradeOf(r)));
  const stellar: any = {
    getTradeStatus: reader(nonStrict),
    getTradeStatusStrict: reader(strict),
    readDisputeSigners: jest.fn().mockResolvedValue({ resolver: 'GRESOLVER', admin: 'GADMIN' }),
    getSlashedSoFar: jest.fn().mockResolvedValue(0n),
    buildRaiseDisputeTx: jest.fn().mockResolvedValue({ xdr: 'RAISE_XDR', networkPassphrase: 'np' }),
    buildSlashTx: jest.fn().mockResolvedValue({ xdr: 'SLASH_XDR', networkPassphrase: 'np' }),
    buildMarkFiatPaidTx: jest.fn().mockResolvedValue({ xdr: 'x', networkPassphrase: 'np' }),
    buildConfirmReleaseTx: jest.fn().mockResolvedValue({ xdr: 'x', networkPassphrase: 'np' }),
  };
  const cfg: any = { platformWallet: 'GPLATFORM', escrowContractId: 'CESCROW', stakingContractId: 'CSTAKING', adminAddresses: ['GADMIN'] };
  const storage = new FakeObjectStorage();
  const tx = orderTxFor(prisma, stellar, cfg);
  const svc = new OrderService(prisma, stellar, { pickLp: jest.fn() } as any, cfg, {} as any, {} as any, storage as any, makeUserReputationStub(), orderStatusFor(prisma, stellar, cfg), tx);
  return { proof: orderProofFor(prisma, stellar, cfg, storage), tx, svc, prisma, storage, stellar, rowNow: () => current };
}

const refusal = async (p: Promise<unknown>) => {
  const e: any = await p.then(() => null, (x) => x);
  expect(e).toBeInstanceOf(HttpException);
  return e as HttpException;
};

const RELEASED: Read = { status: 'RELEASED' };

describe('a status refresh that could not be written no longer decides on the stale row', () => {
  describe('raise: the holder is decided by the strict read, not by the failed write', () => {
    it('T1a: LP on a chain-RELEASED TOP_UP is built', async () => {
      const { tx, stellar } = make(row(), RELEASED, RELEASED, true);
      const out = await tx.buildRaiseDisputeTx('order-1', 'GLP');
      expect(out.xdr).toBe('RAISE_XDR');
      expect(stellar.buildRaiseDisputeTx).toHaveBeenCalled();
    });

    it('T1b: LP on a chain-REFUNDED WITHDRAW is built', async () => {
      const { tx, stellar } = make(row({ flow: 'WITHDRAW' }), { status: 'REFUNDED' }, { status: 'REFUNDED' }, true);
      const out = await tx.buildRaiseDisputeTx('order-1', 'GLP');
      expect(out.xdr).toBe('RAISE_XDR');
      expect(stellar.buildRaiseDisputeTx).toHaveBeenCalled();
    });

    it('T1c: the USDC holder is refused as the holder, 409', async () => {
      const { tx, stellar } = make(row(), RELEASED, RELEASED, true);
      const e = await refusal(tx.buildRaiseDisputeTx('order-1', 'GUSER'));
      expect(e.getStatus()).toBe(409);
      expect(e.message).toBe(DISPUTE_HOLDER('order-1'));
      expect(stellar.buildRaiseDisputeTx).not.toHaveBeenCalled();
    });
  });

  it('T2: postDispute by the LP non-holder returns the dispute tx and saves the filing', async () => {
    const { svc, prisma } = make(row(), RELEASED, RELEASED, true);
    const out = await svc.postDispute('order-1', 'GLP', 'USDC_NOT_RELEASED', 'note', undefined);
    expect(out.dispute_tx.xdr).toBe('RAISE_XDR');
    expect(prisma.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ disputeBy: 'lp' }) }),
    );
  });

  it('T3: a slash on a row stuck at DISPUTED whose chain is REFUNDED TOP_UP is built', async () => {
    const { tx, stellar } = make(row({ status: 'DISPUTED', disputeAt: new Date((NOW - 1000) * 1000) }), { status: 'REFUNDED' }, { status: 'REFUNDED' }, true);
    const out = await tx.buildSlashTx('order-1', 'GADMIN', 1n, 'admin', 0n);
    expect(out.xdr).toBe('SLASH_XDR');
    expect(stellar.buildSlashTx).toHaveBeenCalled();
  });

  describe('dispute evidence is decided on the live trade before anything is stored', () => {
    it('control: when the write lands, the USDC holder is refused as the holder, 409', async () => {
      const { proof, storage } = make(row(), RELEASED, RELEASED, false);
      const e = await refusal(proof.uploadDisputeEvidence('order-1', 'GUSER', jpgFile()));
      expect(e.getStatus()).toBe(409);
      expect(e.message).toBe(DISPUTE_HOLDER('order-1'));
      expect(await storage.listKeys('evidence/')).toEqual([]);
    });

    it('T4: the write failed on a chain-RELEASED TOP_UP: the holder is refused 409, not 503, and nothing is stored', async () => {
      const { proof, storage } = make(row(), RELEASED, RELEASED, true);
      const e = await refusal(proof.uploadDisputeEvidence('order-1', 'GUSER', jpgFile()));
      expect(e.getStatus()).toBe(409);
      expect(e.message).toBe(DISPUTE_HOLDER('order-1'));
      expect(await storage.listKeys('evidence/')).toEqual([]);
    });

    it('T5: the plain read is null and the strict read says RELEASED: 409 holder, nothing stored', async () => {
      const { proof, storage } = make(row(), null, RELEASED, true);
      const e = await refusal(proof.uploadDisputeEvidence('order-1', 'GUSER', jpgFile()));
      expect(e.getStatus()).toBe(409);
      expect(e.message).toBe(DISPUTE_HOLDER('order-1'));
      expect(await storage.listKeys('evidence/')).toEqual([]);
    });

    it('T6: the plain read still says FIAT_PAID (cache) and the strict read says RELEASED: 409 holder', async () => {
      const { proof, storage } = make(row(), { status: 'FIAT_PAID' }, RELEASED, true);
      const e = await refusal(proof.uploadDisputeEvidence('order-1', 'GUSER', jpgFile()));
      expect(e.getStatus()).toBe(409);
      expect(e.message).toBe(DISPUTE_HOLDER('order-1'));
      expect(await storage.listKeys('evidence/')).toEqual([]);
    });

    it.each([
      ['T7: the strict read throws', 'throw' as Read],
      ['T8: the strict read is null', null as Read],
    ])('%s: 503 with the could-not-check sentence, nothing stored', async (_n, strict) => {
      const { proof, storage } = make(row(), RELEASED, strict, true);
      const e = await refusal(proof.uploadDisputeEvidence('order-1', 'GLP', jpgFile()));
      expect(e.getStatus()).toBe(503);
      expect(e.message).toBe(disputeUnchecked('order-1').message);
      expect(await storage.listKeys('evidence/')).toEqual([]);
    });

    it('T9: a non-holder whose post-settlement window has passed on the live trade is refused 409, row still FIAT_PAID', async () => {
      const { proof, storage } = make(row(), RELEASED, { status: 'RELEASED', extra: { postSettleDeadline: BigInt(NOW - 10) } }, true);
      const e = await refusal(proof.uploadDisputeEvidence('order-1', 'GLP', jpgFile()));
      expect(e.getStatus()).toBe(409);
      expect(e.message).toBe(EVIDENCE_NOT_NOW('order-1'));
      expect(await storage.listKeys('evidence/')).toEqual([]);
    });

    it('T10: admit control: a non-holder inside the live window is stored', async () => {
      const { proof, storage } = make(row(), RELEASED, RELEASED, true);
      const out = await proof.uploadDisputeEvidence('order-1', 'GLP', jpgFile());
      expect(out.evidence_url).toMatch(/^evidence\//);
      expect((await storage.listKeys('evidence/')).length).toBe(1);
    });
    it('T19: a pre-chain row whose tradeId holds a trade that does not bind to it: 409, nothing stored', async () => {
      const forged: Read = { status: 'FIAT_PAID', extra: { usdcAmount: 1n } };
      const { proof, storage } = make(row({ flow: 'WITHDRAW', status: 'MATCHED' }), forged, forged, false);
      const e = await refusal(proof.uploadDisputeEvidence('order-1', 'GUSER', jpgFile()));
      expect(e.getStatus()).toBe(409);
      expect(e.message).toBe(EVIDENCE_NEEDS_SUPPORT('order-1'));
      expect(await storage.listKeys('evidence/')).toEqual([]);
    });

    it('T20: admit control: the same pre-chain row with a binding trade is stored', async () => {
      const { proof, storage } = make(row({ flow: 'WITHDRAW', status: 'MATCHED' }), { status: 'FIAT_PAID' }, { status: 'FIAT_PAID' }, false);
      await proof.uploadDisputeEvidence('order-1', 'GUSER', jpgFile());
      expect((await storage.listKeys('evidence/')).length).toBe(1);
    });

    it.each(['CREATED', 'CANCELLED', 'EXPIRED'])('T21: a %s row is refused 409 with no strict chain read and nothing stored', async (status) => {
      const { proof, storage, stellar } = make(row({ status }), null, null, false);
      const e = await refusal(proof.uploadDisputeEvidence('order-1', 'GLP', jpgFile()));
      expect(e.getStatus()).toBe(409);
      expect(e.message).toBe(EVIDENCE_NOT_NOW('order-1'));
      expect(stellar.getTradeStatusStrict).not.toHaveBeenCalled();
      expect(await storage.listKeys('evidence/')).toEqual([]);
    });
    it.each([
      ['T23: a MATCHED row with no trade on the chain', row({ status: 'MATCHED' }), null],
      ['T24: a CANCELLED row, strict null', row({ status: 'CANCELLED' }), null],
      ['T25: a CREATED row, strict throws', row({ status: 'CREATED' }), 'throw' as Read],
      ['T26: a RELEASED row whose stored deadline has passed, strict throws', row({ status: 'RELEASED', settledAt: new Date((NOW - 7200) * 1000), postSettleDeadline: BigInt(NOW - 100) }), 'throw' as Read],
      ['T27: a RELEASED row settled 25 hours ago, strict throws', row({ status: 'RELEASED', settledAt: new Date((NOW - 25 * 3600) * 1000) }), 'throw' as Read],
    ])('%s: 409, nothing stored', async (_n, r, strict) => {
      const { proof, storage } = make(r, null, strict, false);
      const e = await refusal(proof.uploadDisputeEvidence('order-1', 'GLP', jpgFile()));
      expect(e.getStatus()).toBe(409);
      expect(e.message).toBe(EVIDENCE_NOT_NOW('order-1'));
      expect(await storage.listKeys('evidence/')).toEqual([]);
    });

    it('T28: the live trade has no post-settlement deadline and the row cannot be written: 503 could-not-check, nothing stored', async () => {
      const { proof, storage } = make(row(), null, { status: 'RELEASED', extra: { postSettleDeadline: undefined } }, true);
      const e = await refusal(proof.uploadDisputeEvidence('order-1', 'GLP', jpgFile()));
      expect(e.getStatus()).toBe(503);
      expect(e.message).toBe(disputeUnchecked('order-1').message);
      expect(await storage.listKeys('evidence/')).toEqual([]);
    });

    it('T32: a pre-chain row whose tradeId holds a non-binding RELEASED trade: the evidence 409 that sends to support, not the holder sentence, nothing stored', async () => {
      const forged: Read = { status: 'RELEASED', extra: { usdcAmount: 1n } };
      const { proof, storage } = make(row({ flow: 'WITHDRAW', status: 'MATCHED' }), forged, forged, false);
      const e = await refusal(proof.uploadDisputeEvidence('order-1', 'GLP', jpgFile()));
      expect(e.getStatus()).toBe(409);
      expect(e.message).toBe(EVIDENCE_NEEDS_SUPPORT('order-1'));
      expect(await storage.listKeys('evidence/')).toEqual([]);
    });

    it('T33: a pre-chain row whose tradeId holds a non-binding DISPUTED trade: the evidence 409 that sends to support, not the cannot-open sentence, nothing stored', async () => {
      const forged: Read = { status: 'DISPUTED', extra: { usdcAmount: 1n } };
      const { proof, storage } = make(row({ flow: 'WITHDRAW', status: 'MATCHED' }), forged, forged, false);
      const e = await refusal(proof.uploadDisputeEvidence('order-1', 'GUSER', jpgFile()));
      expect(e.getStatus()).toBe(409);
      expect(e.message).toBe(EVIDENCE_NEEDS_SUPPORT('order-1'));
      expect(await storage.listKeys('evidence/')).toEqual([]);
    });

    it('T34: the refresh write failed on a FUNDED TOP_UP whose chain is FIAT_PAID: the non-holder LP is admitted on the live trade, not refused on the stale row', async () => {
      const { proof, storage } = make(row({ status: 'FUNDED' }), { status: 'FIAT_PAID' }, { status: 'FIAT_PAID' }, true);
      await proof.uploadDisputeEvidence('order-1', 'GLP', jpgFile());
      expect((await storage.listKeys('evidence/')).length).toBe(1);
    });

    it('T35: a MATCHED WITHDRAW row, plain read null, strict read a binding FIAT_PAID: the user is admitted on the live trade', async () => {
      const { proof, storage } = make(row({ flow: 'WITHDRAW', status: 'MATCHED' }), null, { status: 'FIAT_PAID' }, false);
      await proof.uploadDisputeEvidence('order-1', 'GUSER', jpgFile());
      expect((await storage.listKeys('evidence/')).length).toBe(1);
    });

    it('T36: a MATCHED WITHDRAW row, plain read null, every strict read throws: 503 could-not-check, never a 409 or a raw error, nothing stored', async () => {
      const { proof, storage } = make(row({ flow: 'WITHDRAW', status: 'MATCHED' }), null, 'throw', false);
      const e = await refusal(proof.uploadDisputeEvidence('order-1', 'GUSER', jpgFile()));
      expect(e.getStatus()).toBe(503);
      expect(e.message).toBe(disputeUnchecked('order-1').message);
      expect(await storage.listKeys('evidence/')).toEqual([]);
    });

    const flakyThen = (stellar: any) => {
      const next = stellar.getTradeStatusStrict.getMockImplementation();
      stellar.getTradeStatusStrict.mockReset();
      stellar.getTradeStatusStrict.mockRejectedValueOnce(new Error('rpc blip')).mockImplementation(next);
    };

    it('T41: a non-binding RELEASED trade and the first strict read blips: 503 could-not-check, never the holder sentence, nothing stored', async () => {
      const forged: Read = { status: 'RELEASED', extra: { usdcAmount: 1n } };
      const { proof, storage, stellar } = make(row({ flow: 'WITHDRAW', status: 'MATCHED' }), forged, forged, false);
      flakyThen(stellar);
      const e = await refusal(proof.uploadDisputeEvidence('order-1', 'GLP', jpgFile()));
      expect(e.getStatus()).toBe(503);
      expect(e.message).toBe(disputeUnchecked('order-1').message);
      expect(stellar.getTradeStatusStrict).toHaveBeenCalledTimes(1);
      expect(await storage.listKeys('evidence/')).toEqual([]);
    });

    it('T42: a non-binding DISPUTED trade and the first strict read blips: 503 could-not-check, never the cannot-open sentence, nothing stored', async () => {
      const forged: Read = { status: 'DISPUTED', extra: { usdcAmount: 1n } };
      const { proof, storage, stellar } = make(row({ flow: 'WITHDRAW', status: 'MATCHED' }), forged, forged, false);
      flakyThen(stellar);
      const e = await refusal(proof.uploadDisputeEvidence('order-1', 'GUSER', jpgFile()));
      expect(e.getStatus()).toBe(503);
      expect(e.message).not.toBe(DISPUTE_CANNOT_OPEN('order-1'));
      expect(e.message).toBe(disputeUnchecked('order-1').message);
      expect(await storage.listKeys('evidence/')).toEqual([]);
    });

    it('T47: a TOP_UP row whose provider stands down between the two strict reads: the evidence 409 that sends to support, nothing stored', async () => {
      const matched = row({ status: 'MATCHED' });
      const readOf = (r: Read) => make(matched, null, r, false).stellar.getTradeStatusStrict.getMockImplementation();
      const { proof, storage, stellar, prisma } = make(matched, null, null, false);
      stellar.getTradeStatusStrict.mockImplementation(readOf({ status: 'FUNDED' }));
      prisma.lp.findUnique.mockImplementation(async () => ({
        status: stellar.getTradeStatusStrict.mock.calls.length < 2 ? 'APPROVED' : 'SUSPENDED',
        personId: null,
      }));
      const e = await refusal(proof.uploadDisputeEvidence('order-1', 'GUSER', jpgFile()));
      expect(stellar.getTradeStatusStrict).toHaveBeenCalledTimes(2);
      expect(e.getStatus()).toBe(409);
      expect(e.message).toBe(EVIDENCE_NEEDS_SUPPORT('order-1'));
      expect(await storage.listKeys('evidence/')).toEqual([]);
    });

    it('T43: the first strict read binds and the second returns a trade that does not: the evidence 409 that sends to support, nothing stored', async () => {
      const matched = () => row({ flow: 'WITHDRAW', status: 'MATCHED' });
      const readOf = (r: Read) => make(matched(), null, r, false).stellar.getTradeStatusStrict.getMockImplementation();
      const { proof, storage, stellar } = make(matched(), null, null, false);
      stellar.getTradeStatusStrict
        .mockImplementationOnce(readOf({ status: 'FUNDED' }))
        .mockImplementation(readOf({ status: 'FIAT_PAID', extra: { usdcAmount: 1n } }));
      const e = await refusal(proof.uploadDisputeEvidence('order-1', 'GUSER', jpgFile()));
      expect(stellar.getTradeStatusStrict).toHaveBeenCalledTimes(2);
      expect(e.getStatus()).toBe(409);
      expect(e.message).toBe(EVIDENCE_NEEDS_SUPPORT('order-1'));
      expect(await storage.listKeys('evidence/')).toEqual([]);
    });
  });

  describe('payment proof is decided on the live trade before anything is stored', () => {
    const withdraw = () => row({ flow: 'WITHDRAW', status: 'FUNDED', userAddress: 'GUSER', proofUrl: 'proofs/old.jpg' });
    const seed = async (storage: FakeObjectStorage) => storage.putObject('proofs/old.jpg', JPG, 'image/jpeg');

    it('T11: the plain read is null and the strict read says FIAT_PAID: 409 not-waiting, the old proof is kept and nothing is added', async () => {
      const { proof, storage, rowNow } = make(withdraw(), null, { status: 'FIAT_PAID' }, true);
      await seed(storage);
      const e = await refusal(proof.uploadProof('order-1', 'GLP', jpgFile()));
      expect(e.getStatus()).toBe(409);
      expect(e.message).toBe(PROOF_NOT_WAITING('order-1'));
      expect(await storage.listKeys('proofs/')).toEqual(['proofs/old.jpg']);
      expect(rowNow().proofUrl).toBe('proofs/old.jpg');
    });

    it.each([
      ['T12: the strict read throws', 'throw' as Read],
      ['T13: the strict read is null', null as Read],
    ])('%s: 503 with the could-not-check sentence, nothing stored, the old proof intact', async (_n, strict) => {
      const { proof, storage, rowNow } = make(withdraw(), null, strict, true);
      await seed(storage);
      const e = await refusal(proof.uploadProof('order-1', 'GLP', jpgFile()));
      expect(e.getStatus()).toBe(503);
      expect(e.message).toBe(PROOF_UNCHECKED('order-1'));
      expect(await storage.listKeys('proofs/')).toEqual(['proofs/old.jpg']);
      expect(rowNow().proofUrl).toBe('proofs/old.jpg');
    });

    it('T14: the write failed and the chain is already past FUNDED: 409 not-waiting, not 503', async () => {
      const { proof } = make(row({ flow: 'WITHDRAW', status: 'FUNDED', userAddress: 'GUSER' }), { status: 'FIAT_PAID' }, { status: 'FIAT_PAID' }, true);
      const e = await refusal(proof.uploadProof('order-1', 'GLP', jpgFile()));
      expect(e.getStatus()).toBe(409);
      expect(e.message).toBe(PROOF_NOT_WAITING('order-1'));
    });

    it('T15: admit control: the strict read says FUNDED and the row is FUNDED: the proof is saved', async () => {
      const { proof, storage, rowNow } = make(row({ flow: 'WITHDRAW', status: 'FUNDED', userAddress: 'GUSER' }), { status: 'FUNDED' }, { status: 'FUNDED' }, false);
      await proof.uploadProof('order-1', 'GLP', jpgFile());
      expect((await storage.listKeys('proofs/')).length).toBe(1);
      expect(rowNow().proofUrl).toMatch(/^proofs\//);
    });

    it('T16: the chain is FUNDED and the row is behind and cannot be written: 409 not-recorded, nothing stored', async () => {
      const { proof, storage } = make(row({ flow: 'WITHDRAW', status: 'AWAITING_ONCHAIN', userAddress: 'GUSER' }), { status: 'FUNDED' }, { status: 'FUNDED' }, true);
      const e = await refusal(proof.uploadProof('order-1', 'GLP', jpgFile()));
      expect(e.getStatus()).toBe(409);
      expect(e.message).toBe(PROOF_NOT_RECORDED('order-1'));
      expect(await storage.listKeys('proofs/')).toEqual([]);
    });

    it('T22: a pre-chain row whose tradeId holds a FUNDED trade that does not bind: 409 not-waiting, never not-recorded', async () => {
      const forged: Read = { status: 'FUNDED', extra: { usdcAmount: 1n } };
      const { proof, storage } = make(row({ flow: 'WITHDRAW', status: 'AWAITING_ONCHAIN', userAddress: 'GUSER' }), forged, forged, false);
      const e = await refusal(proof.uploadProof('order-1', 'GLP', jpgFile()));
      expect(e.getStatus()).toBe(409);
      expect(e.message).toBe(PROOF_NOT_WAITING('order-1'));
      expect(await storage.listKeys('proofs/')).toEqual([]);
    });

    it.each([
      ['T29: a FIAT_PAID row, strict throws', 'FIAT_PAID', 'throw' as Read],
      ['T30: a DISPUTED row, strict null', 'DISPUTED', null],
    ])('%s: 409 not-waiting with no strict chain read', async (_n, status, strict) => {
      const { proof, stellar, storage } = make(row({ flow: 'WITHDRAW', status, userAddress: 'GUSER' }), null, strict, false);
      const e = await refusal(proof.uploadProof('order-1', 'GLP', jpgFile()));
      expect(e.getStatus()).toBe(409);
      expect(e.message).toBe(PROOF_NOT_WAITING('order-1'));
      expect(stellar.getTradeStatusStrict).not.toHaveBeenCalled();
      expect(await storage.listKeys('proofs/')).toEqual([]);
    });

    it('T31: a row before FUNDED whose live trade is already past FUNDED: 409 not-waiting, not not-recorded', async () => {
      const { proof } = make(row({ flow: 'WITHDRAW', status: 'AWAITING_ONCHAIN', userAddress: 'GUSER' }), { status: 'FIAT_PAID' }, { status: 'FIAT_PAID' }, true);
      const e = await refusal(proof.uploadProof('order-1', 'GLP', jpgFile()));
      expect(e.getStatus()).toBe(409);
      expect(e.message).toBe(PROOF_NOT_WAITING('order-1'));
    });

    it('T17: a pre-chain row with no trade on the chain yet: 409 not-waiting, not 503', async () => {
      const { proof } = make(row({ flow: 'WITHDRAW', status: 'MATCHED', userAddress: 'GUSER' }), null, null, false);
      const e = await refusal(proof.uploadProof('order-1', 'GLP', jpgFile()));
      expect(e.getStatus()).toBe(409);
      expect(e.message).toBe(PROOF_NOT_WAITING('order-1'));
    });

    it('T18: a settled row needs no chain read: 409 not-waiting', async () => {
      const { proof, stellar } = make(row({ flow: 'WITHDRAW', status: 'RELEASED', userAddress: 'GUSER' }), null, 'throw', false);
      const e = await refusal(proof.uploadProof('order-1', 'GLP', jpgFile()));
      expect(e.getStatus()).toBe(409);
      expect(e.message).toBe(PROOF_NOT_WAITING('order-1'));
      expect(stellar.getTradeStatusStrict).not.toHaveBeenCalled();
    });

    describe('the time to mark paid is decided on the row deadline, strictly after it', () => {
      const CLOCK = 1_900_000_000;
      const funded = (deadline: number, status = 'FUNDED') =>
        row({ flow: 'WITHDRAW', status, userAddress: 'GUSER', confirmDeadline: BigInt(deadline), proofUrl: 'proofs/old.jpg' });
      const at = (sec: number) => jest.spyOn(Date, 'now').mockReturnValue(sec * 1000);
      afterEach(() => jest.restoreAllMocks());

      it('T37: a FUNDED row, live FUNDED, one second past its confirm deadline: 409 time-over, the old proof kept and nothing added', async () => {
        at(CLOCK + 1);
        const { proof, storage, rowNow } = make(funded(CLOCK), { status: 'FUNDED' }, { status: 'FUNDED' }, false);
        await storage.putObject('proofs/old.jpg', JPG, 'image/jpeg');
        const e = await refusal(proof.uploadProof('order-1', 'GLP', jpgFile()));
        expect(e.getStatus()).toBe(409);
        expect(e.message).toBe(PROOF_TIME_OVER('order-1'));
        expect(await storage.listKeys('proofs/')).toEqual(['proofs/old.jpg']);
        expect(rowNow().proofUrl).toBe('proofs/old.jpg');
      });

      it('T38: boundary: at exactly the confirm deadline second, by the coordinator clock, the proof is admitted and stored, as the contract still accepts mark-paid there', async () => {
        at(CLOCK);
        const { proof, storage, rowNow } = make(funded(CLOCK), { status: 'FUNDED' }, { status: 'FUNDED' }, false);
        await proof.uploadProof('order-1', 'GLP', jpgFile());
        expect((await storage.listKeys('proofs/')).length).toBe(1);
        expect(rowNow().proofUrl).toMatch(/^proofs\//);
      });

      it('T39: a FUNDED row whose refresh write failed, past its deadline, live trade already FIAT_PAID: 409 not-waiting, not time-over', async () => {
        at(CLOCK + 60);
        const { proof, rowNow } = make(funded(CLOCK), { status: 'FIAT_PAID' }, { status: 'FIAT_PAID' }, true);
        const e = await refusal(proof.uploadProof('order-1', 'GLP', jpgFile()));
        expect(rowNow().status).toBe('FUNDED');
        expect(e.getStatus()).toBe(409);
        expect(e.message).toBe(PROOF_NOT_WAITING('order-1'));
      });

      it('T40: a pre-chain row past its deadline whose FUNDED trade does not bind: 409 not-waiting, never the time-over sentence about USDC going back', async () => {
        at(CLOCK + 60);
        const forged: Read = { status: 'FUNDED', extra: { usdcAmount: 1n } };
        const { proof } = make(funded(CLOCK, 'AWAITING_ONCHAIN'), forged, forged, false);
        const e = await refusal(proof.uploadProof('order-1', 'GLP', jpgFile()));
        expect(e.getStatus()).toBe(409);
        expect(e.message).toBe(PROOF_NOT_WAITING('order-1'));
      });

      it('T44: a MATCHED row whose refresh write failed, live FUNDED and binding, past the deadline: 409 time-over, never the retry sentence', async () => {
        at(CLOCK + 60);
        const { proof, storage, rowNow } = make(funded(CLOCK, 'MATCHED'), { status: 'FUNDED' }, { status: 'FUNDED' }, true);
        const e = await refusal(proof.uploadProof('order-1', 'GLP', jpgFile()));
        expect(rowNow().status).toBe('MATCHED');
        expect(e.getStatus()).toBe(409);
        expect(e.message).toBe(PROOF_TIME_OVER('order-1'));
        expect(await storage.listKeys('proofs/')).toEqual([]);
      });

      it('T45: the same row inside its deadline: 409 not-recorded, so the retry sentence is still said while a retry can work', async () => {
        at(CLOCK - 60);
        const { proof } = make(funded(CLOCK, 'MATCHED'), { status: 'FUNDED' }, { status: 'FUNDED' }, true);
        const e = await refusal(proof.uploadProof('order-1', 'GLP', jpgFile()));
        expect(e.getStatus()).toBe(409);
        expect(e.message).toBe(PROOF_NOT_RECORDED('order-1'));
      });

      it('T46: at exactly the confirm deadline second by the coordinator clock, the same row still says not-recorded, as the contract refuses the refund and accepts mark-paid there', async () => {
        at(CLOCK);
        const { proof, storage } = make(funded(CLOCK, 'MATCHED'), { status: 'FUNDED' }, { status: 'FUNDED' }, true);
        const e = await refusal(proof.uploadProof('order-1', 'GLP', jpgFile()));
        expect(e.getStatus()).toBe(409);
        expect(e.message).toBe(PROOF_NOT_RECORDED('order-1'));
        expect(await storage.listKeys('proofs/')).toEqual([]);
      });
    });
  });
});
