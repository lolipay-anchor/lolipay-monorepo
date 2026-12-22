import { providerStoodDown } from '../lp/lp-standing';
import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AppConfigService } from '../config/app-config.service';
import { ObjectStorageService } from '../storage/object-storage.service';
import {
  OrderStatusService,
  REFRESH_FROM_CHAIN_STATUSES,
  PRE_CHAIN_STATUSES,
  settlementFieldsFrom,
  disputeUnchecked,
} from './order-status.service';
import { EVIDENCE_NEEDS_SUPPORT, EVIDENCE_NOT_NOW } from './evidence-upload.sentences';
import { PROOF_NOT_RECORDED, PROOF_NOT_WAITING, PROOF_TIME_OVER, PROOF_UNCHECKED } from './proof-upload.sentences';
import { requireLp } from './order.params';
import {
  sniffFileType,
  newProofKey,
  EXT_CONTENT_TYPE,
  UploadedFileLike,
} from './upload.util';
import { UploadProofDto } from './dto/upload-proof.dto';
import { canDispute, canSeeFiling, EVIDENCE_OBJECT_CAP, evidenceKeyFor, evidenceUploadKey } from './dispute.util';
import { serializeOrderBase } from './order.serialize';
import { StellarReadService } from '../stellar/stellar-read.service';
import { assertResolverMayRead } from '../auth/resolver-scope';
import { disputeTimeFrom } from './order-status.service';
import {
  STATEMENT_ALREADY_SAVED,
  STATEMENT_ANOTHER_ROUND,
  STATEMENT_FILE_NOT_STORED,
  STATEMENT_NO_LONGER,
  STATEMENT_UNCONFIRMED,
} from './dispute-statement.sentences';

const ROUND_CLOCK_TOLERANCE_MS = 60_000;

const EVIDENCE_LIMIT_SENTENCE =
  'You have already sent a file 10 times for this dispute, which is the limit, so nothing was sent now. Remove the file and submit your text without it.';

@Injectable()
export class OrderProofService {
  private readonly log = new Logger('OrderProofService');

  constructor(
    private prisma: PrismaService,
    private cfg: AppConfigService,
    private storage: ObjectStorageService,
    private status: OrderStatusService,
    private chain: StellarReadService,
  ) {}

  private async admitResolver(
    order: { id: string; disputeAt?: Date | null; contractId?: string | null },
    callerAddress: string,
    kind: string,
  ): Promise<void> {
    await assertResolverMayRead(this.chain, order, this.status.contractIdFor(order), callerAddress);
    this.log.log(`resolver ${callerAddress} read the ${kind} of order ${order.id}`);
  }

