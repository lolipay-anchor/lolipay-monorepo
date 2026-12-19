import type { Assignment, Order } from '@lolipay/api-client'

export type AccountKind = 'account' | 'withheld'

export const DO_NOT_PAY = 'Do not pay this order'
export const DO_NOT_SEND = 'Do not send the rupiah yet.'

export const isFundedWithdrawal = (o: Order) => o.flow !== 'TOP_UP' && o.status === 'FUNDED'

export const accountKind = (o: Order): AccountKind => (o.payment_instructions ? 'account' : 'withheld')

export const windowIsOpen = (o: Order, nowMs: number) => Math.floor(nowMs / 1000) <= o.refund_opens_at

export const showsDoNotPay = (o: Order, nowMs: number) =>
  isFundedWithdrawal(o) && (accountKind(o) !== 'account' || !windowIsOpen(o, nowMs))

export const showsStaleWarning = (o: Order, stale: boolean, nowMs: number) =>
  stale && isFundedWithdrawal(o) && accountKind(o) === 'account' && windowIsOpen(o, nowMs)

export function announcement(list: Assignment[], stale: boolean, nowMs: number) {
  if (list.some((a) => showsStaleWarning(a.order, stale, nowMs))) return DO_NOT_SEND
  if (list.some((a) => showsDoNotPay(a.order, nowMs))) return DO_NOT_PAY
  return ''
}
