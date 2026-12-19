import { isHereNow } from '../lp/presence';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  InternalServerErrorException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { refundOpensAt } from '../order/dispute.util';
import { PRE_CHAIN_STATUSES } from '../order/order-status.service';
import { LpStatus, Market, OrderStatus, Prisma } from '../generated/prisma/client';
import { StrKey } from '@stellar/stellar-sdk';
import { PrismaService } from '../prisma/prisma.service';
import { PersonId } from '../person/person.service';
import { personIdForWallet } from '../lp/lp.service';
import { StellarReadService } from '../stellar/stellar-read.service';
import { recordAudit, auditPayload } from './admin-audit';
import { windowsFitTheContract } from '../config/contract-limits';
import { spreadCoversPriceDeviation, platformFeeFitsSpread } from '../config/rate-guard';
import { invalidateAllConfigCaches } from '../config/config-cache';
import { AppConfigService } from '../config/app-config.service';
import { MarketsService } from '../market/markets.service';
import { UpdateConfigDto } from './dto/update-config.dto';
import { UpdateMarketDto } from './dto/update-market.dto';
import { RegisterLpDto } from './dto/register-lp.dto';
import { TIER_LEVELS, UserReputationService, UserTierName } from '../reputation/user-reputation.service';
import { applyBps, baseUnitsToUsdc } from '../money/money';
import { MetricsRange } from './dto/metrics-overview-query.dto';
import { dailyLimitBelowMinOrderMessage, CONFIG_WRITE_CONFLICT_SENTENCE } from './config-sentence';
import { NotificationService } from '../notification/notification.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { announceCancelled, lockProviderCapacity } from '../lp/lp-stand-down';
import { AttestorService } from '../stellar/attestor.service';
import { TradeOnChain } from '../stellar/stellar-read.types';
import { contractIdFor } from '../order/order.params';
import { ConsumedChallengeService } from '../auth/consumed-challenge.service';
import { verifySep53 } from '../auth/sep53';
import { ConfirmReceiptDto } from './dto/confirm-receipt.dto';
import { PROVIDER_SERVER_ERROR, providerReceiptMessage, ReceiptFields, SignedReceipt } from './provider-receipt-message';
import { AccountSignersService } from '../sep10/account-signers.service';
import { assertLiveResolver, assertResolverMayRead } from '../auth/resolver-scope';

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const shortAddress = (addr: string): string => (addr.length <= 12 ? addr : `${addr.slice(0, 6)}…${addr.slice(-4)}`);

export const applicationChangedWhileLooking = (address: string): string =>
  `Not approved: ${shortAddress(address)} changed their contact or proof after this list was loaded. Read the new details below, then decide again.`;

export const RECORD_CHANGED_WHILE_DECIDING =
  "This provider's record changed while you were deciding, so nothing was saved. Read it again, then decide.";

const NOT_FOUND = 'This order was not found.';

const WINDOW_CLOSED =
  'The time to confirm this payment has passed, so it can no longer be confirmed, and the USDC can be returned to you.';

const WINDOW_CLOSED_WHILE_HANDLING =
  'This attempt sent nothing to the network, and the time to confirm this payment ran out while lolipay was handling it. If this order is already marked as paid on chain, the USDC can only be released to the buyer, or settled through a dispute. Wait a moment, then refresh the order to see where it stands.';

const nowSecs = (): number => Math.floor(Date.now() / 1000);

const windowClosed = (order: { flow: string; payDeadline: bigint; confirmDeadline: bigint }): boolean =>
  nowSecs() > Number(refundOpensAt(order));

interface ProviderReceiptOrder extends ReceiptFields {
  contractId: string | null;
  flow: string;
  status: string;
  payDeadline: bigint;
  confirmDeadline: bigint;
}

function withReachable<T extends { alertEmail: string | null }>(
  lp: T,
): Omit<T, 'alertEmail'> & { reachable: boolean } {
  const { alertEmail, ...rest } = lp;
  return { ...rest, reachable: alertEmail != null };
}

const METRICS_RANGE_MS: Record<MetricsRange, number> = {
  '24h': DAY_MS,
  '7d': 7 * DAY_MS,
  '30d': 30 * DAY_MS,
};

