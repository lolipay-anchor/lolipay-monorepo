import { isHereNow } from '../lp/presence';
import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
  ServiceUnavailableException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import {
  LP_CAPACITY_LOST_SENTENCE,
  NO_PROVIDER_SENTENCE,
  PAYMENT_DESTINATION_BAD_CHARS_SENTENCE,
  PAYMENT_DESTINATION_MISSING_SENTENCE,
  PAYMENT_DESTINATION_TOO_LONG_SENTENCE,
  PAYMENT_DESTINATION_TOO_SHORT_SENTENCE,
  withInteractiveSentence,
} from '../sep24/interactive-sentence';
import {
  checkPaymentDestination,
  PAYMENT_DESTINATION_SECRET_KEY_SENTENCE,
  type PaymentDestinationProblem,
} from './payment-destination';
import { acceptedForFunds } from '../kyc/screening-requirement';
import { MAX_DISPUTE_WINDOW_SECS, signingDeadlineSecs } from '../config/contract-limits';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StellarReadService } from '../stellar/stellar-read.service';
import { MatchingService, matchableLpWhere } from '../matching/matching.service';
import { AppConfigService } from '../config/app-config.service';
import { MarketsService } from '../market/markets.service';
import { NotificationService } from '../notification/notification.service';
import { mapRoles, newTradeId, Flow, getFiatPayer } from './order.params';
import { serializeOrderBase } from './order.serialize';
import { recordAudit } from '../admin/admin-audit';
import { lpExposure } from './lp-exposure';
import { lockProviderCapacity } from '../lp/lp-stand-down';
import { providerStoodDown } from '../lp/lp-standing';
import { PRE_CHAIN_STATUSES, settlementFieldsFrom } from './order-status.service';
import { ConfigCache } from '../config/config-cache';
import {
  OrderStatusService,
  isAhead,
  chainWriteWhere,
  disputeTimeFrom,
  REFRESH_FROM_CHAIN_STATUSES,
} from './order-status.service';
import { OrderTxService } from './order-tx.service';
import { generateRef } from './ref.util';
import { canDispute, allowedDisputeReasons, isOwnEvidencePath, holderOf } from './dispute.util';
import { DISPUTE_CANNOT_OPEN, DISPUTE_HOLDER } from './dispute-statement.sentences';
import { ObjectStorageService } from '../storage/object-storage.service';
import { UserReputationService } from '../reputation/user-reputation.service';
import { PROVIDER_LOST_WHERE } from '../reputation/dispute-outcome';


export const MAX_REF_ATTEMPTS = 5;

const PAYMENT_DESTINATION_SENTENCES: Record<PaymentDestinationProblem, string> = {
  missing: PAYMENT_DESTINATION_MISSING_SENTENCE,
  too_long: PAYMENT_DESTINATION_TOO_LONG_SENTENCE,
  bad_chars: PAYMENT_DESTINATION_BAD_CHARS_SENTENCE,
  secret_key: PAYMENT_DESTINATION_SECRET_KEY_SENTENCE,
  too_short: PAYMENT_DESTINATION_TOO_SHORT_SENTENCE,
};

export function validatePaymentDestination(raw: unknown): string {
  const check = checkPaymentDestination(raw);
  if (check.ok) return check.value;
  const sentence = PAYMENT_DESTINATION_SENTENCES[check.problem];
  throw withInteractiveSentence(
    new BadRequestException(sentence),
    sentence,
  );
}

export const SLASH_DEADLINE_READ_MS = 2000;
const FUNDED_OR_LATER = ['FUNDED', 'FIAT_PAID', 'RELEASED', 'REFUNDED', 'DISPUTED'];
const OPEN_STATUSES = [...PRE_CHAIN_STATUSES, 'FUNDED', 'FIAT_PAID', 'DISPUTED'];

export interface CreateTradeParams {
  trade_id: string;
  usdc_provider: string;
  usdc_recipient: string;
  confirmer: string;
  usdc_amount: string;
  pay_deadline: number;
  confirm_deadline: number;
  dispute_deadline: number;
  platform_wallet: string;
  platform_fee_bps: number;
  lp_fee_bps: number;
}

@Injectable()
export class OrderService {
  private readonly log = new Logger('OrderService');

