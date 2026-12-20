import type { Order } from './types'

export type DisputePhase = 'open' | 'disputed' | 'settled'

export function disputePhase(status: Order['status']): DisputePhase {
  if (status === 'DISPUTED') return 'disputed'
  return status === 'RELEASED' || status === 'REFUNDED' ? 'settled' : 'open'
}

export function disputeFormKey(order: Pick<Order, 'status' | 'dispute_at'>): string {
  return `${disputePhase(order.status)}:${order.dispute_at ?? ''}`
}

export const DISPUTE_DECIDED_SENTENCE = 'A dispute was opened on this order before, by you or by someone else, and it has been decided.'

export const DISPUTE_DECIDED_LINE = `${DISPUTE_DECIDED_SENTENCE} If you open a dispute now, it is a new one.`

export function settledWithDispute(order: Pick<Order, 'status' | 'dispute_at' | 'resolution'>): boolean {
  return disputePhase(order.status) === 'settled' && (!!order.dispute_at || !!order.resolution)
}
