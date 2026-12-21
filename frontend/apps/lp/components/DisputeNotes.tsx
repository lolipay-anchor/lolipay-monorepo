'use client'

import * as React from 'react'
import type { Order } from '@lolipay/api-client'
import type { DisputeNote, NoteApi } from '@/lib/dispute-notes'

export function useDisputeNotes(orders: Order[] | undefined) {
  const [notes, setNotes] = React.useState<DisputeNote[]>([])
  const listed = React.useRef(orders)
  React.useLayoutEffect(() => {
    listed.current = orders
  })
  const kept = notes.filter((n) => {
    const seen = orders?.find((o) => o.id === n.orderId)
    if (!seen) return true
    if (n.refusal && seen.status !== n.status) return false
    if (!(n.kind === 'unconfirmed' || n.opens)) return true
    if (n.opens && seen.status === 'DISPUTED') return true
    return (seen.dispute_at ?? null) === n.disputeAt
  })
  if (kept.length !== notes.length) setNotes(kept)
  const api = React.useMemo<NoteApi>(
    () => ({
      add: (n) => setNotes((cur) => [n, ...cur.filter((c) => !(c.orderId === n.orderId && c.kind === n.kind))]),
      press: (id) => setNotes((cur) => cur.filter((c) => !(c.orderId === id && c.kind === 'result'))),
      current: (id) => listed.current?.find((o) => o.id === id),
      confirmed: (id) => setNotes((cur) => cur.filter((c) => !(c.orderId === id && c.kind === 'unconfirmed'))),
    }),
    [],
  )
  return { notes: kept, api }
}

export function DisputeNotes({ notes }: { notes: DisputeNote[] }) {
  if (notes.length === 0) return null
  return (
    <div className="mb-3 space-y-2">
      {notes.map((n) => (
        <p
          key={`${n.orderId}:${n.kind}`}
          role={n.tone === 'alert' ? 'alert' : 'status'}
          data-testid="dispute-note"
          className={
            n.tone === 'alert'
              ? 'rounded-xl border border-lp-danger/40 bg-lp-danger-soft p-3 text-sm text-lp-danger'
              : 'rounded-xl border border-lp-amber/40 bg-lp-amber-soft p-3 text-sm text-lp-ink'
          }
        >
          {n.text}
        </p>
      ))}
    </div>
  )
}