  constructor(
    private prisma: PrismaService,
    private stellar: StellarReadService,
    private matching: MatchingService,
    private cfg: AppConfigService,
    private markets: MarketsService,
    private notifications: NotificationService,
    private storage: ObjectStorageService,
    private userReputation: UserReputationService,
    private status: OrderStatusService,
    private tx: OrderTxService,
  ) {}

  private repCache = new Map<string, { val: Record<string, any>; at: number }>();
  private static REP_TTL_MS = 60_000;

  async getLpReputation(
    lpId: string,
    lp: { online: boolean; approvedAt: Date | null; createdAt: Date; disputesLost?: number; lastHeartbeatAt?: Date | null },
  ): Promise<Record<string, any>> {
    const now = Date.now();
    const cached = this.repCache.get(lpId);
    if (cached && now - cached.at < OrderService.REP_TTL_MS) {
      return { ...cached.val, online: lp.online, here_now: isHereNow(lp.lastHeartbeatAt ?? null) };
    }

    const [completed, refunded] = await Promise.all([
      this.prisma.order.count({
        where: {
          lpId,
          status: 'RELEASED',
          NOT: { OR: PROVIDER_LOST_WHERE },
        },
      }),
      this.prisma.order.count({
        where: { lpId, status: 'REFUNDED', flow: 'WITHDRAW' },
      }),
    ]);
    const concluded = completed + refunded;
    const val = {
      completed_trades: completed,
      completion_rate: concluded > 0 ? completed / concluded : null,
      disputes_lost: lp.disputesLost ?? 0,
      member_since: (lp.approvedAt ?? lp.createdAt).toISOString(),
    };
    this.repCache.set(lpId, { val, at: now });
    return { ...val, online: lp.online, here_now: isHereNow(lp.lastHeartbeatAt ?? null) };
  }

  private async providerRefused(lp: { personId?: string | null }): Promise<boolean> {
    if (!lp.personId) return false;
    const refused = await this.prisma.kycVerification.findFirst({
      where: { personId: lp.personId, status: 'REJECTED' },
    });
    return !!refused;
  }

  private async identityVerified(
    personId: string,
    db: {
      kycVerification: {
        findFirst: (a: any) => Promise<any>;
      };
    },
  ): Promise<boolean> {
    if (!personId) return false;
    const verification = await db.kycVerification.findFirst({
      where: { personId, ...acceptedForFunds(this.cfg.kycRequireAml) },
    });
    if (!verification) return false;
    const refused = await db.kycVerification.findFirst({
      where: { personId, status: 'REJECTED' },
    });
    return !refused;
  }

  private async assertIdentityVerified(
    personId: string,
    db: {
      kycVerification: {
        findFirst: (a: any) => Promise<any>;
      };
    },
  ): Promise<void> {
    if (!(await this.identityVerified(personId, db))) {
      throw new ForbiddenException(
        'identity verification is required before a trade can be opened',
      );
    }
  }

