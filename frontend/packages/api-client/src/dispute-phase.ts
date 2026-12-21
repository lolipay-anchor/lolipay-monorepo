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

export const DISPUTE_RULE =
  'After an order is settled, you can open one dispute on it only if the USDC did not go to your wallet. If you have already opened yours, you cannot open another.'

export const supportLine = (caseRef: string): string =>
  `If something is wrong with this order, write to support@lolipay.app and name case ${caseRef}.`

export const DISPUTE_DECIDED_LINE = `${DISPUTE_DECIDED_SENTENCE} ${DISPUTE_RULE}`

export const DISPUTE_ONE_ONLY_RAW = 'already been resolved'

export const DISPUTE_ONE_ONLY_ERROR =
  'You can open only one dispute on an order after it is settled. You already opened yours on this order, and it has been decided, so you cannot open another. Nothing was sent to the network.'

export function settledWithDispute(order: Pick<Order, 'status' | 'dispute_at' | 'resolution'>): boolean {
  return disputePhase(order.status) === 'settled' && (!!order.dispute_at || !!order.resolution)
}
