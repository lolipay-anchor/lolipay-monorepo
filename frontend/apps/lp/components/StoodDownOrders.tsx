'use client'

import * as React from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { getAssignments } from '@lolipay/api-client'
import type { Order } from '@lolipay/api-client'
import { client } from '@/lib/client'
import { AssignmentCard } from '@/app/assignments/page'

const PRE_CHAIN: Order['status'][] = ['CREATED', 'MATCHED', 'AWAITING_ONCHAIN']

export function StoodDownOrders() {
  const qc = useQueryClient()
  const { data, isError, fetchStatus, errorUpdateCount } = useQuery({
    queryKey: ['stoodDownAssignments'],
    queryFn: () => getAssignments(client),
    refetchInterval: 7_000,
  })

  const failed = isError || fetchStatus === 'paused' || (data === undefined && errorUpdateCount > 0)
  const open = (data ?? []).filter((a) => !PRE_CHAIN.includes(a.order.status))

  return (
    <div className="w-full space-y-4">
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
          onRefetch={() => qc.invalidateQueries({ queryKey: ['stoodDownAssignments'] })}
        />
      ))}
    </div>
  )
}
