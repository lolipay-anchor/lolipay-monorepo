import { ConflictException, HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { StellarReadService } from '../stellar/stellar-read.service';
import { AppConfigService } from '../config/app-config.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { NotificationService, caseOf } from '../notification/notification.service';
import { TradeOnChain } from '../stellar/stellar-read.types';
import { verifyTradeMatchesOrder } from './trade-binding';
import { contractIdFor } from './order.params';
import { MAX_DISPUTE_WINDOW_SECS, RESOLVER_WINDOW_SECS } from '../config/contract-limits';
import { notYetBoundOnChain } from './trade-binding';
import { providerStoodDown } from '../lp/lp-standing';
import { Prisma } from '../generated/prisma/client';
import { holderOf } from './dispute.util';
import { DISPUTE_CANNOT_OPEN, DISPUTE_HOLDER } from './dispute-statement.sentences';

export const REFRESH_FROM_CHAIN_STATUSES = [
  'MATCHED',
  'AWAITING_ONCHAIN',
  'FUNDED',
  'FIAT_PAID',
  'DISPUTED',
];

export const PRE_CHAIN_STATUSES = ['CREATED', 'MATCHED', 'AWAITING_ONCHAIN'];

export const STATUS_ORDER = [
  'CREATED',
  'MATCHED',
  'AWAITING_ONCHAIN',
  'FUNDED',
  'FIAT_PAID',
  'DISPUTED',
  'RELEASED',
  'REFUNDED',
  'EXPIRED',
  'CANCELLED',
];


export function isAhead(newStatus: string, currentStatus: string): boolean {
  const newIdx = STATUS_ORDER.indexOf(newStatus);
  const curIdx = STATUS_ORDER.indexOf(currentStatus);
  return newIdx > curIdx;
}

export function settlementFieldsFrom(onChain: TradeOnChain): Record<string, unknown> {
  if (onChain.status === 'DISPUTED') {
    return onChain.settledAt > 0 ? { settledAt: new Date(onChain.settledAt * 1000) } : {};
  }
  if (onChain.status !== 'RELEASED' && onChain.status !== 'REFUNDED') return {};
  return {
    settledStatus: onChain.status,
    settledAt: onChain.settledAt > 0 ? new Date(onChain.settledAt * 1000) : new Date(),
    ...(onChain.postSettleDeadline === undefined ? {} : { postSettleDeadline: onChain.postSettleDeadline }),
    ...(onChain.slashDeadline === undefined ? {} : { slashDeadline: onChain.slashDeadline }),
    ...(typeof onChain.liabilityEstablished === 'boolean'
      ? { liabilityEstablished: onChain.liabilityEstablished }
      : {}),
  };
}

export function disputeTimeFrom(onChain: TradeOnChain): { disputeAt?: Date } {
  if (onChain.status !== 'DISPUTED' || !onChain.resolverDeadline) return {};
  const raisedAt = Number(onChain.resolverDeadline) - RESOLVER_WINDOW_SECS;
  return raisedAt > 0 ? { disputeAt: new Date(raisedAt * 1000) } : {};
}

export function chainWriteWhere(id: string, status: string, onChain: TradeOnChain): Record<string, unknown> | null {
  if (status !== 'DISPUTED') return { id, status };
  if (!onChain.resolverDeadline) return null;
  const raisedAt = Number(onChain.resolverDeadline) - RESOLVER_WINDOW_SECS;
  if (!(raisedAt > 0)) return null;
  return { id, status, disputeAt: { lte: new Date(raisedAt * 1000) } };
}

export function disputeUnchecked(orderId: string): HttpException {
  return new HttpException(
    `We could not check if a dispute can still be opened on this order, so none was opened and nothing was signed. Try once more now, because the time for it may be short. If you see this message again, write to support@lolipay.app right away and name case ${caseOf(orderId)}.`,
    HttpStatus.SERVICE_UNAVAILABLE,
  );
}

@Injectable()
export class OrderStatusService {
  private readonly log = new Logger('OrderStatusService');

  constructor(
    private prisma: PrismaService,
    private stellar: StellarReadService,
    private cfg: AppConfigService,
    private realtime?: RealtimeGateway,
    private notifications?: NotificationService,
  ) {}

  async writeNotice(tx: Prisma.TransactionClient, order: any, onChain: TradeOnChain): Promise<void> {
    if (!this.notifications) return;
    order = { ...order, ...settlementFieldsFrom(onChain) };
    const { disputeAt } = disputeTimeFrom(onChain);
    if (onChain.status === 'DISPUTED') {
      if (disputeAt) await this.notifications.writeOrderStatus(tx, order, 'DISPUTED', { disputedAt: disputeAt });
      return;
    }
    await this.notifications.writeOrderStatus(tx, order, onChain.status as any);
  }

  contractIdFor(order: { contractId?: string | null }): string {
    return contractIdFor(order, this.cfg);
  }

  async assertCallerMayRaise(order: any, role: 'user' | 'lp', opts?: { attempts: number }): Promise<TradeOnChain> {
    let live;
    try {
      live = await this.stellar.getTradeStatusStrict(this.contractIdFor(order), order.tradeId, opts);
    } catch {
      throw disputeUnchecked(order.id);
    }
    if (!live) throw disputeUnchecked(order.id);
    if (holderOf(order) === role || holderOf({ flow: order.flow, status: live.status }) === role) {
      throw new ConflictException(DISPUTE_HOLDER(order.id));
    }
    if (live.status === 'DISPUTED') {
      throw new ConflictException(DISPUTE_CANNOT_OPEN(order.id));
    }
    return live;
  }

  async tradeBindsToOrder(onChain: TradeOnChain, order: any): Promise<boolean> {
    if (!notYetBoundOnChain(order.status)) return true;

    const mismatches = verifyTradeMatchesOrder(onChain, order);
    if (mismatches.length > 0) {
      this.log.error(
        `order ${order.id} (tradeId ${order.tradeId}): REFUSING to bind — the on-chain trade does not match the order. ${mismatches.join(' | ')}`,
      );
      return false;
    }

    if (
      order.flow === 'TOP_UP' &&
      onChain.status === 'FUNDED' &&
      order.lpId &&
      (await providerStoodDown(this.prisma, order.lpId))
    ) {
      this.log.warn(
        `order ${order.id} (tradeId ${order.tradeId}): NOT binding the lock — the provider has stood down since the order was assigned`,
      );
      return false;
    }
    return true;
  }

  async withPostSettleDeadline(order: any): Promise<any> {
    if ((order.status !== 'RELEASED' && order.status !== 'REFUNDED') || order.postSettleDeadline) return order;
    if (order.settledAt && order.settledAt.getTime() + MAX_DISPUTE_WINDOW_SECS * 1000 < Date.now()) return order;
    const unchecked = () => disputeUnchecked(order.id);
    let onChain;
    try {
      onChain = await this.stellar.getTradeStatusStrict(this.contractIdFor(order), order.tradeId);
    } catch {
      throw unchecked();
    }
    if (!onChain || !onChain.postSettleDeadline) throw unchecked();
    await this.prisma.order.updateMany({
      where: { id: order.id, postSettleDeadline: null },
      data: { postSettleDeadline: onChain.postSettleDeadline },
    });
    return { ...order, postSettleDeadline: onChain.postSettleDeadline };
  }

  async refreshOrderStatus(id: string, order: any): Promise<any> {
    if (!REFRESH_FROM_CHAIN_STATUSES.includes(order.status)) {
      return order;
    }
    const onChain = await this.stellar.getTradeStatus(this.contractIdFor(order), order.tradeId);

    if (onChain && !(await this.tradeBindsToOrder(onChain, order))) return order;

    if (onChain && isAhead(onChain.status, order.status)) {
      const where = chainWriteWhere(id, order.status, onChain);
      if (!where) return order;
      let written: { count: number };
      try {
        written = await this.prisma.$transaction(async (tx) => {
          const w = await tx.order.updateMany({
            where,
            data: {
              status: onChain.status as any,
              ...disputeTimeFrom(onChain),
              ...settlementFieldsFrom(onChain),
            },
          });
          if (w.count > 0) await this.writeNotice(tx, order, onChain);
          return w;
        });
      } catch (err) {
        this.log.warn(
          `status refresh of order ${id} to ${onChain.status} failed and was not written: ${err instanceof Error ? err.message : String(err)}`,
        );
        return order;
      }
      const updated = await this.prisma.order.findUnique({
        where: { id },
        include: { lp: true },
      });
      if (!updated) return order;
      if (written.count === 0) return updated;

      this.realtime?.emitOrderUpdate({
        id: updated.id,
        status: updated.status,
        flow: updated.flow,
        userAddress: updated.userAddress,
        lpWallet: updated.lpWallet,
      });
      return updated;
    }
    return order;
  }
}