export interface MetricsOverview {
  range: MetricsRange;
  volumeUsdc: number;
  feesUsdc: number;
  avgSettleSecs: number | null;
  openDisputes: number;
  ordersCount: number;
  dailyBars: { date: string; volumeUsdc: number }[];
  flowMix: { flow: string; count: number; volumeUsdc: number }[];
  topLps: { lpId: string; address: string | null; volumeUsdc: number; trades: number }[];
}

export interface OrderRisk {
  walletAgeDays: number | null;
  userDisputeVelocity30d: number;
  lpDisputeVelocity30d: number;
  amountVsTierLimit: {
    orderUsdc: number;
    tier: UserTierName;
    dailyLimitUsdc: number;
    ratio: number | null;
  };
  lpCompletion: {
    completed_trades: number;
    completion_rate: number | null;
    member_since: string;
    online: boolean;
  } | null;
}

@Injectable()
export class AdminService {
  private readonly log = new Logger('Admin');

  @Inject(ConsumedChallengeService) private readonly consumed!: ConsumedChallengeService;

  constructor(
    private prisma: PrismaService,
    private stellar: StellarReadService,
    private cfg: AppConfigService,
    private markets: MarketsService,
    private userReputation: UserReputationService,
    private attestor: AttestorService,
    private notifications: NotificationService,
    private accounts: AccountSignersService,
    private realtime?: RealtimeGateway,
  ) {}

  async list(status?: LpStatus) {
    const rows = await this.prisma.lp.findMany({
      where: status ? { status } : {},
      omit: { alertEmail: false },
    });
    const now = new Date();
    return rows.map((row) => ({ ...withReachable(row), hereNow: isHereNow(row.lastHeartbeatAt, now) }));
  }

