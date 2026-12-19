'use client'
import * as React from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { Eligibility, LpMe } from '@lolipay/api-client'
import { useCustomer } from '@/hooks/useCustomer'
import { acceptedAwaitingServer, hasFinishableStep, identityBadge } from '@/lib/identity'
import { formatUSDC } from '@/lib/money'
import { hasBankPaymentMethod, stakeIsReady, useOwnHeartbeat } from './PrereqCard'

const IDENTITY = 'Orders are not sent to you until your identity check passes.'
const FINISH = 'Finish it in the list below.'
const REFUSED =
  'Orders are not sent to you because your identity check was refused. An order that was not confirmed as locked yet is cancelled. For your open orders, see the Assign tab. An order in a dispute is not listed there.'
const WAITING =
  'This page is waiting for the server to confirm that your identity check counts for this provider wallet. See the list below.'
const STALE =
  'Orders are paused because this app has not checked in recently. Keep it open in a browser tab with a working connection.'
const NO_BANK =
  'Orders are not sent to you while you have no active bank payment method. Add one, or switch one back on, on the Rails tab.'
const UNCONFIRMED =
  'This page could not check whether orders can be sent to you. New orders may still arrive, so look at the Assign tab. This page tries again by itself.'
const STAKE_UNREADABLE =
  'Your stake could not be read, so this page cannot tell whether orders are sent to you. Reload this page to try again.'

export function useNotReceiving(
  me: LpMe,
  eligibility: Eligibility | undefined,
  eligibilityFailed: boolean,
): { unconfirmed: boolean; text: string | null } {
  const qc = useQueryClient()
  const { data: customer } = useCustomer()
  const { heartbeat, meFresh } = useOwnHeartbeat(me)
  const meFailed = qc.getQueryState(['lpMe'])?.status === 'error'
  const badge = identityBadge(me, customer)
  const stakeShort = stakeIsReady(eligibility) === false && eligibility !== undefined
  const stakeUnreadable = eligibility === undefined && eligibilityFailed

  if (me.identityAccepted === false) {
    if (badge === 'Refused') return { unconfirmed: false, text: REFUSED }
    if (acceptedAwaitingServer(me, customer)) return { unconfirmed: false, text: WAITING }
    return { unconfirmed: false, text: hasFinishableStep(badge, customer) ? `${IDENTITY} ${FINISH}` : IDENTITY }
  }
  if (!heartbeat) return { unconfirmed: false, text: STALE }
  if (stakeShort && eligibility) {
    return {
      unconfirmed: false,
      text: `Orders are not sent to you while less than ${formatUSDC(BigInt(eligibility.min_stake))} USDC is staked. Stake more on the Stake tab.`,
    }
  }
  if (!hasBankPaymentMethod(me)) return { unconfirmed: false, text: NO_BANK }
  if (stakeUnreadable) return { unconfirmed: true, text: STAKE_UNREADABLE }
  if (!meFresh) return { unconfirmed: true, text: meFailed ? UNCONFIRMED : null }
  return { unconfirmed: false, text: null }
}

export function NotReceivingReason({
  me,
  eligibility,
  eligibilityFailed,
}: {
  me: LpMe
  eligibility: Eligibility | undefined
  eligibilityFailed: boolean
}) {
  const { text } = useNotReceiving(me, eligibility, eligibilityFailed)
  if (!text) return null

  return (
    <p data-testid="not-receiving-reason" className="mt-3 text-xs leading-[1.45] text-lp-paper/80">
      {text}
    </p>
  )
}

export function OnlineLabel({
  me,
  matchable,
  eligibility,
  eligibilityFailed,
}: {
  me: LpMe
  matchable: boolean
  eligibility: Eligibility | undefined
  eligibilityFailed: boolean
}) {
  const { unconfirmed } = useNotReceiving(me, eligibility, eligibilityFailed)
  if (matchable) return <>Online — accepting orders</>
  return <>{unconfirmed ? 'Online — status not confirmed' : 'Online — not receiving orders'}</>
}
