import { describe, it, expect } from 'vitest'
import { gonePageText, submitErrorText } from '@/lib/submit-text'
import { NetworkRefused, OutcomeUnknown, TRY_AGAIN_LATER, retryAfter, retryAtMs } from '@/hooks/useSignOrderTx'

describe('submitErrorText', () => {
  it('adds the code after a refusal', () => {
    expect(submitErrorText('release', new NetworkRefused('txFailed'))).toMatch(/you can hold it again\. Code: txFailed\.$/)
  })
  it('adds nothing when there is no code', () => {
    expect(submitErrorText('release', new NetworkRefused(undefined))).toMatch(/you can hold it again\.$/)
  })
  it('leaves other errors as they are', () => {
    expect(submitErrorText('lock', new Error('wallet said no'))).toBe('wallet said no')
  })

  it('lock and release name the time only while it is still ahead', () => {
    const ahead = Math.floor(Date.now() / 1000) + 600
    const past = Math.floor(Date.now() / 1000) - 600
    expect(submitErrorText('lock', new OutcomeUnknown(ahead))).toContain(`gone through, or may still go through until ${retryAfter(ahead)}: if so`)
    expect(submitErrorText('lock', new OutcomeUnknown(past))).toMatch(/^Your lock has not been confirmed yet\. It may already have gone through: if so/)
    expect(submitErrorText('release', new OutcomeUnknown(past))).toMatch(/^Your release has not been confirmed yet\. It may already have gone through: if so/)
    expect(submitErrorText('release', new OutcomeUnknown(undefined))).not.toMatch(/may still go through/)
  })

  it('paid adds the rupiah sentence and turns the three server refusals into one text', () => {
    expect(submitErrorText('paid', new Error(TRY_AGAIN_LATER))).toMatch(/Try again in a few seconds\. This is not about your bank transfer: do not send the rupiah again\.$/)
    expect(submitErrorText('lock', new Error(TRY_AGAIN_LATER))).toBe(TRY_AGAIN_LATER)
    for (const raw of ['order must be in FUNDED status to mark fiat paid', 'the deadline for this call has already passed', 'the trade is not in a state that allows this call']) {
      expect(submitErrorText('paid', new Error(raw))).toMatch(/^This order cannot be marked as paid now\./)
    }
  })

  it('paid names the button of the sheet that shows it, in full for both', () => {
    const unclaimed = submitErrorText('paid', new OutcomeUnknown(undefined))
    const claimed = submitErrorText('paid', new OutcomeUnknown(undefined), true)
    expect(unclaimed).toBe('Your "I\'ve paid" has not been confirmed yet. It may already have gone through: if so, this page changes by itself. Do not send the rupiah again, and keep your receipt. The payment window can run out, so do not wait: press "Yes, I\'ve paid — sign" again. The order cannot be marked as paid twice. If this form closes by itself, follow what the page says.')
    expect(claimed).toBe('Your record on Stellar has not been confirmed yet. It may already have gone through: if so, this page changes by itself. What you told us earlier still stands. Do not send the rupiah again, and keep your receipt. The time to press "I\'ve paid" can run out, so do not wait: press "Yes, record it — sign" again. The order cannot be marked as paid twice. If this form closes by itself, follow what the page says.')
  })

  it('the retry time is the next whole minute after the expiry plus 15 seconds', () => {
    expect(retryAtMs(0)).toBe(60_000)
    expect(retryAtMs(45)).toBe(60_000)
    expect(retryAtMs(46)).toBe(120_000)
    expect(retryAfter(46)).toBe(new Date(120_000).toLocaleString())
  })
})

describe('gonePageText', () => {
  it.each(['RELEASED', 'REFUNDED'])('%s with a dispute_at on the page says the order had a dispute', (status) => {
    expect(gonePageText({ status, dispute_at: '2026-12-20T00:00:00Z' }, null)).toMatch(/has been decided\./)
  })
  it.each(['RELEASED', 'REFUNDED'])('%s with a dispute_at only in the reply says the same', (status) => {
    expect(gonePageText({ status: 'FIAT_PAID' }, { status, dispute_at: '2026-12-20T00:00:00Z' })).toMatch(/has been decided\./)
  })
})