  async register(dto: RegisterLpDto, actorAddress: string) {
    if (!StrKey.isValidEd25519PublicKey(dto.stellarAddress)) {
      throw new BadRequestException(
        'Invalid Stellar address (bad checksum) — double-check the wallet key.',
      );
    }
    const existing = await this.prisma.lp.findUnique({
      where: { stellarAddress: dto.stellarAddress },
    });
    if (existing) {
      throw new ConflictException(
        'An LP with this wallet address already exists',
      );
    }

    const hasTrustline = await this.stellar.hasUsdcTrustline(dto.stellarAddress);
    if (!hasTrustline) {
      throw new BadRequestException(
        `This wallet has no trustline for ${this.cfg.usdcAssetCode} ` +
          `(issuer ${this.cfg.usdcAssetIssuer}), so it can't receive USDC. ` +
          `Ask the LP to add that exact trustline first.`,
      );
    }
    const approve = dto.approve === true;
    const personId = await personIdForWallet(this.prisma, dto.stellarAddress);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const created = await tx.lp.create({
          data: {
            stellarAddress: dto.stellarAddress,
            contact: dto.contact,
            liquidityProof: dto.liquidityProof?.trim() || 'Registered by admin',
            status: approve ? LpStatus.APPROVED : LpStatus.PENDING,
            approvalNote: 'Registered by admin',
            approvedAt: approve ? new Date() : null,
            personId,
          },
          omit: { alertEmail: false },
        });
        await recordAudit(tx as any, {
          actorAddress,
          action: 'lp.register',
          targetType: 'Lp',
          targetId: created.id,
          after: { status: created.status, stellarAddress: created.stellarAddress },
        });
        return withReachable(created);
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException(
          'An LP with this wallet address already exists',
        );
      }
      throw e;
    }
  }

  async setStatus(
    id: string,
    status: 'APPROVED' | 'SUSPENDED' | 'REVOKED',
    note: string | null | undefined,
    actorAddress: string,
    seen?: { contact: string; liquidityProof: string },
  ) {
    const standingDown = status === 'SUSPENDED' || status === 'REVOKED';
    const { updated, cancelled } = await this.prisma.$transaction(async (tx) => {
      if (standingDown) await lockProviderCapacity(tx, id);
      const lp = await tx.lp.findUnique({ where: { id }, omit: { alertEmail: false } });
      if (!lp) throw new NotFoundException();
      if (seen && (lp.contact !== seen.contact || lp.liquidityProof !== seen.liquidityProof)) {
        throw new ConflictException(applicationChangedWhileLooking(lp.stellarAddress));
      }
      if (lp.status === status && (note == null || note === lp.approvalNote)) {
        return { updated: lp, cancelled: [] as { id: string }[] };
      }

      const updated = await tx.lp
        .update({
          where: { id, status: lp.status, approvalNote: lp.approvalNote, liquidityProof: lp.liquidityProof, contact: lp.contact },
          data: {
            status,
            approvalNote: note ?? lp.approvalNote,
            approvedAt: status === 'APPROVED' && lp.status !== 'APPROVED' ? new Date() : lp.approvedAt,
          },
          omit: { alertEmail: false },
        })
        .catch((e: unknown) => {
          if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2025') {
            throw new ConflictException(RECORD_CHANGED_WHILE_DECIDING);
          }
          throw e;
        });

      const reachable = standingDown
        ? await tx.order.findMany({
            where: { lpId: id, status: { in: PRE_CHAIN_STATUSES as OrderStatus[] } },
          })
        : [];
      if (reachable.length > 0) {
        const ids = reachable.map((o) => o.id);
        await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ANY(${ids}::text[]) AND status::text = ANY(${PRE_CHAIN_STATUSES}::text[]) ORDER BY id FOR UPDATE`;
        const { count } = await tx.order.updateMany({
          where: { id: { in: ids }, status: { in: PRE_CHAIN_STATUSES as OrderStatus[] } },
          data: { status: 'CANCELLED' },
        });
        if (count !== ids.length) {
          throw new ConflictException(
            "one of this provider's orders moved on while you were deciding — reload and decide again",
          );
        }
      }

      await recordAudit(tx as any, {
        actorAddress,
        action: 'lp.setStatus',
        targetType: 'Lp',
        targetId: id,
        before: { status: lp.status, approvalNote: lp.approvalNote },
        after: {
          status: updated.status,
          approvalNote: updated.approvalNote,
          cancelledOrderIds: reachable.map((o) => o.id),
        },
      });

      return { updated, cancelled: reachable };
    });

    if (standingDown) {
      try {
        await this.realtime?.dropLpAssignments(updated.stellarAddress);
      } catch (err) {
        this.log.warn(
          `setStatus: could not drop ${updated.id} from the assignment feed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    await announceCancelled(this.notifications, this.log, cancelled as any);

    return withReachable(updated);
  }

  async listOrders(
    status?: OrderStatus,
    page: { take: number; skip: number } = { take: 50, skip: 0 },
    caller?: { role: string; address: string },
  ) {
    const current = this.cfg.escrowContractId;
    const forResolver = caller?.role === 'resolver';
    if (forResolver) await assertLiveResolver(this.stellar, current, caller.address);
    return this.prisma.order.findMany({
      where: {
        ...(status ? { status } : {}),
        ...(forResolver ? { disputeAt: { not: null }, contractId: current } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: page.take,
      skip: page.skip,
    });
  }

  config() {
    return this.prisma.config.findUnique({ where: { id: 1 } });
  }

  async updateConfigTransactional(patch: UpdateConfigDto, actorAddress: string) {
    let chainPlatformFeeBps: number | undefined;
    if (patch.platformWallet !== undefined || patch.platformFeeBps !== undefined) {
      let chain: { platformFeeBps: number; platformWallet: string };
      try {
        chain = await this.stellar.readEscrowPlatformDefaults(this.cfg.escrowContractId);
      } catch (err) {
        throw new Error(
          `ESCROW_CONFIG_UNREADABLE: the escrow contract defaults could not be read, so platformFeeBps and platformWallet cannot be checked against them: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      if (patch.platformWallet !== undefined && patch.platformWallet !== chain.platformWallet) {
        throw new Error(
          `PLATFORM_WALLET_DIVERGES_FROM_CHAIN: platformWallet must equal the escrow contract default_platform_wallet (${chain.platformWallet}), which the contract will not let anyone change, because create_trade refuses any other value and every funding would revert`,
        );
      }
      if (patch.platformFeeBps !== undefined) chainPlatformFeeBps = chain.platformFeeBps;
    }
    let deployedCooldownSecs: number | undefined;
    if (patch.payWindowSecs !== undefined || patch.confirmWindowSecs !== undefined) {
      try {
        deployedCooldownSecs = await this.stellar.stakingCooldownSecs();
      } catch {
        throw new Error(
          'WINDOW_BOUNDS_INVALID: the deployed staking cooldown could not be read, so these windows cannot be checked against it',
        );
      }
    }

    const committed = await this.prisma.$transaction(async (tx) => {
      const current = await tx.config.findUnique({ where: { id: 1 } });

      const effectivePlatformFee =
        patch.platformFeeBps !== undefined
          ? patch.platformFeeBps
          : (current?.platformFeeBps ?? 0);
      const effectiveLpFee =
        patch.lpFeeBps !== undefined ? patch.lpFeeBps : (current?.lpFeeBps ?? 0);

      if (effectivePlatformFee + effectiveLpFee >= 10000) {
        throw new Error('BPS_OVERFLOW');
      }


      const windowProblem = windowsFitTheContract(
        patch.payWindowSecs ?? current?.payWindowSecs ?? 0,
        patch.confirmWindowSecs ?? current?.confirmWindowSecs ?? 0,
        patch.disputeWindowSecs ?? current?.disputeWindowSecs ?? 0,
        deployedCooldownSecs,
      );
      if (windowProblem) {
        throw new Error(`WINDOW_BOUNDS_INVALID: ${windowProblem}`);
      }

      if (patch.spreadBps !== undefined) {
        const spreadProblem = spreadCoversPriceDeviation(
          patch.spreadBps,
          this.cfg.priceDeviationMaxBps,
        );
        if (spreadProblem) {
          throw new Error(`SPREAD_TOO_NARROW: ${spreadProblem}`);
        }
      }
      if (patch.platformFeeBps !== undefined || patch.spreadBps !== undefined) {
        const feeProblem = platformFeeFitsSpread(
          effectivePlatformFee,
          patch.spreadBps !== undefined ? patch.spreadBps : (current?.spreadBps ?? 0),
          this.cfg.priceDeviationMaxBps,
        );
        if (feeProblem) {
          throw new Error(`PLATFORM_FEE_EXCEEDS_SPREAD: ${feeProblem}`);
        }
      }
      if (chainPlatformFeeBps !== undefined && patch.platformFeeBps !== chainPlatformFeeBps) {
        throw new Error(
          `PLATFORM_FEE_DIVERGES_FROM_CHAIN: platformFeeBps (${patch.platformFeeBps}) must equal the escrow contract default_platform_fee_bps (${chainPlatformFeeBps}), because create_trade refuses any other value and every funding would revert`,
        );
      }

      const { minOrder: minOrderPatch, maxOrder: maxOrderPatch, ...rest } = patch;
      const nextMinOrder =
        minOrderPatch !== undefined ? BigInt(minOrderPatch) : (current?.minOrder ?? 0n);
      const nextMaxOrder =
        maxOrderPatch !== undefined ? BigInt(maxOrderPatch) : (current?.maxOrder ?? 0n);

      if (!(nextMinOrder < nextMaxOrder)) {
        throw new Error('ORDER_BOUNDS_INVALID');
      }

      if (minOrderPatch !== undefined || patch.dailyLimitByTier !== undefined) {
        const nextLimits =
          patch.dailyLimitByTier !== undefined
            ? patch.dailyLimitByTier
            : current?.dailyLimitByTier;
        const belowFloor = TIER_LEVELS.map((tier) => ({
          tier,
          base: this.userReputation.dailyLimitBaseUnits(tier, { dailyLimitByTier: nextLimits }),
        })).filter(({ base }) => base < nextMinOrder);

        if (belowFloor.length > 0) {
          throw new Error(dailyLimitBelowMinOrderMessage(belowFloor, nextMinOrder));
        }
      }

      const data: Prisma.ConfigUpdateInput = { ...rest };
      if (minOrderPatch !== undefined) data.minOrder = nextMinOrder;
      if (maxOrderPatch !== undefined) data.maxOrder = nextMaxOrder;

      const updated = await tx.config
        .update({ where: { id: 1, updatedAt: current?.updatedAt }, data })
        .catch((e: unknown) => {
          if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2025') {
            throw new ConflictException(CONFIG_WRITE_CONFLICT_SENTENCE);
          }
          throw e;
        });

      await recordAudit(tx as any, {
        actorAddress,
        action: 'config.update',
        targetType: 'Config',
        targetId: '1',
        before: auditPayload(current),
        after: auditPayload(updated),
      });

      return updated;
    });

    invalidateAllConfigCaches();
    return committed;
  }

  listMarkets(): Promise<Market[]> {
    return this.markets.list();
  }

  async updateMarket(code: string, patch: UpdateMarketDto, actorAddress: string): Promise<Market> {
    const before = await this.markets.get(code);
    const updated = await this.markets.update(code, patch as Prisma.MarketUncheckedUpdateInput);
    await recordAudit(this.prisma as any, {
      actorAddress,
      action: 'market.update',
      targetType: 'Market',
      targetId: code,
      before: auditPayload(before),
      after: auditPayload(updated),
    });
    return updated;
  }

  currentEscrowId(): string {
    return this.cfg.escrowContractId;
  }

  async getOrderRisk(id: string, caller?: { role: string; address: string }): Promise<OrderRisk> {
    const order = await this.prisma.order.findUnique({ where: { id }, include: { lp: true } });
    if (!order) throw new NotFoundException();
    if (caller?.role === 'resolver') {
      await assertResolverMayRead(this.stellar, order, order.contractId ?? this.cfg.escrowContractId, caller.address);
    }

    const since30d = new Date(Date.now() - THIRTY_DAYS_MS);

    const [firstTxAt, userDisputeVelocity30d, lpDisputeVelocity30d, reputation, config] =
      await Promise.all([
        this.stellar.getAccountFirstTxAt(order.userAddress),
        this.prisma.order.count({
          where: { userAddress: order.userAddress, disputeAt: { gte: since30d } },
        }),
        order.lpId
          ? this.prisma.order.count({ where: { lpId: order.lpId, disputeAt: { gte: since30d } } })
          : Promise.resolve(0),
        this.userReputation.getReputation(order.personId as PersonId),
        this.config(),
      ]);

    const walletAgeDays =
      firstTxAt !== null
        ? Math.floor((Date.now() - new Date(firstTxAt).getTime()) / DAY_MS)
        : null;

    const dailyLimitBase = this.userReputation.dailyLimitBaseUnits(reputation.tier, config);
    const orderUsdc = baseUnitsToUsdc(order.usdcAmount);
    const dailyLimitUsdc = baseUnitsToUsdc(dailyLimitBase);

    const lpCompletion =
      order.lpId && order.lp ? await this.computeLpCompletion(order.lpId, order.lp) : null;

    return {
      walletAgeDays,
      userDisputeVelocity30d,
      lpDisputeVelocity30d,
      amountVsTierLimit: {
        orderUsdc,
        tier: reputation.tier,
        dailyLimitUsdc,
        ratio: dailyLimitUsdc > 0 ? orderUsdc / dailyLimitUsdc : null,
      },
      lpCompletion,
    };
  }

  private async computeLpCompletion(
    lpId: string,
    lp: { online: boolean; approvedAt: Date | null; createdAt: Date },
  ): Promise<{ completed_trades: number; completion_rate: number | null; member_since: string; online: boolean }> {
    const [completed, refunded] = await Promise.all([
      this.prisma.order.count({ where: { lpId, status: 'RELEASED' } }),
      this.prisma.order.count({
        where: { lpId, status: 'REFUNDED', flow: 'WITHDRAW' },
      }),
    ]);
    const concluded = completed + refunded;
    return {
      completed_trades: completed,
      completion_rate: concluded > 0 ? completed / concluded : null,
      member_since: (lp.approvedAt ?? lp.createdAt).toISOString(),
      online: lp.online,
    };
  }

  async getMetricsOverview(range: MetricsRange): Promise<MetricsOverview> {
    if (!(range in METRICS_RANGE_MS)) {
      throw new BadRequestException('range must be one of: 24h, 7d, 30d');
    }
    const since = new Date(Date.now() - METRICS_RANGE_MS[range]);
    const releasedInRange: Prisma.OrderWhereInput = {
      status: OrderStatus.RELEASED,
      settledAt: { gte: since },
    };

    const [feeRows, flowMixGrouped, topLpGrouped, openDisputes, dailyBarsRaw, avgSettleRaw] =
      await Promise.all([
        this.prisma.order.findMany({
          where: releasedInRange,
          select: { usdcAmount: true, platformFeeBps: true, lpFeeBps: true },
        }),
        this.prisma.order.groupBy({
          by: ['flow'],
          where: releasedInRange,
          _sum: { usdcAmount: true },
          _count: { _all: true },
        }),
        this.prisma.order.groupBy({
          by: ['lpId'],
          where: { ...releasedInRange, lpId: { not: null } },
          _sum: { usdcAmount: true },
          _count: { _all: true },
          orderBy: { _sum: { usdcAmount: 'desc' } },
          take: 5,
        }),
        this.prisma.order.count({ where: { status: OrderStatus.DISPUTED } }),

        this.prisma.$queryRaw<{ day: string; volume: string }[]>(Prisma.sql`
          SELECT to_char(date_trunc('day', "settledAt"), 'YYYY-MM-DD') AS day,
                 SUM("usdcAmount")::text AS volume
          FROM "Order"
          WHERE status = 'RELEASED' AND "settledAt" >= ${since}
          GROUP BY day
          ORDER BY day ASC
        `),
        this.prisma.$queryRaw<{ avg_secs: number | null }[]>(Prisma.sql`
          SELECT AVG(EXTRACT(EPOCH FROM ("settledAt" - "createdAt")))::float8 AS avg_secs
          FROM "Order"
          WHERE status = 'RELEASED' AND "settledAt" >= ${since}
        `),
      ]);

    let volumeBase = 0n;
    let feesBase = 0n;
    for (const o of feeRows) {
      volumeBase += o.usdcAmount;

      feesBase += applyBps(o.usdcAmount, o.platformFeeBps) + applyBps(o.usdcAmount, o.lpFeeBps);
    }

    const lpIds = topLpGrouped
      .map((g) => g.lpId)
      .filter((id): id is string => id != null);
    const lps = lpIds.length
      ? await this.prisma.lp.findMany({
          where: { id: { in: lpIds } },
          select: { id: true, stellarAddress: true },
        })
      : [];
    const addrById = new Map(lps.map((l) => [l.id, l.stellarAddress]));

    return {
      range,
      volumeUsdc: baseUnitsToUsdc(volumeBase),
      feesUsdc: baseUnitsToUsdc(feesBase),
      avgSettleSecs: avgSettleRaw[0]?.avg_secs ?? null,
      openDisputes,
      ordersCount: feeRows.length,
      dailyBars: dailyBarsRaw.map((row) => ({
        date: row.day,
        volumeUsdc: baseUnitsToUsdc(BigInt(row.volume)),
      })),
      flowMix: flowMixGrouped.map((g) => ({
        flow: g.flow,
        count: g._count._all,
        volumeUsdc: baseUnitsToUsdc(g._sum.usdcAmount ?? 0n),
      })),
      topLps: topLpGrouped.map((g) => ({
        lpId: g.lpId as string,
        address: g.lpId ? (addrById.get(g.lpId) ?? null) : null,
        volumeUsdc: baseUnitsToUsdc(g._sum.usdcAmount ?? 0n),
        trades: g._count._all,
      })),
    };
  }

  private readonly attesting = new Set<string>();

  private async whileAttesting<T>(orderId: string, work: () => Promise<T>): Promise<T> {
    if (this.attesting.has(orderId)) {
      throw new ConflictException('an attestation for this order is already in flight');
    }
    this.attesting.add(orderId);
    try {
      return await work();
    } finally {
      this.attesting.delete(orderId);
    }
  }

  async attestFiatPaid(orderId: string, actorAddress: string, evidence: string) {
    return this.whileAttesting(orderId, () => this.attestFiatPaidOnce(orderId, actorAddress, evidence));
  }

  private async attestFiatPaidOnce(orderId: string, actorAddress: string, evidence: string | SignedReceipt) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, flow: true, status: true, tradeId: true, contractId: true, userAddress: true, lpWallet: true, lpId: true, settledAt: true, payDeadline: true, confirmDeadline: true },
    });
    if (!order) {
      throw new NotFoundException('no such order');
    }
    if (order.flow !== 'TOP_UP') {
      throw new BadRequestException(
        'only a top-up is attested by this anchor — on any other flow the fiat is sent by the provider, who marks it themselves',
      );
    }
    if (order.status !== 'FUNDED') {
      throw new ConflictException(
        `this order is ${order.status}; only a FUNDED top-up can be attested`,
      );
    }

    const contractId = contractIdFor(order, this.cfg);
    let outcome: { submission: string; txHash?: string; error?: string };
    let refusal: unknown;
    try {
      const result = await this.attestor.attest(contractId, order.tradeId, Number(refundOpensAt(order)));
      outcome = { submission: result.status, txHash: result.hash };
    } catch (err) {
      refusal = err;
      outcome = { submission: 'NOT_SUBMITTED', error: err instanceof Error ? err.message : String(err) };
    }

    let recorded = true;
    try {
      await recordAudit(this.prisma as any, {
        actorAddress,
        action: 'order.attestFiatPaid',
        targetType: 'Order',
        targetId: order.id,
        before: auditPayload({ status: order.status, contractId, tradeId: order.tradeId }),
        after: auditPayload({ evidence, ...outcome }),
      });
    } catch (err) {
      recorded = false;
      this.log.error(
        `order.attestFiatPaid could not be recorded for order ${order.id} — submission=${outcome.submission} tx=${outcome.txHash ?? 'none'} trade=${order.tradeId} contract=${contractId} actor=${actorAddress} evidence=${JSON.stringify(evidence)}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (outcome.submission === 'NOT_SUBMITTED') {
      if (refusal instanceof HttpException) {
        throw refusal;
      }
      throw new InternalServerErrorException(
        recorded
          ? `this attestation was not submitted, and the attempt is recorded: ${outcome.error}`
          : `this attestation was not submitted, and the attempt could not be recorded either: ${outcome.error}`,
      );
    }
    if (outcome.submission !== 'SUCCESS') {
      throw new BadGatewayException(
        `the chain refused this attestation (${outcome.submission}, tx ${outcome.txHash}) — the deposit is still FUNDED`,
      );
    }

    const moved = await this.prisma.order.updateMany({
      where: { id: order.id, status: 'FUNDED' },
      data: { status: 'FIAT_PAID' },
    });
    if (moved.count > 0) {
      try {
        await this.notifications.notifyOrderStatus(order, 'FIAT_PAID');
      } catch (err) {
        this.log.error(`order ${order.id} attested and moved to FIAT_PAID, but the provider was not told: ${err instanceof Error ? err.message : String(err)}`);
      }
    } else {
      this.log.warn(`order ${order.id} was attested on chain (${outcome.txHash}) but its row had already left FUNDED`);
    }

    return { orderId: order.id, submission: outcome.submission, txHash: outcome.txHash };
  }

  private async providerReceiptOrder(orderId: string, caller: string): Promise<ProviderReceiptOrder> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        tradeId: true,
        contractId: true,
        flow: true,
        status: true,
        fiatAmount: true,
        fiatCurrency: true,
        ref: true,
        payDeadline: true,
        confirmDeadline: true,
        lp: { select: { stellarAddress: true } },
      },
    });
    if (!order) {
      throw new NotFoundException(NOT_FOUND);
    }
    if (order.lp?.stellarAddress !== caller) {
      throw new ForbiddenException('Only the provider assigned to this order can confirm its payment.');
    }
    return order;
  }

  private async forProvider<T>(orderId: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (err) {
      if (err instanceof HttpException) {
        if (err.getStatus() >= 500) {
          this.log.error(`confirm-receipt for order ${orderId} failed with ${err.getStatus()}: ${err.message}`, err.stack);
        }
        throw err;
      }
      this.log.error(
        `confirm-receipt for order ${orderId} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new InternalServerErrorException(PROVIDER_SERVER_ERROR);
    }
  }

  async receiptToSign(orderId: string, caller: string) {
    return this.forProvider(orderId, async () => {
      const order = await this.providerReceiptOrder(orderId, caller);
      const at = nowSecs();
      return { message: providerReceiptMessage(order, at), at };
    });
  }

  async confirmReceiptAsProvider(orderId: string, caller: string, proof: ConfirmReceiptDto) {
    return this.forProvider(orderId, async () => {
      const order = await this.providerReceiptOrder(orderId, caller);
      const now = nowSecs();
      if (!(proof.at >= now - this.cfg.challengeTtl && proof.at <= now)) {
        throw new ForbiddenException(
          'Your signed statement reached lolipay outside the time allowed for it, so nothing was recorded. Try again, and approve the new request in your wallet straight away.',
        );
      }
      const message = providerReceiptMessage(order, proof.at);
      if (!verifySep53(caller, message, proof.signature)) {
        throw new ForbiddenException(
          `This signed statement could not be verified as signed by ${caller.slice(0, 4)}…${caller.slice(-4)}, the account you are logged in with, so nothing was recorded. Make sure your wallet is using that account, then try again.`,
        );
      }
      await this.accounts.assertControlsAccount(caller);
      const receipt: SignedReceipt = { message, signature: proof.signature, receivedAt: new Date() };
      const unspent = await this.consumed.consume(
        `confirm-receipt:${order.id}:${proof.at}`,
        new Date((proof.at + this.cfg.challengeTtl + 1) * 1000),
      );
      if (!unspent) {
        throw new ForbiddenException(
          'This signed statement was already used once, so this attempt recorded nothing. Try again to sign a new one.',
        );
      }
      let entered = false;
      try {
        return await this.whileAttesting(orderId, async () => {
          entered = true;
          return this.confirmOnChain(order, caller, receipt);
        });
      } catch (err) {
        if (!entered) {
          throw new ConflictException('This order is already being confirmed. Wait a moment, then refresh it.');
        }
        throw err;
      }
    });
  }

  private async confirmOnChain(order: ProviderReceiptOrder, caller: string, receipt: SignedReceipt) {
    const contractId = contractIdFor(order, this.cfg);
    let onChain: TradeOnChain | null;
    try {
      onChain = await this.stellar.getTradeStatusStrict(contractId, order.tradeId);
    } catch (err) {
      this.log.warn(
        `confirm-receipt for order ${order.id}: the chain read failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new ConflictException(
        'The network could not be reached to check this order, so the payment was not recorded. Try again in a moment.',
      );
    }
    if (!onChain) {
      throw new ConflictException("This order's escrow was not found on the network, so the payment was not recorded.");
    }
    if (onChain.usdcProvider !== caller) {
      throw new ForbiddenException(
        'The escrow for this order was not funded from your wallet, so you cannot confirm its payment.',
      );
    }
    if (onChain.status === 'FIAT_PAID') {
      try {
        await recordAudit(this.prisma as any, {
          actorAddress: caller,
          action: 'order.providerConfirmedReceipt',
          targetType: 'Order',
          targetId: order.id,
          before: { status: order.status, contractId, tradeId: order.tradeId },
          after: { evidence: receipt, alreadyRecorded: true },
        });
      } catch (err) {
        this.log.error(
          `order.providerConfirmedReceipt could not be recorded for order ${order.id} — trade=${order.tradeId} contract=${contractId} actor=${caller} evidence=${JSON.stringify(receipt)}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      return { orderId: order.id, alreadyRecorded: true };
    }
    if (onChain.status !== 'FUNDED') {
      throw new ConflictException(
        `On the network this order is already ${onChain.status}, so there is nothing to confirm. Refresh the order.`,
      );
    }
    if (windowClosed(order)) {
      throw new ConflictException(WINDOW_CLOSED);
    }
    try {
      return await this.attestFiatPaidOnce(order.id, caller, receipt);
    } catch (err) {
      throw err instanceof HttpException ? await this.asProviderRefusal(err, order) : err;
    }
  }

  private async asProviderRefusal(err: HttpException, order: ProviderReceiptOrder): Promise<HttpException> {
    const status = err.getStatus();
    if (status === 400) {
      return new BadRequestException(
        "Only a deposit's payment can be confirmed this way. On a withdrawal, the provider sends the rupiah and marks it paid from their own wallet.",
      );
    }
    if (status === 404) {
      return new NotFoundException(NOT_FOUND);
    }
    if (status === 409) {
      if (windowClosed(order)) {
        return new ConflictException(WINDOW_CLOSED_WHILE_HANDLING);
      }
      const row = await this.prisma.order.findUnique({ where: { id: order.id }, select: { status: true } });
      return new ConflictException(
        `This order is ${row?.status ?? order.status} in lolipay's records, and only a FUNDED deposit can be confirmed as paid. Refresh it: the records can lag behind the network.`,
      );
    }
    return new HttpException(PROVIDER_SERVER_ERROR, Math.max(status, 500));
  }
}
