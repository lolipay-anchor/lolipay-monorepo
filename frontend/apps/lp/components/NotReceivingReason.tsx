'use client'
import * as React from 'react'
import type { Eligibility, LpMe } from '@lolipay/api-client'
import { useCustomer } from '@/hooks/useCustomer'
import { acceptedAwaitingServer, hasFinishableStep, identityBadge } from '@/lib/identity'
import { formatUSDC } from '@/lib/money'
import { hasBankPaymentMethod, stakeIsReady, useOwnHeartbeat } from './PrereqCard'

const IDENTITY = 'Orders are not sent to you until your identity check passes.'
const FINISH = 'Finish it in the list below.'
const REFUSED = 'Orders are not sent to you because your identity check was refused.'
const WAITING =
  'This page is waiting for the server to confirm that your identity check counts for this provider wallet. See the list below.'
const STALE =
  'Orders are paused because this app has not checked in recently. Keep it open in a browser tab with a working connection.'
const NO_BANK =
  'Orders are not sent to you while you have no active bank payment method. Add one, or switch one back on, on the Rails tab.'
const STAKE_UNREADABLE =
  'Your stake could not be read, so this page cannot tell whether orders are sent to you. Reload this page to try again.'

export function NotReceivingReason({
  me,
  eligibility,
  eligibilityFailed,
}: {
  me: LpMe
  eligibility: Eligibility | undefined
  eligibilityFailed: boolean
}) {
  const { data: customer } = useCustomer()
  const { heartbeat, meFresh } = useOwnHeartbeat(me)
  const badge = identityBadge(me, customer)

  let text: string | null = null
  if (me.identityAccepted === false) {
    if (badge === 'Refused') text = REFUSED
    else if (acceptedAwaitingServer(me, customer)) text = WAITING
    else text = hasFinishableStep(badge, customer) ? `${IDENTITY} ${FINISH}` : IDENTITY
  } else if (!heartbeat || !meFresh) {
    text = STALE
  } else if (stakeIsReady(eligibility) === false && eligibility) {
    text = `Orders are not sent to you while less than ${formatUSDC(BigInt(eligibility.min_stake))} USDC is staked. Stake more on the Stake tab.`
  } else if (!hasBankPaymentMethod(me)) {
    text = NO_BANK
  } else if (eligibility === undefined && eligibilityFailed) {
    text = STAKE_UNREADABLE
  }
  if (!text) return null

  return (
    <p data-testid="not-receiving-reason" className="mt-3 text-xs leading-[1.45] text-lp-paper/80">
      {text}
    </p>
  )
}
