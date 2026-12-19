import type { Logger } from '@nestjs/common';
import type { Order, Prisma } from '../generated/prisma/client';
import { LP_CAPACITY_LOCK_NAMESPACE } from '../order/lp-exposure';
import { PRE_CHAIN_STATUSES } from '../order/order-status.service';
import type { NotificationService } from '../notification/notification.service';

const REFUSAL_ACTOR = 'system:identity-refusal';
const REFUSAL_CAUSE = 'the provider identity check was refused';

export async function lockProviderCapacity(tx: Prisma.TransactionClient, lpId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LP_CAPACITY_LOCK_NAMESPACE}, hashtext(${lpId}))`;
}

export async function cancelPreChainOrdersOfPerson(
  tx: Prisma.TransactionClient,
  personId: string,
): Promise<Order[]> {
  const lps = await tx.lp.findMany({ where: { personId }, select: { id: true }, orderBy: { id: 'asc' } });
  if (lps.length === 0) return [];
  for (const lp of lps) await lockProviderCapacity(tx, lp.id);
  const cancelled = await tx.order.updateManyAndReturn({
    where: { lpId: { in: lps.map((l) => l.id) }, status: { in: PRE_CHAIN_STATUSES as Order['status'][] } },
    data: { status: 'CANCELLED' },
  });
  if (cancelled.length > 0) {
    await tx.adminAudit.createMany({
      data: cancelled.map((o) => ({
        actorAddress: REFUSAL_ACTOR,
        action: 'order.cancelledByRefusal',
        targetType: 'Order',
        targetId: o.id,
        after: { status: 'CANCELLED', cause: REFUSAL_CAUSE, personId, lpId: o.lpId },
      })),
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
