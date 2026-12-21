'use client'

import * as React from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { getAssignments } from '@lolipay/api-client'
import type { Order } from '@lolipay/api-client'
import { client } from '@/lib/client'
import { AssignmentCard } from '@/app/assignments/page'
import { DisputeNotes, useDisputeNotes } from '@/components/DisputeNotes'
import { Announce } from '@/components/Announce'
import { useListStale } from '@/hooks/useListStale'
import { announcement } from '@/lib/order-notice'
import { clock, noteServerTime } from '@/lib/clock'

const PRE_CHAIN: Order['status'][] = ['CREATED', 'MATCHED', 'AWAITING_ONCHAIN']

export function StoodDownOrders() {
  const qc = useQueryClient()
  const { data, isError, fetchStatus, errorUpdateCount, dataUpdatedAt } = useQuery({
    queryKey: ['stoodDownAssignments'],
    queryFn: () => getAssignments(client, noteServerTime),
    refetchInterval: 7_000,
  })

  const failed = isError || fetchStatus === 'paused' || (data === undefined && errorUpdateCount > 0)
  const stale = useListStale(data !== undefined, dataUpdatedAt, failed)
  const open = (data ?? []).filter((a) => !PRE_CHAIN.includes(a.order.status))
  const disputeNotes = useDisputeNotes(data?.map((a) => a.order))

  return (
    <div className="w-full space-y-4">
      <Announce text={announcement(open, stale, clock())} testId="stood-down-orders-announce" />
      <DisputeNotes notes={disputeNotes.notes} />
      {failed && (
        <p className="text-center text-sm text-lp-danger" role="alert">
          Assignments could not be loaded. This page tries again by itself.
        </p>
      )}
      {!failed && data && open.length === 0 && (
        <p data-testid="stood-down-empty" className="text-center text-sm text-lp-muted">
          You have no open orders to finish. An order in a dispute is not listed here.
        </p>
      )}
      {open.map((a) => (
        <AssignmentCard
          key={a.order.id}
          assignment={a}
          stale={stale}
          notes={disputeNotes.api}
          onRefetch={() => qc.invalidateQueries({ queryKey: ['stoodDownAssignments'] })}
        />
      ))}
    </div>
  )
}
