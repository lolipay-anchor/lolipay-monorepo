import type { Order } from '@lolipay/api-client'

export type DisputePhase = 'open' | 'disputed' | 'settled'

export function disputePhase(status: Order['status']): DisputePhase {
  if (status === 'DISPUTED') return 'disputed'
  return status === 'RELEASED' || status === 'REFUNDED' ? 'settled' : 'open'
}

export function disputeFormKey(order: Pick<Order, 'status' | 'dispute_at'>): string {
  return `${disputePhase(order.status)}:${order.dispute_at ?? ''}`
}
