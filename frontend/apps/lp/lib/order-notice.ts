import type { Assignment, Order } from '@lolipay/api-client'

export type AccountKind = 'account' | 'withheld'

export const DO_NOT_PAY = 'Do not pay this order'
export const DO_NOT_SEND = 'Do not send the rupiah yet.'

export const isFundedWithdrawal = (o: Order) => o.flow !== 'TOP_UP' && o.status === 'FUNDED'

export const HIDE_BEFORE_END_S = 600

const SENTENCE_FROM_MS = 60_000

export const accountHideAt = (o: Order) => new Date((o.refund_opens_at - HIDE_BEFORE_END_S) * 1000).toLocaleString()

export const accountKind = (o: Order, nowMs: number): AccountKind =>
  o.payment_instructions && Math.floor(nowMs / 1000) <= o.refund_opens_at - HIDE_BEFORE_END_S ? 'account' : 'withheld'

export const windowIsOpen = (o: Order, nowMs: number) => Math.floor(nowMs / 1000) <= o.refund_opens_at

export const showsDoNotPay = (o: Order, nowMs: number) =>
  isFundedWithdrawal(o) && (accountKind(o, nowMs) !== 'account' || !windowIsOpen(o, nowMs))

export const showsStaleWarning = (o: Order, stale: boolean, nowMs: number) =>
  stale && isFundedWithdrawal(o) && accountKind(o, nowMs) === 'account' && windowIsOpen(o, nowMs)

export function announcement(list: Assignment[], stale: boolean, nowMs: number) {
  if (list.some((a) => showsStaleWarning(a.order, stale, nowMs))) return DO_NOT_SEND
  if (list.some((a) => showsDoNotPay(a.order, nowMs))) return DO_NOT_PAY
  return ''
}

export function clockSentence(o: Order, nowMs: number, offsetMs: number, what: string) {
  if (Math.abs(offsetMs) < SENTENCE_FROM_MS || !windowIsOpen(o, nowMs)) return ''
  const minutes = Math.round(Math.abs(offsetMs) / 60_000)
  const left = Math.floor((o.refund_opens_at * 1000 - nowMs) / 60_000)
  const remaining = left < 1 ? 'less than a minute' : `about ${left} min`
  return `The clock on this device is about ${minutes} min ${offsetMs < 0 ? 'fast' : 'slow'}. Do not go by it: you have ${remaining} left to ${what}.`
}
