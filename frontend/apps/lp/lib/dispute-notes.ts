import { settledWithDispute } from '@lolipay/api-client'
import type { Order } from '@lolipay/api-client'

export type DisputeNote = {
  orderId: string
  text: string
  kind: 'unconfirmed' | 'result'
  tone: 'alert' | 'status'
  disputeAt: string | null
  opens?: boolean
  refusal?: boolean
  status?: Order['status']
}

export type NoteApi = {
  add: (note: DisputeNote) => void
  press: (orderId: string) => void
  confirmed: (orderId: string) => void
  current: (orderId: string) => Order | undefined
}

type Newest = Pick<Order, 'status' | 'dispute_at' | 'resolution'>

export const settledAndDecided = settledWithDispute

export function orderLabel(order: Pick<Order, 'id'>, usdc: string, fiat: string) {
  return `Order #${order.id.slice(-6).toUpperCase()} (${usdc} USDC, ${fiat})`
}

export const CHECK_BEFORE_AGAIN =
  'Check the order before you press Open dispute again. An earlier try that was not confirmed may have opened one.'

function ending(newest: Newest, signed: boolean) {
  if (newest.status === 'DISPUTED') {
    return signed
      ? 'A dispute is open on it now, but it is not the one you just signed. No other one can be opened while it is open.'
      : 'A dispute is open on it now, and no other one can be opened while it is open.'
  }
  if (settledAndDecided(newest)) {
    return 'A dispute was opened on it before, by you or by someone else, and it has been decided. If you open a dispute now, it is a new one.'
  }
  return CHECK_BEFORE_AGAIN
}

export const stoppedBeforeWallet = (label: string, newest: Newest) =>
  `${label} has changed, so your press was stopped. Your wallet was not asked to sign, and this press did not open a dispute. ${ending(newest, false)}`

export const stoppedAfterWallet = (label: string, newest: Newest) =>
  `${label} changed while your wallet was open. You signed, but the dispute was not sent to the network, so this press did not open one. ${ending(newest, true)}`

export const couldNotCheck = (label: string) =>
  `We could not check ${label}, so your press was stopped. Your wallet was not asked to sign, and this press did not open a dispute. ${CHECK_BEFORE_AGAIN}`

export const couldNotCheckAfterWallet = (label: string) =>
  `We could not check ${label} after you signed, so your press was stopped. Your signature was not sent to the network or kept by this app, and this press did not open a dispute. ${CHECK_BEFORE_AGAIN}`

export const disputeNotConfirmed = (label: string, until: string | null) =>
  `The dispute on ${label} has not been confirmed yet. It may already be open, or may still open${until ? ` until ${until}` : ''}. If the order shows DISPUTED, is missing from this page, or has changed since your press, do not press Open dispute again: this try may have gone through, and once it is decided, another press opens a new dispute. If you are not sure, write to support@lolipay.app and name the case. If the order has not changed, you can press again.`

export const readLimit = { ms: 5000 }
