'use client'
import * as React from 'react'
import type { LpMe } from '@lolipay/api-client'
import { useCustomer } from '@/hooks/useCustomer'
import { identityBadge } from '@/lib/identity'
import { useOwnHeartbeat } from './PrereqCard'

const IDENTITY = 'Orders are not sent to you until your identity check passes.'
const FINISH = 'Finish it in the list below.'
const STALE =
  'Orders are paused because this app has not checked in recently. Keep it open in a browser tab with a working connection.'

export function NotReceivingReason({ me }: { me: LpMe }) {
  const { data: customer } = useCustomer()
  const { heartbeat } = useOwnHeartbeat(me)
  const badge = identityBadge(me, customer)

  let text: string | null = null
  if (me.identityAccepted === false) {
    text = badge === 'To do' || badge === 'Not finished' ? `${IDENTITY} ${FINISH}` : IDENTITY
  } else if (!heartbeat) {
    text = STALE
  }
  if (!text) return null

  return (
    <p data-testid="not-receiving-reason" className="mt-3 text-xs leading-[1.45] text-lp-paper/80">
      {text}
    </p>
  )
}