  async createFromQuote(
    userAddress: string,
    quoteId: string,
    userPaymentMethod?: string,
  ) {
    const quote = await this.prisma.quote.findUnique({ where: { id: quoteId } });
    if (!quote) throw new NotFoundException('quote not found');
    if (quote.userAddress !== userAddress) throw new ForbiddenException('quote does not belong to you');
    if (new Date() > quote.expiresAt) throw new BadRequestException('quote expired');

    const flow = quote.flow as Flow;
    const userPaymentDetails =
      flow === 'WITHDRAW' ? validatePaymentDestination(userPaymentMethod) : undefined;

    const config = await this.getConfig();
    if (config.paused) throw new ServiceUnavailableException('platform is paused');
    if (quote.usdcAmount < config.minOrder || quote.usdcAmount > config.maxOrder) {
      throw new BadRequestException('quote amount is outside current limits');
    }

    const personId = await this.userReputation.personIdFor(userAddress);
    const { tier } = await this.userReputation.getReputation(personId);
    const limitBase = this.userReputation.dailyLimitBaseUnits(tier, config);
    const used = await this.userReputation.used24hBaseUnits(personId);
    if (used + quote.usdcAmount > limitBase) {
      throw new BadRequestException('daily limit exceeded');
    }

    await this.assertIdentityVerified(personId, this.prisma);

    await this.markets.getEnabled(quote.fiatCurrency);

    const { payDeadline, confirmDeadline, disputeDeadline, expiresAt } = computeWindows(config);

    const platformWallet = config.platformWallet || this.cfg.platformWallet;

    const tradeId = newTradeId();

    const rail = quote.rail as 'BANK' | 'QRIS' | 'EWALLET';

    const lp = await this.matching.pickLp(rail, quote.fiatCurrency, quote.usdcAmount, personId);
    const lpBond = lp.staked;

    const roles = mapRoles(flow, userAddress, lp.stellarAddress);

    const releaseRecipients = Array.from(
      new Set([roles.usdcRecipient, platformWallet, lp.stellarAddress]),
    );
    const trust = await Promise.all(
      releaseRecipients.map((a) => this.stellar.hasUsdcTrustline(a)),
    );
    const missing = releaseRecipients.filter((_, i) => !trust[i]);
    if (missing.includes(roles.usdcRecipient) && roles.usdcRecipient === userAddress) {
      throw new BadRequestException(
        'Add a USDC trustline to your wallet before ordering — you need it to receive USDC.',
      );
    }
    if (missing.length > 0) {
      throw new ServiceUnavailableException(
        'A settlement wallet is not ready to receive USDC — please try again shortly.',
      );
    }

    const needsRef = flow === 'TOP_UP';

    const orderData = {
      tradeId,
      contractId: this.cfg.escrowContractId,
      userAddress,
      personId,
      lpId: lp.id,
      flow: quote.flow,
      rail: quote.rail,
      usdcAmount: quote.usdcAmount,
      fiatAmount: quote.fiatAmount,

      fiatCurrency: quote.fiatCurrency,
      rateSnapshot: quote.rateSnapshot,
      platformFeeBps: quote.platformFeeBps,
      lpFeeBps: quote.lpFeeBps,

      spreadBps: config.spreadBps,
      platformWallet,
      lpWallet: lp.stellarAddress,
      paymentMethodId: lp.paymentMethodId,
      lpPaymentDetails: lp.details,
      lpPaymentLabel: lp.label,
      userPaymentDetails: userPaymentDetails ?? null,
      status: 'MATCHED' as const,
      payDeadline: BigInt(payDeadline),
      confirmDeadline: BigInt(confirmDeadline),
      disputeDeadline: BigInt(disputeDeadline),
      expiresAt,
    };

    const maxAttempts = needsRef ? MAX_REF_ATTEMPTS : 1;
    let order: any;
    for (let attempt = 0; ; attempt++) {
      try {
        order = await this.prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${personId}))`;
          await lockProviderCapacity(tx, lp.id);

          const committed = await lpExposure(tx, lp.id, Math.floor(Date.now() / 1000));
          if (committed + quote.usdcAmount > lpBond) {
            this.log.warn(
              `match refused: lp ${lp.id} is committed ${committed} of ${lpBond} and cannot take ${quote.usdcAmount}`,
            );
            throw withInteractiveSentence(
              new ServiceUnavailableException('no eligible LP available'),
              LP_CAPACITY_LOST_SENTENCE,
            );
          }

          const used = await this.userReputation.used24hBaseUnits(personId, tx);
          if (used + quote.usdcAmount > limitBase) {
            throw new BadRequestException('daily limit exceeded');
          }

          await this.assertIdentityVerified(personId, tx);

          const stillMatchable = await tx.lp.count({
            where: {
              ...matchableLpWhere(this.cfg.kycRequireAml),
              id: lp.id,
              paymentMethods: { some: { id: lp.paymentMethodId, active: true, details: lp.details, rail: quote.rail, label: lp.label } },
            },
          });
          if (stillMatchable === 0) {
            this.log.warn(`match refused: lp ${lp.id} stopped matching between the pick and the write`);
            throw withInteractiveSentence(
              new ServiceUnavailableException('the matched provider is no longer available'),
              NO_PROVIDER_SENTENCE,
            );
          }

          const consumed = await tx.quote.updateMany({
            where: { id: quoteId, usedAt: null },
            data: { usedAt: new Date() },
          });
          if (consumed.count === 0) throw new ConflictException('quote already used');

          return this.createOrderRow(orderData, needsRef, tx);
        });
        break;
      } catch (e) {
        const isRefCollision =
          needsRef && e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
        if (!isRefCollision) throw e;
        if (attempt + 1 >= maxAttempts) {
          throw new ServiceUnavailableException(
            'could not generate a unique transfer reference, please retry',
          );
        }
      }
    }

    try {
      await this.notifications.notifyOrderStatus(order, 'MATCHED');
    } catch (err) {
      this.log.error(
        `order ${order.id} was matched to provider ${lp.id}, but the provider was not told: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const createTradeParams = buildCreateTradeParams(order, roles);

    const userIsSigner = flow !== 'TOP_UP';

    return {
      order: serializeOrderBase(order, undefined, 'user'),
      create_trade_params: userIsSigner ? createTradeParams : undefined,
    };
  }

