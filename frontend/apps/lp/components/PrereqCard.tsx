'use client'
import * as React from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { Eligibility, LpMe } from '@lolipay/api-client'
import { StatusPill } from '@lolipay/ui'
import { OWN_BEAT_GRACE_MS, useBeatHealth } from './HeartbeatKeeper'
import { IdentityRow } from './IdentityRow'
import { meIsFresh } from '@/lib/identity'
import { clockOffsetMs } from '@/lib/clock'

function duration(ms: number): string {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours} h` : `${Math.floor(hours / 24)} d`
}

export function stakeIsReady(eligibility: Eligibility | undefined): boolean | null {
  return eligibility ? eligibility.eligible : null
}

export function hasBankPaymentMethod(me: LpMe): boolean {
  return me.paymentMethods.some((m) => m.active && m.rail === 'BANK')
}

function Row({
  id,
  ok,
  label,
  children,
}: {
  id: string
  ok: boolean | null
  label: string
  children: React.ReactNode
}) {
  return (
    <li
      className="flex items-center justify-between gap-3"
      data-testid={`prereq-${id}`}
      data-ok={ok === null ? 'unknown' : String(ok)}
    >
      <span className="text-sm text-lp-ink">{label}</span>
      <StatusPill tone={ok === null ? 'neutral' : ok ? 'green' : 'amber'}>{children}</StatusPill>
    </li>
  )
}

export function useOwnHeartbeat(me: LpMe) {
  const qc = useQueryClient()
  const { now, failingFor } = useBeatHealth()
  const meFresh = meIsFresh(qc.getQueryState(['lpMe'])?.dataUpdatedAt, now)
  const ownBeat = qc.getQueryData<number>(['lpLastBeat']) ?? 0
  const parsedServerBeat = me.lastHeartbeatAt === null ? 0 : Date.parse(me.lastHeartbeatAt)
  const serverBeat = Number.isFinite(parsedServerBeat) && parsedServerBeat > 0 ? parsedServerBeat - clockOffsetMs() : 0
  const lastBeat = Math.max(ownBeat, serverBeat)
  const age = lastBeat > 0 ? Math.max(0, Math.floor((now - lastBeat) / 1000)) : null
  const heartbeat =
    me.online &&
    ((me.matchable && meFresh) || (lastBeat > 0 && now - lastBeat < OWN_BEAT_GRACE_MS))
  return { heartbeat, age, failingFor, meFresh }
}

export function PrereqCard({ me, eligibility }: { me: LpMe; eligibility: Eligibility | undefined }) {
  const staked = stakeIsReady(eligibility)
  const paymentMethod = hasBankPaymentMethod(me)
  const { heartbeat, age, failingFor } = useOwnHeartbeat(me)

  return (
    <section
      className="rounded-lp-tile border border-lp-line bg-lp-surface p-[15px]"
      data-testid="prereq-card"
      aria-label="Ready to receive orders"
    >
      <h2 className="font-geist-mono text-[11px] uppercase tracking-[.08em] text-lp-muted">
        Ready to receive orders
      </h2>
      <ul className="mt-2 space-y-2">
        <IdentityRow me={me} />
        <Row id="stake" ok={staked} label="Staked at least the minimum">
          {staked === null ? '—' : staked ? 'Done' : 'To do'}
        </Row>
        <Row id="payment-method" ok={paymentMethod} label="A bank payment method, active">
          {paymentMethod ? 'Done' : 'To do'}
        </Row>
        <Row id="heartbeat" ok={heartbeat} label="Online, with a recent heartbeat">
          {failingFor !== null
            ? `check-in failing for ${duration(failingFor)}`
            : age === null
              ? 'not yet'
              : `last seen ${age} s ago`}
        </Row>
      </ul>
    </section>
  )
}
