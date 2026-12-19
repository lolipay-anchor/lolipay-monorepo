import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { StellarReadService } from '../stellar/stellar-read.service';
import { OrderStatus, Prisma, Rail } from '../generated/prisma/client';
import { applyBps, baseUnitsToUsdc } from '../money/money';
import { AppConfigService } from '../config/app-config.service';
import { matchableLpWhere, providerIdentity } from '../matching/matching.service';
import {
  checkPaymentDestination,
  type PaymentDestinationProblem,
} from '../order/payment-destination';

const DAY_MS = 24 * 60 * 60 * 1000;

export const PAYMENT_METHOD_BAD_CHARS_MESSAGE =
  'Those payment details contain characters this anchor cannot pass on to a depositor. Type the destination in by hand rather than pasting it.';
export const PAYMENT_METHOD_TOO_SHORT_MESSAGE =
  'Those payment details are too short for anyone to pay into. Enter the full destination and the name it belongs to.';
export const PAYMENT_METHOD_TOO_LONG_MESSAGE =
  'Those payment details are too long. Keep it to 500 characters or fewer.';
export const PAYMENT_METHOD_SECRET_KEY_MESSAGE =
  'That looks like a Stellar secret key, and this field needs a payment destination. ' +
  'If it is your secret key and not a public address, it is no longer safe to use — move your funds to a new wallet.';

const PAYMENT_METHOD_MESSAGES: Record<PaymentDestinationProblem, string> = {
  missing: PAYMENT_METHOD_TOO_SHORT_MESSAGE,
  too_long: PAYMENT_METHOD_TOO_LONG_MESSAGE,
  bad_chars: PAYMENT_METHOD_BAD_CHARS_MESSAGE,
  secret_key: PAYMENT_METHOD_SECRET_KEY_MESSAGE,
  too_short: PAYMENT_METHOD_TOO_SHORT_MESSAGE,
};

function requirePaymentDestination(raw: unknown): string {
  const check = checkPaymentDestination(raw);
  if (check.ok) return check.value;
  throw new BadRequestException(PAYMENT_METHOD_MESSAGES[check.problem]);
}

export async function personIdForWallet(
  prisma: PrismaService,
  stellarAddress: string,
): Promise<string | null> {
  const link = await prisma.walletLink.findUnique({ where: { stellarAddress } });
  return link && link.status === 'ACTIVE' ? link.personId : null;
}

function startOfUtcDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