  async getOrder(id: string, callerAddress: string) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: { lp: true },
    });
    if (!order) throw new NotFoundException('order not found');

    const isUser = order.userAddress === callerAddress;
    const isLp = order.lp?.stellarAddress === callerAddress;
    if (!isUser && !isLp) throw new ForbiddenException('not your order');

    const currentOrder = await this.status.refreshOrderStatus(id, order);
    const claimed = !!currentOrder.userClaimedPaidAt;

    const isFundedOrLater = FUNDED_OR_LATER.includes(currentOrder.status);
    const fiatPayer = currentOrder.lp
      ? getFiatPayer(currentOrder.flow as Flow, currentOrder.userAddress, currentOrder.lp.stellarAddress)
      : undefined;
    const refusedProvider = isLp && (await this.providerRefused(currentOrder.lp!));
    const providerStandsDown = isLp && (currentOrder.lp!.status !== 'APPROVED' || refusedProvider);
    const refundedFromStoodDown =
      !isLp &&
      currentOrder.flow === 'TOP_UP' &&
      currentOrder.status === 'REFUNDED' &&
      !!currentOrder.lpId &&
      (await providerStoodDown(this.prisma, currentOrder.lpId));
    const mayReveal =
      isFundedOrLater &&
      fiatPayer !== undefined &&
      callerAddress === fiatPayer &&
      !claimed &&
      !providerStandsDown &&
      !refundedFromStoodDown;
    const shouldReveal =
      mayReveal &&
      (await this.identityVerified(currentOrder.personId, this.prisma));

    const config = await this.getConfig();
    const serialized = serializeOrderBase(currentOrder, config, isUser ? 'user' : 'lp');
    if (shouldReveal) {
      serialized.payment_instructions = getPaymentInstructions(currentOrder);
      serialized.payment_institution = getPaymentInstitution(currentOrder);
    } else if (mayReveal) {
      serialized.payment_instructions_withheld = 'kyc_required';
    } else if (refusedProvider && isFundedOrLater && fiatPayer === callerAddress) {
      serialized.payment_instructions_withheld = 'provider_refused';
    }

    if (isUser) serialized.user_claimed_paid_at = currentOrder.userClaimedPaidAt ?? null;

    if (currentOrder.lpId && currentOrder.lp) {
      const reputation = await this.getLpReputation(currentOrder.lpId, currentOrder.lp);
      if (!OPEN_STATUSES.includes(currentOrder.status)) delete reputation.here_now;
      serialized.lp_reputation = reputation;
    }

    serialized.slash_deadline = await this.slashDeadlineFor(currentOrder);

    return serialized;
  }

  private async slashDeadlineFor(order: any): Promise<number | null> {
    if (!order.resolution) return null;
    let timer: NodeJS.Timeout | undefined;
    const gaveUp = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), SLASH_DEADLINE_READ_MS);
    });
    const read = this.stellar
      .getTradeStatusStrict(this.status.contractIdFor(order), order.tradeId)
      .then((onChain) => {
        if (!onChain || onChain.status === 'DISPUTED') return null;
        const deadline = onChain.slashDeadline ?? 0n;
        return deadline > 0n ? Number(deadline) : null;
      })
      .catch(() => null);
    try {
      return await Promise.race([read, gaveUp]);
    } finally {
      clearTimeout(timer);
    }
  }

  async listOrders(userAddress: string, page: { take: number; skip: number } = { take: 50, skip: 0 }) {
    const orders = await this.prisma.order.findMany({
      where: { userAddress },
      orderBy: { createdAt: 'desc' },
      take: page.take,
      skip: page.skip,
    });
    const config = await this.getConfig();

    return orders.map((o) => {
      const serialized = serializeOrderBase(o, config, 'user');
      serialized.user_claimed_paid_at = o.userClaimedPaidAt ?? null;
      return serialized;
    });
  }

  async cancelOrder(id: string, callerAddress: string) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: { lp: true },
    });
    if (!order) throw new NotFoundException('order not found');

    const isUser = order.userAddress === callerAddress;
    const isLp = order.lp?.stellarAddress === callerAddress;
    if (!isUser && !isLp) throw new ForbiddenException('not your order');

    let currentStatus = order.status;
    if (REFRESH_FROM_CHAIN_STATUSES.includes(order.status)) {
      let onChain;
      try {
        onChain = await this.stellar.getTradeStatusStrict(this.status.contractIdFor(order), order.tradeId);
      } catch {
        throw new HttpException(
          'cannot verify on-chain status, retry',
          HttpStatus.CONFLICT,
        );
      }
      if (onChain && (await this.status.tradeBindsToOrder(onChain, order)) && isAhead(onChain.status, order.status)) {
        const where = chainWriteWhere(id, order.status, onChain);
        let writtenCount = 0;
        if (where) {
          try {
            writtenCount = await this.prisma.$transaction(async (tx) => {
              const w = await tx.order.updateMany({
                where,
                data: {
                  status: onChain.status as any,
                  ...disputeTimeFrom(onChain),
                  ...settlementFieldsFrom(onChain),
                },
              });
              if (w.count > 0) await this.status.writeNotice(tx, order, onChain);
              return w.count;
            });
          } catch (err) {
            this.log.warn(
              `cancelOrder: the chain status of order ${id} was not written: ${err instanceof Error ? err.message : String(err)}`,
            );
            throw new HttpException('cannot verify on-chain status, retry', HttpStatus.CONFLICT);
          }
        }
        if (writtenCount === 0) {
          throw new ConflictException('cannot cancel order at this stage');
        }
        const updated = await this.prisma.order.findUnique({ where: { id }, include: { lp: true } });
        this.notifications.emitOrderStatus(order as any, onChain.status);
        if (updated) currentStatus = updated.status;
      }
    }

    if (!PRE_CHAIN_STATUSES.includes(currentStatus)) {
      throw new ConflictException('cannot cancel order at this stage');
    }

    const res = await this.prisma.order.updateMany({
      where: { id, status: { in: PRE_CHAIN_STATUSES as any[] } },
      data: { status: 'CANCELLED' },
    });
    if (res.count === 0) {
      throw new ConflictException('cannot cancel order at this stage');
    }
    const updated = await this.prisma.order.findUnique({ where: { id } });

    try {
      await this.notifications.notifyOrderStatus(updated as any, 'CANCELLED');
    } catch (err) {
      this.log.warn(
        `cancelOrder: notify failed for order ${id}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return serializeOrderBase(updated!, undefined, isUser ? 'user' : 'lp');
  }

  async postDispute(
    orderId: string,
    callerAddress: string,
    reason: string,
    note: string,
    evidenceUrl: string | undefined,
  ): Promise<{ order: Record<string, any>; dispute_tx: { xdr: string; networkPassphrase: string } }> {
    const order = await this.prisma.order.findUnique({ where: { id: orderId }, include: { lp: true } });
    if (!order) throw new NotFoundException('order not found');

    const isUser = order.userAddress === callerAddress;
    const isLp = order.lp?.stellarAddress === callerAddress;
    if (!isUser && !isLp) {
      throw new ForbiddenException('only a trade party may open a dispute for this order');
    }
    const role: 'user' | 'lp' = isUser ? 'user' : 'lp';

    const currentOrder = await this.status.refreshOrderStatus(orderId, order);
    const config = await this.getConfig();
    if (!canDispute(currentOrder)) {
      throw new ConflictException(DISPUTE_CANNOT_OPEN(orderId));
    }

    if (holderOf(currentOrder) === role) {
      throw new ConflictException(DISPUTE_HOLDER(orderId));
    }

    if (role === 'lp' && currentOrder.disputeBy === 'user') {
      throw new ConflictException(
        'The user has already written a reason for a dispute on this order, so yours was not saved. That alone does not open a dispute. To open one yourself, use "Open dispute" on this order in the provider app.',
      );
    }

    const allowed = allowedDisputeReasons(currentOrder.flow);
    if (!allowed.includes(reason)) {
      throw new BadRequestException(
        `invalid reason for a ${currentOrder.flow} order — allowed: ${allowed.join(', ')}`,
      );
    }

    const sanitizedNote = note.trim();
    if (!sanitizedNote) {
      throw new BadRequestException('note must not be empty');
    }

    if (evidenceUrl !== undefined) {
      if (!isOwnEvidencePath(evidenceUrl, orderId, role, currentOrder.disputeClosedAt ?? null)) {
        throw new BadRequestException(
          "evidenceUrl must be your OWN uploaded dispute evidence for this order (use POST /orders/:id/dispute-evidence first)",
        );
      }
      const exists = await this.storage.statObject(evidenceUrl);
      if (!exists) {
        throw new BadRequestException('evidenceUrl does not reference an uploaded file — upload it first');
      }
    }

    const dispute_tx = await this.tx.buildRaiseDisputeTx(orderId, callerAddress);

    const saved = await this.prisma.$transaction(async (tx) => {
      const prior = await tx.order.findUnique({
        where: { id: orderId },
        select: {
          disputeBy: true,
          disputeReason: true,
          disputeNote: true,
          disputeEvidenceUrl: true,
          disputeAt: true,
        },
      });
      if (!prior) return false;
      const claimed = await tx.order.updateMany({
        where: {
          id: orderId,
          status: currentOrder.status,
          disputeBy: prior.disputeBy,
          disputeReason: prior.disputeReason,
          disputeNote: prior.disputeNote,
          disputeEvidenceUrl: prior.disputeEvidenceUrl,
          onChainDisputedBy: null,
          ...(role === 'lp' ? { OR: [{ disputeBy: null }, { disputeBy: 'lp' }] } : {}),
        },
        data: {
          disputeBy: role,
          disputeReason: reason,
          disputeNote: sanitizedNote,
          disputeEvidenceUrl: evidenceUrl ?? null,
        },
      });
      if (claimed.count === 0) return false;
      const changed =
        prior.disputeBy !== role ||
        prior.disputeReason !== reason ||
        prior.disputeNote !== sanitizedNote ||
        prior.disputeEvidenceUrl !== (evidenceUrl ?? null);
      if (prior.disputeBy && changed) {
        await recordAudit(tx as any, {
          actorAddress: callerAddress,
          action: 'order.disputeFilingReplaced',
          targetType: 'Order',
          targetId: orderId,
          before: prior,
          after: null,
        });
      }
      return true;
    });
    if (!saved) {
      throw new ConflictException('This order changed before your dispute was sent, so what you wrote was not saved and nothing was signed. Reload the order page. If you can still open a dispute there, try again.');
    }

    const updated = await this.prisma.order.findUnique({ where: { id: orderId }, include: { lp: true } });

    return { order: serializeOrderBase(updated, config, role), dispute_tx };
  }

  async listLpAssignments(lpAddress: string) {
    const lp = await this.prisma.lp.findUnique({ where: { stellarAddress: lpAddress } });
    if (!lp) throw new NotFoundException('LP not found');

    const config = await this.getConfig();
    const settledSince = new Date(Date.now() - MAX_DISPUTE_WINDOW_SECS * 1000);

    const orders = await this.prisma.order.findMany({
      where: {
        lpId: lp.id,
        OR: [
          { status: { in: ['MATCHED', 'AWAITING_ONCHAIN', 'FUNDED', 'FIAT_PAID', 'DISPUTED'] } },
          { status: { in: ['RELEASED', 'REFUNDED'] }, settledAt: { gte: settledSince } },
        ],
      },
      orderBy: { createdAt: 'asc' },
    });

    let refusedOnce: Promise<boolean> | undefined;
    const providerIsRefused = () => (refusedOnce ??= this.providerRefused(lp));

    const mapOne = async (order: any) => {
      const currentOrder = await this.status.refreshOrderStatus(order.id, order);
      const standingProvider = currentOrder.lp ?? lp;

      const flow = currentOrder.flow as Flow;
      const roles = mapRoles(flow, currentOrder.userAddress, lpAddress);
      const createTradeParams = buildCreateTradeParams(currentOrder, roles);
      const lpIsSigner = flow === 'TOP_UP';

      const serialized = serializeOrderBase(currentOrder, config, 'lp');
      const fiatPayer = getFiatPayer(flow, currentOrder.userAddress, lpAddress);
      const lpHoldsTheFiat = fiatPayer === lpAddress && FUNDED_OR_LATER.includes(currentOrder.status);
      const refusedProvider = lpHoldsTheFiat && (await providerIsRefused());
      const lpMayReveal = lpHoldsTheFiat && standingProvider.status === 'APPROVED' && !refusedProvider;
      if (lpMayReveal && (await this.identityVerified(currentOrder.personId, this.prisma))) {
        serialized.payment_instructions = getPaymentInstructions(currentOrder);
        serialized.payment_institution = getPaymentInstitution(currentOrder);
      } else if (lpMayReveal) {
        serialized.payment_instructions_withheld = 'kyc_required';
      } else if (refusedProvider) {
        serialized.payment_instructions_withheld = 'provider_refused';
      }

      return {
        order: serialized,
        create_trade_params: lpIsSigner ? createTradeParams : undefined,
      };
    };

    const results: any[] = [];
    const CONCURRENCY = 5;
    for (let i = 0; i < orders.length; i += CONCURRENCY) {
      results.push(...(await Promise.all(orders.slice(i, i + CONCURRENCY).map(mapOne))));
    }

    return results.map((r) => ({ ...r, require_proof: config?.requireProof ?? false }));
  }

  private async createOrderRow(
    data: Record<string, any>,
    needsRef: boolean,
    client: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    if (!needsRef) {
      return client.order.create({ data } as any);
    }
    return client.order.create({ data: { ...data, ref: generateRef() } } as any);
  }

  private configCache = new ConfigCache();
  private getConfig() {
    return this.configCache.read(this.prisma, this.cfg.platformWallet);
  }
}

export function computeWindows(config: {
  payWindowSecs: number;
  confirmWindowSecs: number;
  disputeWindowSecs: number;
}): { payDeadline: number; confirmDeadline: number; disputeDeadline: number; expiresAt: Date } {
  const now = Math.floor(Date.now() / 1000);
  const payDeadline = now + config.payWindowSecs;
  const confirmDeadline = payDeadline + config.confirmWindowSecs;
  const disputeDeadline = confirmDeadline + config.disputeWindowSecs;
  const expiresAt = new Date(signingDeadlineSecs(payDeadline) * 1000);
  return { payDeadline, confirmDeadline, disputeDeadline, expiresAt };
}

function getPaymentInstructions(order: any): string | undefined {
  if (order.flow === 'TOP_UP') {
    return order.lpPaymentDetails ?? undefined;
  }
  return order.userPaymentDetails ?? undefined;
}

function getPaymentInstitution(order: any): string | undefined {
  return order.flow === 'TOP_UP' ? (order.lpPaymentLabel ?? undefined) : undefined;
}

function buildCreateTradeParams(
  order: any,
  roles: { usdcProvider: string; usdcRecipient: string; confirmer: string },
): CreateTradeParams {
  return {
    trade_id: order.tradeId,
    usdc_provider: roles.usdcProvider,
    usdc_recipient: roles.usdcRecipient,
    confirmer: roles.confirmer,
    usdc_amount: order.usdcAmount.toString(),
    pay_deadline: Number(order.payDeadline),
    confirm_deadline: Number(order.confirmDeadline),
    dispute_deadline: Number(order.disputeDeadline),
    platform_wallet: order.platformWallet,
    platform_fee_bps: order.platformFeeBps,
    lp_fee_bps: order.lpFeeBps,
  };
}

