import { DISPUTE_ONE_ONLY_ERROR, DISPUTE_ONE_ONLY_RAW, DISPUTE_RULE } from '@lolipay/api-client'
import { SUBMISSION_WINDOW_CLOSED } from '@lolipay/wallet'
import { OutcomeUnknown, NetworkRefused, retryAfter, retryAtMs, TRY_AGAIN_LATER } from '@/hooks/useSignOrderTx'

export type SubmitPlace = 'lock' | 'release' | 'paid' | 'dispute' | 'trustline'

function still(maxTime: number | undefined) {
  return maxTime && retryAtMs(maxTime) > Date.now()
    ? `, or may still go through until ${retryAfter(maxTime)}`
    : ''
}

const UNCONFIRMED: Record<SubmitPlace, (maxTime: number | undefined, claimed: boolean) => string> = {
  lock: (t) =>
    `Your lock has not been confirmed yet. It may already have gone through${still(t)}: if so, this page changes by itself. If "Lock USDC — sign" is still here after a minute, reload this page and press it again. The USDC cannot be locked twice for this order.`,
  release: (t) =>
    `Your release has not been confirmed yet. It may already have gone through${still(t)}: if so, this page changes by itself. If "Hold to release USDC" is still here after a minute, reload this page and hold it again. The USDC cannot be sent twice.`,
  paid: (_t, claimed) =>
    claimed
      ? 'Your record on Stellar has not been confirmed yet. It may already have gone through: if so, this page changes by itself. What you told us earlier still stands. Do not send the rupiah again, and keep your receipt. The time to press "I\'ve paid" can run out, so do not wait: press "Yes, record it — sign" again. The order cannot be marked as paid twice. If this form closes by itself, follow what the page says.'
      : 'Your "I\'ve paid" has not been confirmed yet. It may already have gone through: if so, this page changes by itself. Do not send the rupiah again, and keep your receipt. The payment window can run out, so do not wait: press "Yes, I\'ve paid — sign" again. The order cannot be marked as paid twice. If this form closes by itself, follow what the page says.',
  dispute: () =>
    'Your dispute has not been confirmed yet. It may already be open. The time to open a dispute can run out, so do not wait: press "Submit dispute — sign" again. This cannot open it twice. If the app then refuses, reload this page after a minute. If it shows "Dispute open — under review", a dispute is open.',
  trustline: () =>
    'This has not been confirmed yet, and it may already have gone through. Wait a minute, then press "Enable USDC — sign" again. If USDC is already enabled, a second time changes nothing and costs only the network fee.',
}

const REFUSED: Record<SubmitPlace, string> = {
  lock: 'The network refused this, so this try moved no USDC. The order may have changed. Reload this page. If "Lock USDC — sign" is still here, check that your wallet has enough USDC for this order and some XLM for the fee, then press it again.',
  release:
    'The network refused this, so this try moved no USDC. The order may have changed. Reload this page. If "Hold to release USDC" is still here, you can hold it again.',
  paid: 'The network refused this, so this try did not mark the order as paid. The payment window may have ended, or the order may have changed. This does not undo your bank transfer: do not send the rupiah again, and keep your receipt. Reload this page and follow what it shows.',
  dispute:
    'The network refused this, so this try did not open a dispute. The time to open one may have ended, or the order may have changed. What you wrote is still here. Press "Submit dispute — sign" to try again. If a dispute is no longer possible, the app tells you before you sign.',
  trustline:
    'The network refused this, so USDC was not enabled by this try. Your wallet may not have enough XLM: enabling USDC needs a little free XLM, plus the fee. Check that, then press "Enable USDC — sign" again.',
}

const SERVER_TEXTS: [string, string][] = [
  ['the window to raise a dispute on this trade has closed', 'The time to open a dispute on this order has ended.'],
  [DISPUTE_ONE_ONLY_RAW, DISPUTE_ONE_ONLY_ERROR],
  [
    'the trade is not in a state that allows this call',
    'A dispute cannot be sent on this order now. One may already be open. Reload this page after a minute.',
  ],
]

const NOT_RUPIAH = ' This is not about your bank transfer: do not send the rupiah again.'

const PAID_SERVER_TEXT =
  'This order cannot be marked as paid now. It may already be marked, or the payment window may have ended. Do not send the rupiah again, and keep your receipt. Reload this page and follow what it shows.'

const PAID_SERVER_RAW = [
  'order must be in FUNDED status to mark fiat paid',
  'the deadline for this call has already passed',
  'the trade is not in a state that allows this call',
]

export function submitErrorText(place: SubmitPlace, error: Error, claimed = false): string {
  if (place === 'paid' && error.message === TRY_AGAIN_LATER) return error.message + NOT_RUPIAH
  if (place === 'paid' && error.message === SUBMISSION_WINDOW_CLOSED) return error.message + NOT_RUPIAH
  if (place === 'paid' && PAID_SERVER_RAW.some((raw) => error.message.includes(raw))) return PAID_SERVER_TEXT
  if (error instanceof OutcomeUnknown) return UNCONFIRMED[place](error.maxTime, claimed)
  if (error instanceof NetworkRefused) return REFUSED[place] + (error.code ? ` Code: ${error.code}.` : '')
  if (place === 'dispute') {
    const hit = SERVER_TEXTS.find(([raw]) => error.message.includes(raw))
    if (hit) return hit[1]
  }
  return error.message
}

export const DISPUTE_GONE_FORM =
  'This order has changed since the page last refreshed. Your wallet was not asked to sign, and this try did not open a dispute. This form closes when the page shows the new status. If that takes more than a minute, copy your text and reload the page.'

export const DISPUTE_GONE_FORM_DECIDED =
  'This order has changed since the page last refreshed. A dispute was opened on it, by an earlier try of yours or by someone else, and it has been decided. Your wallet was not asked to sign, and this try did not open a dispute. This form closes when the page shows the new status. If that takes more than a minute, copy your text and reload the page.'

export const DISPUTE_GONE_PAGE =
  'Your last try did not open a dispute. Nothing from it was sent to the network, even if you signed. If an earlier try was not confirmed, it may have opened one, so reload this page first. If you still need a dispute and this page offers one, open it again.'

export const DISPUTE_GONE_PAGE_DECIDED =
  `Your try to open a dispute was stopped. It was not sent to the network, even if you signed. A dispute was opened on this order before, by an earlier try of yours or by someone else, and it has been decided. ${DISPUTE_RULE} Check the order below.`

export const DISPUTE_GONE_PAGE_OPEN =
  'One of your tries to open a dispute was stopped. It was not sent to the network, even if you signed. A dispute is open on this order now, and no other one can be opened while it is open.'

export type GoneOrder = { status: string; dispute_at?: string | null; resolution?: string | null }

const isSettled = (o: GoneOrder) => o.status === 'RELEASED' || o.status === 'REFUNDED'
const hadDispute = (o: GoneOrder) => !!o.dispute_at || !!o.resolution

export function gonePageText(page: GoneOrder, reply: GoneOrder | null): string {
  if (page.status === 'DISPUTED') return DISPUTE_GONE_PAGE_OPEN
  if ((isSettled(page) && hadDispute(page)) || (reply && isSettled(reply) && hadDispute(reply))) return DISPUTE_GONE_PAGE_DECIDED
  return DISPUTE_GONE_PAGE
}

export function goneFormText(reply: GoneOrder | null): string {
  return reply && isSettled(reply) && reply.dispute_at ? DISPUTE_GONE_FORM_DECIDED : DISPUTE_GONE_FORM
}