  async uploadProof(
    orderId: string,
    callerAddress: string,
    file: UploadedFileLike | undefined,
    meta: UploadProofDto = {},
  ) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId }, include: { lp: true } });
    if (!order) throw new NotFoundException('order not found');

    const lp = requireLp(order);
    if (callerAddress !== lp.stellarAddress) {
      throw new ForbiddenException('only the assigned LP may upload payment proof for this order');
    }

    if (order.flow === 'TOP_UP') {
      throw new BadRequestException(
        'payment proof upload does not apply to TOP_UP orders — the user pays fiat there, not the LP',
      );
    }

    const currentOrder = await this.status.refreshOrderStatus(orderId, order);
    if (!['MATCHED', 'AWAITING_ONCHAIN', 'FUNDED'].includes(currentOrder.status)) {
      throw new ConflictException(PROOF_NOT_WAITING(orderId));
    }
    let live;
    try {
      live = await this.chain.getTradeStatusStrict(this.status.contractIdFor(currentOrder), currentOrder.tradeId);
    } catch {
      throw new ServiceUnavailableException(PROOF_UNCHECKED(orderId));
    }
    if (!live) {
      throw PRE_CHAIN_STATUSES.includes(currentOrder.status)
        ? new ConflictException(PROOF_NOT_WAITING(orderId))
        : new ServiceUnavailableException(PROOF_UNCHECKED(orderId));
    }
    if (live.status !== 'FUNDED') {
      throw new ConflictException(PROOF_NOT_WAITING(orderId));
    }
    if (currentOrder.status !== 'FUNDED') {
      if (!(await this.status.tradeBindsToOrder(live, currentOrder))) {
        throw new ConflictException(PROOF_NOT_WAITING(orderId));
      }
      if (BigInt(Math.floor(Date.now() / 1000)) > currentOrder.confirmDeadline) {
        throw new ConflictException(PROOF_TIME_OVER(orderId));
      }
      throw new ConflictException(PROOF_NOT_RECORDED(orderId));
    }
    if (BigInt(Math.floor(Date.now() / 1000)) > currentOrder.confirmDeadline) {
      throw new ConflictException(PROOF_TIME_OVER(orderId));
    }

    const rrn = meta.rrn ? meta.rrn.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || null : null;

    let proofAmount: bigint | null = null;
    if (meta.paidAmount != null) {
      if (!/^[1-9][0-9]{0,14}$/.test(meta.paidAmount)) {
        throw new BadRequestException('paidAmount must be a positive integer (base units)');
      }
      proofAmount = BigInt(meta.paidAmount);
    }
    const proofPaidAt = meta.paidAt != null ? new Date(meta.paidAt) : null;
    if (proofPaidAt && Number.isNaN(proofPaidAt.getTime())) {
      throw new BadRequestException('paidAt must be a valid timestamp');
    }

    if (proofPaidAt) {
      if (proofPaidAt.getTime() > Date.now() + 5 * 60_000) {
        throw new BadRequestException('payment time cannot be in the future');
      }
      if (proofPaidAt.getTime() < new Date(order.createdAt).getTime()) {
        throw new BadRequestException('payment time cannot predate the order');
      }
    }

    if (rrn) {
      const clash = await this.prisma.order.findFirst({
        where: { proofRrn: rrn, lpId: order.lpId, id: { not: orderId } },
        select: { id: true },
      });
      if (clash) {
        throw new ConflictException('this payment reference has already been used for another order');
      }
    }

    const previousProofUrl: string | null = currentOrder.proofUrl ?? null;

    const relativePath = await this.sniffAndStore(file, 'proofs');

    let claimed: { count: number };
    try {
      claimed = await this.prisma.order.updateMany({
        where: { id: orderId, status: 'FUNDED', proofUrl: previousProofUrl },
        data: {
          proofUrl: relativePath,
          proofUploadedAt: new Date(),
          proofRrn: rrn,
          proofAmount,
          proofPaidAt,
        },
      });
    } catch (e) {
      await this.storage.removeObject(relativePath);
      if ((e as { code?: string })?.code === 'P2002') {
        throw new ConflictException('this payment reference has already been used for another order');
      }
      throw e;
    }
    if (claimed.count === 0) {
      await this.storage.removeObject(relativePath);
      throw new ConflictException('order must be FUNDED to upload payment proof');
    }

    if (previousProofUrl) await this.storage.removeObject(previousProofUrl);

    const updated = await this.prisma.order.findUnique({ where: { id: orderId } });
    return serializeOrderBase(updated!, undefined, 'lp');
  }

  async getProofFile(
    orderId: string,
    callerAddress: string,
    role?: string,
  ): Promise<{ key: string; contentType: string; ext: string }> {
    const order = await this.prisma.order.findUnique({ where: { id: orderId }, include: { lp: true } });
    if (!order) throw new NotFoundException('order not found');

    const isUser = order.userAddress === callerAddress;
    const isApprovedLp = order.lp?.stellarAddress === callerAddress && order.lp.status === 'APPROVED';
    const isAdmin = this.cfg.adminAddresses.includes(callerAddress);
    if (role === 'resolver') {
      await this.admitResolver(order, callerAddress, 'payment proof');
    } else if (!isUser && !isApprovedLp && !isAdmin) {
      throw new ForbiddenException('not authorized to view this order’s payment proof');
    }

    if (!order.proofUrl) throw new NotFoundException('no payment proof uploaded for this order');

    const ext = order.proofUrl.split('.').pop() ?? '';
    const contentType = EXT_CONTENT_TYPE[ext] ?? 'application/octet-stream';
    return { key: order.proofUrl, contentType, ext };
  }

  async getDisputeEvidenceFile(
    orderId: string,
    callerAddress: string,
    role?: string,
    statement?: 'user' | 'lp',
  ): Promise<{ key: string; contentType: string; ext: string }> {
    const order = await this.prisma.order.findUnique({ where: { id: orderId }, include: { lp: true } });
    if (!order) throw new NotFoundException('order not found');

    const isUser = order.userAddress === callerAddress;
    const orderIsDisputed = order.disputeAt != null;
    const isPartyLp =
      order.lp?.stellarAddress === callerAddress &&
      (orderIsDisputed || !(await providerStoodDown(this.prisma, order.lp.id)));
    const isAdmin = this.cfg.adminAddresses.includes(callerAddress);
    if (role === 'resolver') {
      await this.admitResolver(order, callerAddress, 'dispute evidence');
    } else if (!isUser && !isPartyLp && !isAdmin) {
      throw new ForbiddenException('not authorized to view this order’s dispute evidence');
    }

    if (statement) {
      const stored = statement === 'user' ? order.disputeUserStatementFile : order.disputeLpStatementFile;
      if (!stored) throw new NotFoundException('no file was sent with this statement');
      const sExt = stored.split('.').pop() ?? '';
      return { key: stored, contentType: EXT_CONTENT_TYPE[sExt] ?? 'application/octet-stream', ext: sExt };
    }

    if (!order.disputeEvidenceUrl) throw new NotFoundException('no dispute evidence uploaded for this order');

    const viewer = isAdmin ? 'admin' : isUser ? 'user' : isPartyLp ? 'lp' : undefined;
    if (!canSeeFiling(order, viewer)) {
      throw new NotFoundException('no dispute evidence uploaded for this order');
    }

    const ext = order.disputeEvidenceUrl.split('.').pop() ?? '';
    const contentType = EXT_CONTENT_TYPE[ext] ?? 'application/octet-stream';
    return { key: order.disputeEvidenceUrl, contentType, ext };
  }

  async saveDisputeStatement(
    orderId: string,
    callerAddress: string,
    note: string,
    file: UploadedFileLike | undefined,
  ): Promise<{ saved: true }> {
    const order = await this.prisma.order.findUnique({ where: { id: orderId }, include: { lp: true } });
    if (!order) throw new NotFoundException('order not found');
    const isUser = order.userAddress === callerAddress;
    if (!isUser && order.lp?.stellarAddress !== callerAddress) {
      throw new ForbiddenException('only a trade party may add a statement to this dispute');
    }
    const side: 'user' | 'lp' = isUser ? 'user' : 'lp';
    const textCol = side === 'user' ? 'disputeUserStatement' : 'disputeLpStatement';
    const fileCol = side === 'user' ? 'disputeUserStatementFile' : 'disputeLpStatementFile';
    if (order[textCol] != null) throw new ConflictException(STATEMENT_ALREADY_SAVED(orderId));

    const unconfirmed = () => new ServiceUnavailableException(STATEMENT_UNCONFIRMED(orderId));
    let onChain;
    try {
      onChain = await this.chain.getTradeStatusStrict(this.status.contractIdFor(order), order.tradeId);
    } catch {
      throw unconfirmed();
    }
    if (!onChain || (onChain.status === 'DISPUTED' && !onChain.resolverDeadline)) throw unconfirmed();
    if (onChain.status !== 'DISPUTED') throw new ConflictException(STATEMENT_NO_LONGER);
    const chainAt = disputeTimeFrom(onChain).disputeAt;
    if (!chainAt) throw unconfirmed();
    if (order.disputeAt && chainAt.getTime() - order.disputeAt.getTime() > ROUND_CLOCK_TOLERANCE_MS) throw unconfirmed();
    if (order.status !== 'DISPUTED') throw new ConflictException(STATEMENT_NO_LONGER);

    let key: string | null = null;
    if (file) {
      const sniffed = this.sniffOrThrow(file);
      key = newProofKey('evidence', sniffed.ext);
      try {
        await this.storage.putObject(key, file.buffer, sniffed.mime);
      } catch {
        throw new ServiceUnavailableException(STATEMENT_FILE_NOT_STORED);
      }
    }

    const written = await this.prisma.order.updateMany({
      where: {
        id: orderId,
        status: 'DISPUTED',
        ...(order.disputeAt ? { disputeAt: order.disputeAt } : { OR: [{ disputeAt: null }, { disputeAt: chainAt }] }),
        [textCol]: null,
      },
      data: { [textCol]: note.trim(), [fileCol]: key, ...(order.disputeAt ? {} : { disputeAt: chainAt }) },
    });
    if (written.count === 0) {
      if (key) await this.storage.removeObject(key).catch(() => undefined);
      const now = await this.prisma.order.findUnique({ where: { id: orderId } });
      if (!now || now.status !== 'DISPUTED') throw new ConflictException(STATEMENT_NO_LONGER);
      const expectedAt = order.disputeAt ? order.disputeAt.getTime() : null;
      const moved = expectedAt === null
        ? now.disputeAt !== null && now.disputeAt.getTime() !== chainAt.getTime()
        : now.disputeAt?.getTime() !== expectedAt;
      if (moved) throw new ConflictException(STATEMENT_ANOTHER_ROUND);
      if (now[textCol] != null) throw new ConflictException(STATEMENT_ALREADY_SAVED(orderId));
      throw new ConflictException(STATEMENT_ANOTHER_ROUND);
    }
    return { saved: true };
  }

  async uploadDisputeEvidence(
    orderId: string,
    callerAddress: string,
    file: UploadedFileLike | undefined,
  ): Promise<{ evidence_url: string }> {
    const order = await this.prisma.order.findUnique({ where: { id: orderId }, include: { lp: true } });
    if (!order) throw new NotFoundException('order not found');

    const isUser = order.userAddress === callerAddress;
    const isLp = order.lp?.stellarAddress === callerAddress;
    if (!isUser && !isLp) {
      throw new ForbiddenException('only a trade party may upload dispute evidence for this order');
    }

    const role: 'user' | 'lp' = isUser ? 'user' : 'lp';
    const refreshed = await this.status.withPostSettleDeadline(await this.status.refreshOrderStatus(orderId, order));
    if (!REFRESH_FROM_CHAIN_STATUSES.includes(refreshed.status) && !canDispute(refreshed)) {
      throw new ConflictException(EVIDENCE_NOT_NOW(orderId));
    }
    if (PRE_CHAIN_STATUSES.includes(refreshed.status)) {
      const probe = await this.chain
        .getTradeStatusStrict(this.status.contractIdFor(refreshed), refreshed.tradeId)
        .catch(() => {
          throw disputeUnchecked(orderId);
        });
      if (probe === null) throw new ConflictException(EVIDENCE_NOT_NOW(orderId));
      if (probe && !(await this.status.tradeBindsToOrder(probe, refreshed))) {
        throw new ConflictException(EVIDENCE_NEEDS_SUPPORT(orderId));
      }
    }
    const live = await this.status.assertCallerMayRaise(refreshed, role);
    if (!(await this.status.tradeBindsToOrder(live, refreshed))) throw new ConflictException(EVIDENCE_NEEDS_SUPPORT(orderId));
    const currentOrder = await this.status.withPostSettleDeadline({
      ...refreshed,
      status: live.status,
      ...settlementFieldsFrom(live),
    });
    if (!canDispute(currentOrder)) {
      throw new ConflictException(EVIDENCE_NOT_NOW(orderId));
    }
    const closedAt = currentOrder.disputeClosedAt ?? null;
    let existing: string[];
    try {
      existing = await this.storage.listKeys(`evidence/${evidenceKeyFor(orderId, role, closedAt)}-`);
    } catch {
      throw new ServiceUnavailableException('could not check the stored files, retry');
    }
    if (existing.length >= EVIDENCE_OBJECT_CAP) {
      throw new ConflictException(EVIDENCE_LIMIT_SENTENCE);
    }

    const sniffed = this.sniffOrThrow(file);
    const relativePath = evidenceUploadKey(orderId, role, closedAt, sniffed.ext);
    try {
      await this.storage.putObject(relativePath, file!.buffer, sniffed.mime);
    } catch {
      throw new ServiceUnavailableException('could not store the uploaded file, retry');
    }
    return { evidence_url: relativePath };
  }

  private async sniffAndStore(
    file: UploadedFileLike | undefined,
    kind: 'proofs' | 'evidence',
  ): Promise<string> {
    const sniffed = this.sniffOrThrow(file);
    const key = newProofKey(kind, sniffed.ext);
    try {
      await this.storage.putObject(key, file!.buffer, sniffed.mime);
    } catch {
      throw new ServiceUnavailableException('could not store the uploaded file, retry');
    }
    return key;
  }

  private sniffOrThrow(file: UploadedFileLike | undefined): { mime: string; ext: string } {
    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new BadRequestException('a file is required');
    }
    const sniffed = sniffFileType(file.buffer);
    if (!sniffed) {
      throw new BadRequestException('unsupported or unrecognized file type (allowed: jpg, png, webp, pdf)');
    }
    if (file.mimetype !== sniffed.mime) {
      throw new BadRequestException('file content does not match its declared Content-Type');
    }
    return sniffed;
  }
}
