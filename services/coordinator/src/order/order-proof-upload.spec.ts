import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { OrderService } from './order.service';
import { makeUserReputationStub, onChainTradeFor, orderStatusFor, orderTxFor, orderProofFor } from './test-helpers';
import { UploadedFileLike } from './upload.util';
import { FakeObjectStorage } from '../storage/object-storage.fake';
import { EVIDENCE_OBJECT_CAP } from './dispute.util';
import { DISPUTE_HOLDER } from './dispute-statement.sentences';
import { OrderController } from './order.controller';
import { ServiceUnavailableException } from '@nestjs/common';
import 'reflect-metadata';

const JPG: Buffer = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16, 0)]);
const PNG: Buffer = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(16, 0),
]);
const GARBAGE: Buffer = Buffer.from('not a real file', 'ascii');

function jpgFile(overrides: Partial<UploadedFileLike> = {}): UploadedFileLike {
  return { buffer: JPG, mimetype: 'image/jpeg', size: JPG.length, ...overrides };
}

describe('OrderService — payment proof + dispute evidence uploads (Phase 5B Task 3 / 5C Task 2)', () => {
  const USER_ADDR = 'GUSER';
  const LP_ADDR = 'GLP';
  const ADMIN_ADDR = 'GADMIN';
  const STRANGER_ADDR = 'GSTRANGER';
  const PLATFORM = 'GPLATFORM';
  const FAKE_TRADE_ID = 'a'.repeat(64);

  function makeOrder(overrides: Partial<any> = {}): any {
    return {
      id: 'order-1',
      tradeId: FAKE_TRADE_ID,
      contractId: 'CTEST',
      userAddress: USER_ADDR,
      flow: 'WITHDRAW',
      status: 'FUNDED',
      fiatCurrency: 'IDR',
      usdcAmount: BigInt('100000000'),
      fiatAmount: BigInt('1600000'),
      rateSnapshot: '16000',
      platformFeeBps: 30,
      lpFeeBps: 120,
      platformWallet: PLATFORM,
      lpWallet: LP_ADDR,
      lpId: 'lp1',
      lp: { stellarAddress: LP_ADDR, status: 'APPROVED' },
      proofUrl: null,
      proofUploadedAt: null,
      settledAt: null,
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
      rrnClash?: boolean;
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
          const proofUrlMatches = !('proofUrl' in where) || current.proofUrl === where.proofUrl;
          const count = opts.updateManyCount ?? (statusMatches && proofUrlMatches ? 1 : 0);
          if (count > 0) current = { ...current, ...data };
          return Promise.resolve({ count });
        }),
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(opts.rrnClash ? { id: 'other-order' } : null),
        count: jest.fn().mockResolvedValue(0),
      },
      quote: {},
      config: {
        upsert: jest.fn().mockResolvedValue({
          requireProof: true,
          postSettleDisputeWindowSecs: 3600,
          ...opts.configOverrides,
        }),
      },
      lp: { findUnique: jest.fn() },
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
    } as any;

    const stellar = {
      buildMarkFiatPaidTx: jest.fn().mockResolvedValue({ xdr: 'x', networkPassphrase: 'p' }),
      buildCreateTradeTx: jest.fn().mockResolvedValue({ xdr: 'x', networkPassphrase: 'p' }),
      buildConfirmReleaseTx: jest.fn().mockResolvedValue({ xdr: 'x', networkPassphrase: 'p' }),
      buildRaiseDisputeTx: jest.fn().mockResolvedValue({ xdr: 'x', networkPassphrase: 'p' }),
      buildResolveTx: jest.fn().mockResolvedValue({ xdr: 'x', networkPassphrase: 'p' }),
      getTradeStatus: jest.fn().mockResolvedValue(null),
      getTradeStatusStrict: jest.fn().mockImplementation(async () =>
        current.settledAt && (current.status === 'RELEASED' || current.status === 'REFUNDED')
          ? { status: current.status, settledAt: 0, postSettleDeadline: BigInt(Math.floor(current.settledAt.getTime() / 1000) + 3600) }
          : { status: current.status, settledAt: 0 },
      ),
      ...opts.stellarOverrides,
    } as any;

    const matching = { pickLp: jest.fn() } as any;
    const cfg = {
      platformWallet: PLATFORM,
      escrowContractId: 'CENV',
      adminAddresses: [ADMIN_ADDR],
    } as any;
    const markets = { getEnabled: jest.fn().mockResolvedValue({ code: 'IDR', enabled: true }) } as any;
    const notifications = { notifyOrderStatus: jest.fn().mockResolvedValue(undefined) } as any;
    const storage = new FakeObjectStorage();

    return {
      svc: new OrderService(prisma, stellar, matching, cfg, markets, notifications, storage as any, makeUserReputationStub(), orderStatusFor(prisma, stellar, cfg), orderTxFor(prisma, stellar, cfg)),
      tx: orderTxFor(prisma, stellar, cfg),
      proofs: orderProofFor(prisma, stellar, cfg, storage),
      prisma,
      stellar,
      storage,
    };
  }

  describe('uploadProof', () => {
    it('order not found → 404', async () => {
      const { svc, tx, proofs, prisma } = makeSvc();
      prisma.order.findUnique.mockResolvedValueOnce(null);
      await expect(proofs.uploadProof('order-1', LP_ADDR, jpgFile())).rejects.toBeInstanceOf(NotFoundException);
    });

    it('TOP_UP flow → 400 (LP is never the fiat payer for TOP_UP)', async () => {
      const { svc, tx, proofs } = makeSvc({ flow: 'TOP_UP' });
      await expect(proofs.uploadProof('order-1', LP_ADDR, jpgFile())).rejects.toBeInstanceOf(BadRequestException);
    });

    it('TOP_UP flow, caller is not the assigned LP → 403, so a stranger and the depositor learn nothing about the flow', async () => {
      const { proofs } = makeSvc({ flow: 'TOP_UP' });
      for (const who of [STRANGER_ADDR, USER_ADDR]) {
        await expect(proofs.uploadProof('order-1', who, jpgFile())).rejects.toBeInstanceOf(ForbiddenException);
      }
    });

    it('no LP assigned → 409 (defense-in-depth)', async () => {
      const { svc, tx, proofs } = makeSvc({ lp: null, lpId: null });
      await expect(proofs.uploadProof('order-1', LP_ADDR, jpgFile())).rejects.toBeInstanceOf(ConflictException);
    });

    it('caller is not the assigned LP → 403', async () => {
      const { svc, tx, proofs } = makeSvc();
      await expect(proofs.uploadProof('order-1', STRANGER_ADDR, jpgFile())).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('the ORDER USER (not the LP) may not upload proof → 403', async () => {
      const { svc, tx, proofs } = makeSvc();
      await expect(proofs.uploadProof('order-1', USER_ADDR, jpgFile())).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('wrong status (not FUNDED) → 409', async () => {
      const { svc, tx, proofs } = makeSvc({ status: 'FIAT_PAID' });
      await expect(proofs.uploadProof('order-1', LP_ADDR, jpgFile())).rejects.toBeInstanceOf(ConflictException);
    });

    it('missing file → 400', async () => {
      const { svc, tx, proofs } = makeSvc();
      await expect(proofs.uploadProof('order-1', LP_ADDR, undefined)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('unrecognized file content (no magic-bytes match) → 400', async () => {
      const { svc, tx, proofs } = makeSvc();
      await expect(
        proofs.uploadProof('order-1', LP_ADDR, { buffer: GARBAGE, mimetype: 'image/jpeg', size: GARBAGE.length }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('declared Content-Type does NOT match sniffed bytes (PNG labeled as JPEG) → 400', async () => {
      const { svc, tx, proofs } = makeSvc();
      await expect(
        proofs.uploadProof('order-1', LP_ADDR, { buffer: PNG, mimetype: 'image/jpeg', size: PNG.length }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('a losing race (order left FUNDED by someone else mid-request) → 409, not a crash', async () => {
      const { svc, tx, proofs } = makeSvc({}, { updateManyCount: 0 });
      await expect(proofs.uploadProof('order-1', LP_ADDR, jpgFile())).rejects.toBeInstanceOf(ConflictException);
    });

    it('a losing race leaves NO new orphan object in the bucket — the just-written object is cleaned up', async () => {
      const { svc, tx, proofs, storage } = makeSvc({}, { updateManyCount: 0 });
      const before = storage.size();

      await expect(proofs.uploadProof('order-1', LP_ADDR, jpgFile())).rejects.toBeInstanceOf(ConflictException);

      expect(storage.size()).toBe(before);
    });

    it('happy path: valid jpg, correct LP, FUNDED status → proofUrl/proofUploadedAt set, order returned', async () => {
      const { svc, tx, proofs, prisma, storage } = makeSvc();
      const result = await proofs.uploadProof('order-1', LP_ADDR, jpgFile());

      expect(result.proof_url).toMatch(/^proofs\/[0-9a-f-]{36}\.jpg$/);
      expect(storage.has(result.proof_url)).toBe(true);
      expect(prisma.order.updateMany).toHaveBeenCalledWith({
        where: { id: 'order-1', status: 'FUNDED', proofUrl: null },
        data: expect.objectContaining({ proofUrl: expect.stringMatching(/^proofs\//), proofUploadedAt: expect.any(Date) }),
      });
    });

    it('reupload replaces the old object in place: old key gone from the bucket, new one referenced', async () => {
      const { svc, tx, proofs, storage } = makeSvc();

      const first = await proofs.uploadProof('order-1', LP_ADDR, jpgFile());
      const firstKey = first.proof_url as string;
      expect(storage.has(firstKey)).toBe(true);

      const second = await proofs.uploadProof('order-1', LP_ADDR, jpgFile());
      const secondKey = second.proof_url as string;

      expect(secondKey).not.toBe(firstKey);
      expect(second.proof_url).toMatch(/^proofs\/[0-9a-f-]{36}\.jpg$/);

      expect(storage.has(firstKey)).toBe(false);
      expect(storage.has(secondKey)).toBe(true);
    });

    const ORDER_CREATED = new Date(Date.now() - 3_600_000);
    const META = { rrn: 'ref12345', paidAmount: '1600000', paidAt: new Date(Date.now() - 60_000).toISOString() };

    it('WITHDRAW: full metadata → persists uppercased rrn + amount + paidAt', async () => {
      const { svc, tx, proofs, prisma } = makeSvc({ flow: 'WITHDRAW', createdAt: ORDER_CREATED });
      await proofs.uploadProof('order-1', LP_ADDR, jpgFile(), META);
      const data = prisma.order.updateMany.mock.calls[0][0].data;
      expect(data.proofRrn).toBe('REF12345');
      expect(data.proofAmount).toBe(1_600_000n);
      expect(data.proofPaidAt).toEqual(new Date(META.paidAt));
    });

    it('strips separators + uppercases the RRN before persisting', async () => {
      const { svc, tx, proofs, prisma } = makeSvc({ flow: 'WITHDRAW', createdAt: ORDER_CREATED });
      await proofs.uploadProof('order-1', LP_ADDR, jpgFile(), { ...META, rrn: 'ref-123 45' });
      expect(prisma.order.updateMany.mock.calls[0][0].data.proofRrn).toBe('REF12345');
    });

    it('dedup is scoped per LP: the pre-check filters on lpId', async () => {
      const { svc, tx, proofs, prisma } = makeSvc({ flow: 'WITHDRAW', createdAt: ORDER_CREATED });
      await proofs.uploadProof('order-1', LP_ADDR, jpgFile(), META);
      expect(prisma.order.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ proofRrn: 'REF12345', lpId: 'lp1' }) }),
      );
    });

    it('rejects a duplicate RRN already used by this LP → 409', async () => {
      const { svc, tx, proofs } = makeSvc({ flow: 'WITHDRAW', createdAt: ORDER_CREATED }, { rrnClash: true });
      await expect(proofs.uploadProof('order-1', LP_ADDR, jpgFile(), META)).rejects.toBeInstanceOf(ConflictException);
    });

    it('a P2002 unique-RRN race on write → 409 and cleans up the just-written object', async () => {
      const { svc, tx, proofs, prisma, storage } = makeSvc({ flow: 'WITHDRAW', createdAt: ORDER_CREATED });

      prisma.order.updateMany.mockRejectedValueOnce(Object.assign(new Error('unique'), { code: 'P2002' }));
      await expect(proofs.uploadProof('order-1', LP_ADDR, jpgFile(), META)).rejects.toBeInstanceOf(ConflictException);

      expect(storage.keysWithPrefix('proofs/')).toHaveLength(0);
    });

    it('cleans up the just-written object on ANY write failure, not just P2002', async () => {
      const { svc, tx, proofs, prisma, storage } = makeSvc({ flow: 'WITHDRAW', createdAt: ORDER_CREATED });
      prisma.order.updateMany.mockRejectedValueOnce(new Error('db down'));
      await expect(proofs.uploadProof('order-1', LP_ADDR, jpgFile(), META)).rejects.toThrow('db down');
      expect(storage.keysWithPrefix('proofs/')).toHaveLength(0);
    });

    it('rejects a payment time in the future → 400', async () => {
      const { svc, tx, proofs } = makeSvc({ flow: 'WITHDRAW', createdAt: ORDER_CREATED });
      const future = new Date(Date.now() + 60 * 60_000).toISOString();
      await expect(
        proofs.uploadProof('order-1', LP_ADDR, jpgFile(), { ...META, paidAt: future }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects a payment time before the order was created → 400', async () => {
      const { svc, tx, proofs } = makeSvc({ flow: 'WITHDRAW', createdAt: ORDER_CREATED });
      const predate = new Date(ORDER_CREATED.getTime() - 60_000).toISOString();
      await expect(
        proofs.uploadProof('order-1', LP_ADDR, jpgFile(), { ...META, paidAt: predate }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('C-2 twin: the proof return is deep-equal, apart from the stored object key, whether or not the order carries a depositor claim', async () => {
      const fixed = makeOrder();
      const plain = await makeSvc({ ...fixed, userClaimedPaidAt: null }).proofs.uploadProof('order-1', LP_ADDR, jpgFile());
      const claimedBody = await makeSvc({ ...fixed, userClaimedPaidAt: new Date('2026-12-22T10:00:00.000Z') }).proofs.uploadProof('order-1', LP_ADDR, jpgFile());
      expect(claimedBody).not.toHaveProperty('user_claimed_paid_at');
      expect({ ...claimedBody, proof_url: null }).toEqual({ ...plain, proof_url: null });
    });

    it('WITHDRAW: metadata is optional (proof still accepted without rrn)', async () => {
      const { svc, tx, proofs } = makeSvc({ flow: 'WITHDRAW' });
      const result = await proofs.uploadProof('order-1', LP_ADDR, jpgFile());
      expect(result.proof_url).toMatch(/^proofs\//);
    });
  });

  describe('getProofFile', () => {
    it('order not found → 404', async () => {
      const { svc, tx, proofs, prisma } = makeSvc();
      prisma.order.findUnique.mockResolvedValueOnce(null);
      await expect(proofs.getProofFile('order-1', USER_ADDR)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('no proof uploaded yet → 404', async () => {
      const { svc, tx, proofs } = makeSvc({ proofUrl: null });
      await expect(proofs.getProofFile('order-1', USER_ADDR)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('the order USER may view the proof', async () => {
      const { svc, tx, proofs } = makeSvc({ proofUrl: 'proofs/abc.jpg' });
      const result = await proofs.getProofFile('order-1', USER_ADDR);
      expect(result.contentType).toBe('image/jpeg');
      expect(result.ext).toBe('jpg');
      expect(result.key).toBe('proofs/abc.jpg');
    });

    it('the order LP may view the proof', async () => {
      const { svc, tx, proofs } = makeSvc({ proofUrl: 'proofs/abc.png' });
      const result = await proofs.getProofFile('order-1', LP_ADDR);
      expect(result.contentType).toBe('image/png');
    });

    it('an admin may view the proof', async () => {
      const { svc, tx, proofs } = makeSvc({ proofUrl: 'proofs/abc.pdf' });
      const result = await proofs.getProofFile('order-1', ADMIN_ADDR);
      expect(result.contentType).toBe('application/pdf');
    });

    it('a random stranger is forbidden', async () => {
      const { svc, tx, proofs } = makeSvc({ proofUrl: 'proofs/abc.jpg' });
      await expect(proofs.getProofFile('order-1', STRANGER_ADDR)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('unrecognized extension falls back to application/octet-stream (never crashes)', async () => {
      const { svc, tx, proofs } = makeSvc({ proofUrl: 'proofs/abc.bin' });
      const result = await proofs.getProofFile('order-1', USER_ADDR);
      expect(result.contentType).toBe('application/octet-stream');
      expect(result.ext).toBe('bin');
    });
  });

  describe('getDisputeEvidenceFile', () => {
    it('order not found → 404', async () => {
      const { svc, tx, proofs, prisma } = makeSvc();
      prisma.order.findUnique.mockResolvedValueOnce(null);
      await expect(proofs.getDisputeEvidenceFile('order-1', USER_ADDR)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('no evidence uploaded yet → 404', async () => {
      const { svc, tx, proofs } = makeSvc({ disputeEvidenceUrl: null });
      await expect(proofs.getDisputeEvidenceFile('order-1', USER_ADDR)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('the order USER may view the evidence', async () => {
      const { svc, tx, proofs } = makeSvc({ disputeEvidenceUrl: 'evidence/order-1-lp.jpg' });
      const result = await proofs.getDisputeEvidenceFile('order-1', USER_ADDR);
      expect(result.contentType).toBe('image/jpeg');
      expect(result.ext).toBe('jpg');
      expect(result.key).toBe('evidence/order-1-lp.jpg');
    });

    it('the order LP may view the evidence', async () => {
      const { svc, tx, proofs } = makeSvc({ disputeEvidenceUrl: 'evidence/order-1-user.png' });
      const result = await proofs.getDisputeEvidenceFile('order-1', LP_ADDR);
      expect(result.contentType).toBe('image/png');
    });

    it('an admin may view the evidence', async () => {
      const { svc, tx, proofs } = makeSvc({ disputeEvidenceUrl: 'evidence/order-1-user.pdf' });
      const result = await proofs.getDisputeEvidenceFile('order-1', ADMIN_ADDR);
      expect(result.contentType).toBe('application/pdf');
    });

    it('a random stranger is forbidden', async () => {
      const { svc, tx, proofs } = makeSvc({ disputeEvidenceUrl: 'evidence/order-1-user.jpg' });
      await expect(proofs.getDisputeEvidenceFile('order-1', STRANGER_ADDR)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('unrecognized extension falls back to application/octet-stream (never crashes)', async () => {
      const { svc, tx, proofs } = makeSvc({ disputeEvidenceUrl: 'evidence/order-1-user.bin' });
      const result = await proofs.getDisputeEvidenceFile('order-1', USER_ADDR);
      expect(result.contentType).toBe('application/octet-stream');
      expect(result.ext).toBe('bin');
    });
    describe('while the filing is not yet signed on chain', () => {
      const FILED = { disputeBy: 'user', disputeAt: new Date(), disputeEvidenceUrl: 'evidence/order-1-user-0b9f3c1e-6a47-4c0e-9d52-1f2a3b4c5d6e.jpg' };

      it('the other party gets 404 for the file', async () => {
        const { proofs } = makeSvc({ ...FILED, status: 'FIAT_PAID' });
        await expect(proofs.getDisputeEvidenceFile('order-1', LP_ADDR)).rejects.toBeInstanceOf(NotFoundException);
      });

      it('the other party gets 404 for a draft left after the order settled', async () => {
        const { proofs } = makeSvc({ ...FILED, disputeBy: 'lp', status: 'RELEASED' });
        await expect(proofs.getDisputeEvidenceFile('order-1', USER_ADDR)).rejects.toBeInstanceOf(NotFoundException);
      });

      it('the author and the admin still get the file', async () => {
        const { proofs } = makeSvc({ ...FILED, status: 'FIAT_PAID' });
        expect((await proofs.getDisputeEvidenceFile('order-1', USER_ADDR)).key).toBe(FILED.disputeEvidenceUrl);
        expect((await proofs.getDisputeEvidenceFile('order-1', ADMIN_ADDR)).key).toBe(FILED.disputeEvidenceUrl);
      });

      it('once the dispute is on chain the other party gets the file', async () => {
        const { proofs } = makeSvc({ ...FILED, status: 'DISPUTED', onChainDisputedBy: USER_ADDR });
        expect((await proofs.getDisputeEvidenceFile('order-1', LP_ADDR)).key).toBe(FILED.disputeEvidenceUrl);
      });

      it('a file stored under the old name is still read', async () => {
        const { proofs } = makeSvc({ disputeBy: 'user', status: 'DISPUTED', onChainDisputedBy: USER_ADDR, disputeEvidenceUrl: 'evidence/order-1-user.jpg' });
        expect((await proofs.getDisputeEvidenceFile('order-1', LP_ADDR)).key).toBe('evidence/order-1-user.jpg');
      });
    });
  });

  describe('uploadDisputeEvidence', () => {
    it('order not found → 404', async () => {
      const { svc, tx, proofs, prisma } = makeSvc();
      prisma.order.findUnique.mockResolvedValueOnce(null);
      await expect(proofs.uploadDisputeEvidence('order-1', USER_ADDR, jpgFile())).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('a non-party (neither user nor LP) is forbidden', async () => {
      const { svc, tx, proofs } = makeSvc({ status: 'FIAT_PAID' });
      await expect(proofs.uploadDisputeEvidence('order-1', STRANGER_ADDR, jpgFile())).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('FIAT_PAID: the user may upload evidence, order is left untouched', async () => {
      const { svc, tx, proofs, prisma } = makeSvc({ status: 'FIAT_PAID' });
      const result = await proofs.uploadDisputeEvidence('order-1', USER_ADDR, jpgFile());
      expect(result.evidence_url).toMatch(/^evidence\/order-1-user-[0-9a-f-]{36}\.jpg$/);
      expect(prisma.order.update).not.toHaveBeenCalled();
      expect(prisma.order.updateMany).not.toHaveBeenCalled();
    });

    it('FIAT_PAID: the LP may also upload evidence', async () => {
      const { svc, tx, proofs } = makeSvc({ status: 'FIAT_PAID' });
      const result = await proofs.uploadDisputeEvidence('order-1', LP_ADDR, jpgFile());
      expect(result.evidence_url).toMatch(/^evidence\/order-1-lp-[0-9a-f-]{36}\.jpg$/);
    });

    describe('after settlement the holder of the USDC may not upload evidence', () => {
      const settled = { settledAt: new Date() };

      it('WITHDRAW RELEASED: the provider holds the USDC, is refused, and nothing is stored', async () => {
        const { proofs, storage } = makeSvc({ status: 'RELEASED', ...settled });
        const put = jest.spyOn(storage, 'putObject');
        await expect(proofs.uploadDisputeEvidence('order-1', LP_ADDR, jpgFile())).rejects.toThrow(DISPUTE_HOLDER('order-1'));
        expect(put).not.toHaveBeenCalled();
        expect(storage.size()).toBe(0);
      });

      it('WITHDRAW REFUNDED: the user holds the USDC, is refused, and nothing is stored', async () => {
        const { proofs, storage } = makeSvc({ status: 'REFUNDED', ...settled });
        const put = jest.spyOn(storage, 'putObject');
        await expect(proofs.uploadDisputeEvidence('order-1', USER_ADDR, jpgFile())).rejects.toThrow(DISPUTE_HOLDER('order-1'));
        expect(put).not.toHaveBeenCalled();
      });

      it('TOP_UP RELEASED: the user holds the USDC and is refused', async () => {
        const { proofs, storage } = makeSvc({ flow: 'TOP_UP', status: 'RELEASED', ...settled });
        const put = jest.spyOn(storage, 'putObject');
        await expect(proofs.uploadDisputeEvidence('order-1', USER_ADDR, jpgFile())).rejects.toThrow(DISPUTE_HOLDER('order-1'));
        expect(put).not.toHaveBeenCalled();
      });

      it('TOP_UP REFUNDED: the provider holds the USDC and is refused', async () => {
        const { proofs, storage } = makeSvc({ flow: 'TOP_UP', status: 'REFUNDED', ...settled });
        const put = jest.spyOn(storage, 'putObject');
        await expect(proofs.uploadDisputeEvidence('order-1', LP_ADDR, jpgFile())).rejects.toThrow(DISPUTE_HOLDER('order-1'));
        expect(put).not.toHaveBeenCalled();
      });

      it('the guard reads the refreshed order: the row says FIAT_PAID, the chain says RELEASED, and the user who now holds the USDC is refused', async () => {
        const nowSecs = Math.floor(Date.now() / 1000);
        const row = makeOrder({ flow: 'TOP_UP', status: 'FIAT_PAID' });
        const { proofs, storage } = makeSvc(
          { flow: 'TOP_UP', status: 'FIAT_PAID' },
          {
            stellarOverrides: {
              getTradeStatus: jest.fn().mockResolvedValue(
                onChainTradeFor(row, 'RELEASED', { settledAt: nowSecs, postSettleDeadline: BigInt(nowSecs + 3600) }),
              ),
            },
          },
        );
        const put = jest.spyOn(storage, 'putObject');
        await expect(proofs.uploadDisputeEvidence('order-1', USER_ADDR, jpgFile())).rejects.toThrow(DISPUTE_HOLDER('order-1'));
        expect(put).not.toHaveBeenCalled();
      });

      it('the party who does not hold the USDC still uploads', async () => {
        const a = makeSvc({ status: 'RELEASED', ...settled });
        await expect(a.proofs.uploadDisputeEvidence('order-1', USER_ADDR, jpgFile())).resolves.toBeDefined();
        const b = makeSvc({ status: 'REFUNDED', ...settled });
        await expect(b.proofs.uploadDisputeEvidence('order-1', LP_ADDR, jpgFile())).resolves.toBeDefined();
        const c = makeSvc({ flow: 'TOP_UP', status: 'RELEASED', ...settled });
        await expect(c.proofs.uploadDisputeEvidence('order-1', LP_ADDR, jpgFile())).resolves.toBeDefined();
        const d = makeSvc({ flow: 'TOP_UP', status: 'REFUNDED', ...settled });
        await expect(d.proofs.uploadDisputeEvidence('order-1', USER_ADDR, jpgFile())).resolves.toBeDefined();
      });
    });

    const OWN = /^evidence\/order-1-user-[0-9a-f-]{36}\.jpg$/;

    it('FIAT_PAID: the name of an upload is its own, never the party key alone', async () => {
      const { proofs } = makeSvc({ status: 'FIAT_PAID' });
      const result = await proofs.uploadDisputeEvidence('order-1', USER_ADDR, jpgFile());
      expect(result.evidence_url).toMatch(OWN);
    });

    it('a second upload by the SAME party leaves the first file where it was, with its bytes', async () => {
      const { proofs, storage } = makeSvc({ status: 'FIAT_PAID' });
      const first = await proofs.uploadDisputeEvidence('order-1', USER_ADDR, jpgFile());
      const second = await proofs.uploadDisputeEvidence('order-1', USER_ADDR, {
        buffer: PNG,
        mimetype: 'image/png',
        size: PNG.length,
      });
      expect(second.evidence_url).not.toBe(first.evidence_url);
      expect(storage.contentOf(first.evidence_url)!.equals(JPG)).toBe(true);
      expect(storage.contentOf(second.evidence_url)!.equals(PNG)).toBe(true);
      expect(storage.keysWithPrefix('evidence/order-1-user-')).toHaveLength(2);
    });

    it('two uploads at the same moment land under two names', async () => {
      const { proofs, storage } = makeSvc({ status: 'FIAT_PAID' });
      const [a, b] = await Promise.all([
        proofs.uploadDisputeEvidence('order-1', USER_ADDR, jpgFile()),
        proofs.uploadDisputeEvidence('order-1', USER_ADDR, jpgFile()),
      ]);
      expect(a.evidence_url).not.toBe(b.evidence_url);
      expect(storage.keysWithPrefix('evidence/order-1-user-')).toHaveLength(2);
    });

    it('an upload after the verdict leaves the bytes behind the audited name unchanged', async () => {
      const { proofs, storage } = makeSvc({ status: 'RELEASED', settledAt: new Date(Date.now() - 60_000) });
      const audited = await proofs.uploadDisputeEvidence('order-1', USER_ADDR, jpgFile());
      const bytesBefore = Buffer.from(storage.contentOf(audited.evidence_url)!);

      await proofs.uploadDisputeEvidence('order-1', USER_ADDR, {
        buffer: PNG,
        mimetype: 'image/png',
        size: PNG.length,
      });
      await proofs.uploadDisputeEvidence('order-1', USER_ADDR, jpgFile({ buffer: Buffer.concat([JPG, Buffer.from('x')]) }));

      expect(storage.contentOf(audited.evidence_url)!.equals(bytesBefore)).toBe(true);
      expect(storage.contentOf(audited.evidence_url)!.equals(JPG)).toBe(true);
    });

    it('evidence uploaded by the user and by the LP are separate objects — neither overwrites the other', async () => {
      const { proofs, storage } = makeSvc({ status: 'FIAT_PAID' });

      const userResult = await proofs.uploadDisputeEvidence('order-1', USER_ADDR, jpgFile());
      const lpResult = await proofs.uploadDisputeEvidence('order-1', LP_ADDR, jpgFile());

      expect(userResult.evidence_url).toMatch(OWN);
      expect(lpResult.evidence_url).toMatch(/^evidence\/order-1-lp-/);
      expect(storage.has(userResult.evidence_url)).toBe(true);
      expect(storage.has(lpResult.evidence_url)).toBe(true);
    });

    describe('the cap on objects for one order, party and round', () => {
      const fill = async (storage: any, n: number, prefix = 'evidence/order-1-user-') => {
        for (let i = 0; i < n; i++) await storage.putObject(`${prefix}${i}.jpg`, JPG, 'image/jpeg');
      };

      it('the cap is ten', () => {
        expect(EVIDENCE_OBJECT_CAP).toBe(10);
      });

      it('the tenth object is accepted', async () => {
        const { proofs, storage } = makeSvc({ status: 'FIAT_PAID' });
        await fill(storage, EVIDENCE_OBJECT_CAP - 1);
        await expect(proofs.uploadDisputeEvidence('order-1', USER_ADDR, jpgFile())).resolves.toBeDefined();
      });

      it('the eleventh is refused with 409 and nothing is stored', async () => {
        const { proofs, storage } = makeSvc({ status: 'FIAT_PAID' });
        await fill(storage, EVIDENCE_OBJECT_CAP);
        const before = storage.size();
        await expect(proofs.uploadDisputeEvidence('order-1', USER_ADDR, jpgFile())).rejects.toThrow(
          'You have already sent a file 10 times for this dispute, which is the limit, so nothing was sent now. Remove the file and submit your text without it.',
        );
        expect(storage.size()).toBe(before);
      });

      it('the other party and the next round have their own count', async () => {
        const { proofs, storage } = makeSvc({ status: 'FIAT_PAID' });
        await fill(storage, EVIDENCE_OBJECT_CAP);
        await expect(proofs.uploadDisputeEvidence('order-1', LP_ADDR, jpgFile())).resolves.toBeDefined();
        const closed = makeSvc({ status: 'FIAT_PAID', disputeClosedAt: new Date(1_700_000_000_000) });
        await fill(closed.storage, EVIDENCE_OBJECT_CAP);
        await expect(closed.proofs.uploadDisputeEvidence('order-1', USER_ADDR, jpgFile())).resolves.toBeDefined();
      });

      it('the count comes before the file is read: a full prefix refuses a bad file with 409', async () => {
        const { proofs, storage } = makeSvc({ status: 'FIAT_PAID' });
        await fill(storage, EVIDENCE_OBJECT_CAP);
        await expect(
          proofs.uploadDisputeEvidence('order-1', USER_ADDR, jpgFile({ buffer: Buffer.from('garbage') })),
        ).rejects.toBeInstanceOf(ConflictException);
      });

      it('a stranger is refused before anything is counted, and a status that cannot be disputed likewise', async () => {
        const { proofs, storage } = makeSvc({ status: 'FIAT_PAID' });
        const list = jest.spyOn(storage, 'listKeys');
        await expect(proofs.uploadDisputeEvidence('order-1', STRANGER_ADDR, jpgFile())).rejects.toBeInstanceOf(
          ForbiddenException,
        );
        const funded = makeSvc({ status: 'FUNDED' });
        const list2 = jest.spyOn(funded.storage, 'listKeys');
        await expect(funded.proofs.uploadDisputeEvidence('order-1', USER_ADDR, jpgFile())).rejects.toBeInstanceOf(
          ConflictException,
        );
        expect(list).not.toHaveBeenCalled();
        expect(list2).not.toHaveBeenCalled();
      });

      it('a listing that fails answers 503 and stores nothing', async () => {
        const { proofs, storage } = makeSvc({ status: 'FIAT_PAID' });
        jest.spyOn(storage, 'listKeys').mockRejectedValue(new Error('down'));
        await expect(proofs.uploadDisputeEvidence('order-1', USER_ADDR, jpgFile())).rejects.toBeInstanceOf(
          ServiceUnavailableException,
        );
        expect(storage.size()).toBe(0);
      });

      it('the route has its own tight request limit, like POST /dispute', () => {
        const handler = OrderController.prototype.uploadDisputeEvidence;
        expect(Reflect.getMetadata('THROTTLER:LIMITdefault', handler)).toBe(10);
        expect(Reflect.getMetadata('THROTTLER:TTLdefault', handler)).toBe(60_000);
      });

      it('a payment proof re-upload still removes the file it replaces', async () => {
        const { proofs, storage } = makeSvc({ status: 'FUNDED' });
        const first = await proofs.uploadProof('order-1', LP_ADDR, jpgFile());
        const key1 = first.proof_url as string;
        await proofs.uploadProof('order-1', LP_ADDR, jpgFile());
        expect(storage.has(key1)).toBe(false);
      });
    });

    describe('the viewer each order read passes to the serializer', () => {
      const DRAFT_BY_USER = { status: 'FIAT_PAID', disputeBy: 'user', disputeReason: 'WRONG_AMOUNT', disputeNote: 'unsigned words', disputeAt: new Date() };

      it('GET /orders/:id: the other party gets no draft, the author does', async () => {
        const { svc } = makeSvc({ ...DRAFT_BY_USER, lp: { id: 'lp1', stellarAddress: LP_ADDR, status: 'APPROVED', createdAt: new Date() } });
        expect((await svc.getOrder('order-1', LP_ADDR)).dispute_note).toBeNull();
        expect((await svc.getOrder('order-1', USER_ADDR)).dispute_note).toBe('unsigned words');
      });

      it('GET /lp/assignments: the provider gets no draft the user filed', async () => {
        const { svc, prisma } = makeSvc();
        prisma.lp.findUnique.mockResolvedValue({ id: 'lp1', stellarAddress: LP_ADDR, status: 'APPROVED' });
        prisma.order.findMany.mockResolvedValueOnce([makeOrder(DRAFT_BY_USER)]);
        const rows = await svc.listLpAssignments(LP_ADDR);
        expect(rows).toHaveLength(1);
        expect(rows[0].order.dispute_note).toBeNull();
        expect(rows[0].order.dispute_evidence_url).toBeNull();
      });

      it('GET /orders: the user does not get a draft the provider filed', async () => {
        const { svc, prisma } = makeSvc();
        prisma.order.findMany.mockResolvedValueOnce([
          makeOrder({ ...DRAFT_BY_USER, disputeBy: 'lp', disputeNote: 'provider draft' }),
        ]);
        const list = await svc.listOrders(USER_ADDR);
        expect(list[0].dispute_note).toBeNull();
      });
    });

    it('RELEASED within the post-settle window → allowed', async () => {
      const { svc, tx, proofs } = makeSvc({ status: 'RELEASED', settledAt: new Date(Date.now() - 60_000) });
      const result = await proofs.uploadDisputeEvidence('order-1', USER_ADDR, jpgFile());
      expect(result.evidence_url).toMatch(/^evidence\//);
    });

    it('RELEASED past the post-settle window → 409', async () => {
      const { svc, tx, proofs } = makeSvc({ status: 'RELEASED', settledAt: new Date(Date.now() - 999 * 60 * 60 * 1000) });
      await expect(proofs.uploadDisputeEvidence('order-1', USER_ADDR, jpgFile())).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('a status that is never disputable (e.g. FUNDED) → 409', async () => {
      const { svc, tx, proofs } = makeSvc({ status: 'FUNDED' });
      await expect(proofs.uploadDisputeEvidence('order-1', USER_ADDR, jpgFile())).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('mismatched Content-Type → 400, even for an otherwise-eligible party/status', async () => {
      const { svc, tx, proofs } = makeSvc({ status: 'FIAT_PAID' });
      await expect(
        proofs.uploadDisputeEvidence('order-1', USER_ADDR, { buffer: PNG, mimetype: 'image/jpeg', size: PNG.length }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('uploadDisputeEvidence after a closed round', () => {
    it('stores the new round\'s file under a key carrying the marker and leaves the earlier round\'s file untouched', async () => {
      const closedAt = new Date(1_700_000_000_000);
      const { proofs, storage } = makeSvc({ status: 'FIAT_PAID', disputeClosedAt: closedAt });
      await storage.putObject('evidence/order-1-user.jpg', JPG, 'image/jpeg');

      const result = await proofs.uploadDisputeEvidence('order-1', USER_ADDR, jpgFile());

      expect(result.evidence_url).toMatch(/^evidence\/order-1-user-1700000000000-[0-9a-f-]{36}\.jpg$/);
      expect(storage.has('evidence/order-1-user.jpg')).toBe(true);
      expect(storage.has(result.evidence_url)).toBe(true);
    });
  });

  describe('buildMarkFiatPaidTx — requireProof gate', () => {
    it('requireProof=true, LP-pays-fiat (WITHDRAW), no proof uploaded → 400', async () => {
      const { svc, tx, proofs } = makeSvc({ status: 'FUNDED', proofUrl: null }, { configOverrides: { requireProof: true } });
      await expect(tx.buildMarkFiatPaidTx('order-1', LP_ADDR)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('requireProof=true, LP-pays-fiat (WITHDRAW), proof already uploaded → succeeds', async () => {
      const { svc, tx, proofs } = makeSvc(
        { status: 'FUNDED', proofUrl: 'proofs/abc.jpg' },
        { configOverrides: { requireProof: true } },
      );
      const result = await tx.buildMarkFiatPaidTx('order-1', LP_ADDR);
      expect(result.xdr).toBe('x');
    });

    it('requireProof=false → succeeds even with no proof uploaded', async () => {
      const { svc, tx, proofs } = makeSvc({ status: 'FUNDED', proofUrl: null }, { configOverrides: { requireProof: false } });
      const result = await tx.buildMarkFiatPaidTx('order-1', LP_ADDR);
      expect(result.xdr).toBe('x');
    });

    it('TOP_UP is never gated by requireProof — the USER (fiat payer) may mark paid with no proofUrl at all', async () => {
      const { svc, tx, proofs } = makeSvc(
        {
          flow: 'TOP_UP',
          status: 'FUNDED',
          proofUrl: null,
          lp: { stellarAddress: LP_ADDR, status: 'APPROVED' },
          lpId: 'lp1',
        },
        { configOverrides: { requireProof: true } },
      );
      const result = await tx.buildMarkFiatPaidTx('order-1', USER_ADDR);
      expect(result.xdr).toBe('x');
    });
  });
});