function utcDateStr(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export interface LpEarningsDayBar {
  date: string;
  volumeUsdc: number;
  earnedUsdc: number;
}

export interface LpEarnings {
  todayTrades: number;
  todayEarnedUsdc: number;
  todayVolumeUsdc: number;
  weekBars: LpEarningsDayBar[];
  allTimeTrades: number;
  allTimeEarnedUsdc: number;
}

const LP_SELF_SELECT = {
      id: true,
      stellarAddress: true,
      status: true,
      contact: true,
      liquidityProof: true,
      online: true,
      lastHeartbeatAt: true,
      createdAt: true,
      approvedAt: true,
      paymentMethods: true,
      alertEmail: true,
} as const;

export const APPROVED_PROVIDER_APPLIED_AGAIN =
  'This wallet is already an approved provider, so nothing was changed. Reload the provider app.';

export const LP_NOT_ELIGIBLE_TO_APPLY =
  'This wallet is not eligible to apply. Contact support if you believe this is a mistake.';

@Injectable()
export class LpService {
  constructor(
    private prisma: PrismaService,
    private stellar: StellarReadService,
    private cfg: AppConfigService,
  ) {}

  async apply(address: string, contact: string, liquidityProof: string) {
    const existing = await this.prisma.lp.findUnique({
      where: { stellarAddress: address },
    });
    if (existing && (existing.status === 'SUSPENDED' || existing.status === 'REVOKED')) {
      throw new ConflictException(LP_NOT_ELIGIBLE_TO_APPLY);
    }

    if (existing?.status === 'APPROVED') {
      throw new ConflictException(APPROVED_PROVIDER_APPLIED_AGAIN);
    }

    const hasTrustline = await this.stellar.hasUsdcTrustline(address);
    if (!hasTrustline) {
      throw new BadRequestException(
        'Add a USDC trustline to your wallet before applying as an LP — you need it to receive USDC.',
      );
    }

    const personId = await personIdForWallet(this.prisma, address);

    try {
      if (existing) {
        return await this.prisma.lp.update({
          where: { stellarAddress: address, status: 'PENDING' },
          data: { contact, liquidityProof, personId: personId ?? undefined },
          select: LP_SELF_SELECT,
        });
      }
      return await this.prisma.lp.create({
        data: { stellarAddress: address, contact, liquidityProof, personId },
        select: LP_SELF_SELECT,
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && (e.code === 'P2025' || e.code === 'P2002')) {
        return this.currentApplication(address);
      }
      throw e;
    }
  }

  private async currentApplication(address: string) {
    const row = await this.prisma.lp.findUnique({ where: { stellarAddress: address }, select: LP_SELF_SELECT });
    if (row?.status === 'PENDING') return row;
    if (row?.status === 'APPROVED') throw new ConflictException(APPROVED_PROVIDER_APPLIED_AGAIN);
    throw new ConflictException(LP_NOT_ELIGIBLE_TO_APPLY);
  }

  async me(address: string) {
    const lp = await this.prisma.lp.findUnique({
      where: { stellarAddress: address },
      select: LP_SELF_SELECT,
    });
    if (!lp) return null;

    const requireAml = this.cfg.kycRequireAml;
    const counted = await this.prisma.lp.count({
      where: { ...matchableLpWhere(requireAml), id: lp.id },
    });
    const identityAccepted =
      (await this.prisma.lp.count({ where: { id: lp.id, person: providerIdentity(requireAml) } })) > 0;
    const { alertEmail, ...rest } = lp;
    return { ...rest, matchable: counted > 0, reachable: alertEmail != null, identityAccepted };
  }

  async heartbeat(address: string) {
    await this.prisma.lp.update({
      where: { stellarAddress: address },
      data: { lastHeartbeatAt: new Date() },
    });
  }

  async setAvailability(address: string, available: boolean) {
    await this.prisma.lp.update({
      where: { stellarAddress: address },
      data: { online: available },
    });
  }

  async setAlertEmail(address: string, alertEmail: string | null) {
    await this.prisma.lp.update({
      where: { stellarAddress: address },
      data: { alertEmail },
    });
  }

  async addPaymentMethod(lpAddress: string, rail: Rail, label: string, details: string) {
    const lp = await this.prisma.lp.findUnique({ where: { stellarAddress: lpAddress } });
    if (!lp) throw new NotFoundException('LP not found');

    return this.prisma.paymentMethod.create({
      data: { lpId: lp.id, rail, label, details: requirePaymentDestination(details) },
    });
  }

  async updatePaymentMethod(
    lpAddress: string,
    id: string,
    patch: { rail?: Rail; label?: string; details?: string; active?: boolean },
  ) {
    const existing = await this.prisma.paymentMethod.findFirst({
      where: { id, lp: { stellarAddress: lpAddress } },
    });
    if (!existing) throw new NotFoundException('Payment method not found');

    const data: Record<string, unknown> = {};
    if (patch.rail !== undefined) data['rail'] = patch.rail;
    if (patch.label !== undefined) data['label'] = patch.label;
    if (patch.details !== undefined) data['details'] = requirePaymentDestination(patch.details);
    if (patch.active !== undefined) data['active'] = patch.active;
    return this.prisma.paymentMethod.update({ where: { id }, data });
  }

  async deletePaymentMethod(lpAddress: string, id: string) {
    const existing = await this.prisma.paymentMethod.findFirst({
      where: { id, lp: { stellarAddress: lpAddress } },
    });
    if (!existing) throw new NotFoundException('Payment method not found');
    await this.prisma.paymentMethod.delete({ where: { id } });
  }

  private async assertIsAProvider(lpAddress: string) {
    const lp = await this.prisma.lp.findUnique({
      where: { stellarAddress: lpAddress },
      select: { id: true },
    });
    if (!lp) {
      throw new ForbiddenException('this wallet is not a registered provider');
    }
  }

  async buildStakeTx(
    lpAddress: string,
    amount: string,
  ): Promise<{ xdr: string; networkPassphrase: string }> {
    await this.assertIsAProvider(lpAddress);
    try {
      return await this.stellar.buildStakeTx(lpAddress, amount);
    } catch (err: unknown) {
      console.error('buildStakeTx RPC error:', err instanceof Error ? err.message : String(err));
      throw new ServiceUnavailableException('Stellar RPC unavailable, retry later');
    }
  }

  async buildRequestUnstakeTx(
    lpAddress: string,
    amount: string,
  ): Promise<{ xdr: string; networkPassphrase: string }> {
    await this.assertIsAProvider(lpAddress);
    try {
      return await this.stellar.buildRequestUnstakeTx(lpAddress, amount);
    } catch (err: unknown) {
      console.error('buildRequestUnstakeTx RPC error:', err instanceof Error ? err.message : String(err));
      throw new ServiceUnavailableException('Stellar RPC unavailable, retry later');
    }
  }

  async buildClaimUnstakeTx(
    lpAddress: string,
  ): Promise<{ xdr: string; networkPassphrase: string }> {
    await this.assertIsAProvider(lpAddress);
    try {
      return await this.stellar.buildClaimUnstakeTx(lpAddress);
    } catch (err: unknown) {
      console.error('buildClaimUnstakeTx RPC error:', err instanceof Error ? err.message : String(err));
      throw new ServiceUnavailableException('Stellar RPC unavailable, retry later');
    }
  }

  async getStakeInfo(lpAddress: string): Promise<{
    staked: string;
    unbonding: string;
    unbond_available_at: number;
    min_stake: string;
    eligible: boolean;
  }> {
    await this.assertIsAProvider(lpAddress);
    try {
      return await this.stellar.getStakeInfo(lpAddress);
    } catch (err: unknown) {
      console.error('getStakeInfo RPC error:', err instanceof Error ? err.message : String(err));
      throw new ServiceUnavailableException('Stellar RPC unavailable, retry later');
    }
  }

  async getEarnings(address: string): Promise<LpEarnings> {
    const lp = await this.prisma.lp.findUnique({ where: { stellarAddress: address } });

    if (!lp) throw new NotFoundException('LP not found');

    const todayStart = startOfUtcDay(new Date());
    const weekStart = new Date(todayStart.getTime() - 6 * DAY_MS);

    const [todayRows, weekRowsRaw, allTimeTrades, allTimeEarnedRaw] = await Promise.all([
      this.prisma.order.findMany({
        where: { lpId: lp.id, status: OrderStatus.RELEASED, settledAt: { gte: todayStart } },
        select: { usdcAmount: true, lpFeeBps: true },
      }),
      this.prisma.$queryRaw<{ day: string; volume: string; earned: string }[]>(Prisma.sql`
        SELECT to_char(date_trunc('day', "settledAt"), 'YYYY-MM-DD') AS day,
               SUM("usdcAmount")::text AS volume,
               SUM(("usdcAmount" * "lpFeeBps") / 10000)::text AS earned
        FROM "Order"
        WHERE "lpId" = ${lp.id} AND status = 'RELEASED' AND "settledAt" >= ${weekStart}
        GROUP BY day
        ORDER BY day ASC
      `),
      this.prisma.order.count({ where: { lpId: lp.id, status: OrderStatus.RELEASED } }),
      this.prisma.$queryRaw<{ earned: string | null }[]>(Prisma.sql`
        SELECT SUM(("usdcAmount" * "lpFeeBps") / 10000)::text AS earned
        FROM "Order"
        WHERE "lpId" = ${lp.id} AND status = 'RELEASED'
      `),
    ]);

    let todayVolumeBase = 0n;
    let todayEarnedBase = 0n;
    for (const o of todayRows) {
      todayVolumeBase += o.usdcAmount;
      todayEarnedBase += applyBps(o.usdcAmount, o.lpFeeBps);
    }

    const byDay = new Map(weekRowsRaw.map((r) => [r.day, r]));
    const weekBars: LpEarningsDayBar[] = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(todayStart.getTime() - i * DAY_MS);
      const key = utcDateStr(d);
      const row = byDay.get(key);
      weekBars.push({
        date: key,
        volumeUsdc: row ? baseUnitsToUsdc(BigInt(row.volume)) : 0,
        earnedUsdc: row ? baseUnitsToUsdc(BigInt(row.earned)) : 0,
      });
    }

    const allTimeEarnedBase = BigInt(allTimeEarnedRaw[0]?.earned ?? '0');

    return {
      todayTrades: todayRows.length,
      todayEarnedUsdc: baseUnitsToUsdc(todayEarnedBase),
      todayVolumeUsdc: baseUnitsToUsdc(todayVolumeBase),
      weekBars,
      allTimeTrades,
      allTimeEarnedUsdc: baseUnitsToUsdc(allTimeEarnedBase),
    };
  }

}
