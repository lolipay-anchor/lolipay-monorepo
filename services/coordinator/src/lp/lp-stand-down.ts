import type { Logger } from '@nestjs/common';
import type { Order, Prisma } from '../generated/prisma/client';
import { LP_CAPACITY_LOCK_NAMESPACE } from '../order/lp-exposure';
import { PRE_CHAIN_STATUSES } from '../order/order-status.service';
import { STOOD_DOWN_LP_WHERE } from './lp-standing';
import { recordAudit, type AuditAction } from '../admin/admin-audit';
import type { NotificationService } from '../notification/notification.service';

const REFUSAL_ACTION: AuditAction = 'order.cancelledByStandDown';
const REFUSAL_ACTOR = 'system:provider-stand-down';
const REFUSAL_CAUSE = 'the provider was not in good standing';

export async function lockProviderCapacity(tx: Prisma.TransactionClient, lpId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LP_CAPACITY_LOCK_NAMESPACE}, hashtext(${lpId}))`;
}

export async function cancelPreChainOrdersOfRefused(tx: Prisma.TransactionClient): Promise<Order[]> {
  const lps = await tx.lp.findMany({
    where: STOOD_DOWN_LP_WHERE,
    select: { id: true },
  });
  if (lps.length === 0) return [];
  const reachable = await tx.order.findMany({
    where: { lpId: { in: lps.map((l) => l.id) }, status: { in: PRE_CHAIN_STATUSES as Order['status'][] } },
    select: { id: true, status: true },
  });
  if (reachable.length === 0) return [];
  const was = new Map(reachable.map((o) => [o.id, o.status]));
  const cancelled = await tx.order.updateManyAndReturn({
    where: { id: { in: reachable.map((o) => o.id) }, status: { in: PRE_CHAIN_STATUSES as Order['status'][] } },
    data: { status: 'CANCELLED' },
  });
  for (const o of cancelled) {
    await recordAudit(tx as any, {
      actorAddress: REFUSAL_ACTOR,
      action: REFUSAL_ACTION,
      targetType: 'Order',
      targetId: o.id,
      before: { status: was.get(o.id) },
      after: { status: 'CANCELLED', cause: REFUSAL_CAUSE, lpId: o.lpId },
    });
  }
  return cancelled;
}

export async function announceCancelled(
  notifications: Pick<NotificationService, 'notifyOrderStatus'>,
  log: Logger,
  orders: Order[],
): Promise<void> {
  for (const order of orders) {
    try {
      await notifications.notifyOrderStatus(order, 'CANCELLED');
    } catch (err) {
      log.warn(`refusal: notify failed for order ${order.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
