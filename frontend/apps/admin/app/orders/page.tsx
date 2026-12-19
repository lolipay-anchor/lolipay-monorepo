'use client'

import { txUrl } from '@/lib/explorer'

import * as React from 'react'
import { useSearchParams } from 'next/navigation'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { rpc, TransactionBuilder } from '@stellar/stellar-sdk'
import { getAdminOrders, getResolveTx, getSlashTx, getSlashState, downloadOrderProof, downloadDisputeEvidence, getAdminOrderRisk, attestFiatPaid } from '@lolipay/api-client'
import type { Order, OrderStatus } from '@lolipay/api-client'
import { useWallet } from '@lolipay/wallet'
import { Card, StatusPill, Button, SegmentProgress, NAV_CLEARANCE_CLASS } from '@lolipay/ui'
import { AppHeader } from '@/components/AppHeader'
import { client } from '@/lib/client'
import { formatIDR, formatUSDC } from '@/lib/money'
import { useRealtimeChannel } from '@/hooks/useRealtimeChannel'

export type SubmitFn = (signedXdr: string, networkPassphrase: string) => Promise<unknown>

export async function defaultSubmit(signedXdr: string, networkPassphrase: string) {
  const server = new rpc.Server(
    process.env.NEXT_PUBLIC_RPC_URL ?? 'https://soroban-testnet.stellar.org',
  )
  const tx = TransactionBuilder.fromXDR(signedXdr, networkPassphrase)
  const res = await server.sendTransaction(tx)
  if (res.status !== 'PENDING') throw new Error(`Submission failed (${res.status})`)
  await waitForTx(server, res.hash)
  return res
}

const sleepMs = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export async function waitForTx(
  server: { getTransaction: (hash: string) => Promise<{ status: string }> },
  hash: string,
  sleep: (ms: number) => Promise<void> = sleepMs,
  tries = 20,
  delayMs = 1500,
): Promise<'SUCCESS' | 'UNCONFIRMED'> {
  for (let i = 0; i < tries; i++) {
    const { status } = await server.getTransaction(hash)
    if (status === 'SUCCESS') return 'SUCCESS'
    if (status === 'FAILED') throw new Error('The transaction failed on the network.')
    await sleep(delayMs)
  }
  return 'UNCONFIRMED'
}

const TX_HASH = /^[0-9a-f]{64}$/i

function SettlementLink({ hash }: { hash: string | null | undefined }) {
  if (!hash) return null
  const url = txUrl(hash)
  const mono = 'text-xs font-semibold font-geist-mono break-all'
  if (!url) {
    return (
      <span data-testid="settlement-hash" className={mono}>
        {hash}
      </span>
    )
  }
  return (
    <a data-testid="settlement-link" href={url} target="_blank" rel="noopener noreferrer" className={`${mono} underline`}>
      {hash}
    </a>
  )
}

const PRE_SETTLEMENT_HELP =
  "The USDC is still in the escrow. Release if the rupiah arrived in full. Refund if it did not. When you sign, the escrow pays the side named on the button, and this cannot be undone. A release takes the trade fees off first, and a refund pays the full amount. Nothing comes out of the provider's stake."
const SETTLED_QUESTION_TOP_UP =
  'Decide for the user if their rupiah reached the provider in full. Decide for the provider if it did not.'
const SETTLED_QUESTION_WITHDRAW =
  "Decide for the user if the provider's rupiah did not reach them in full. Decide for the provider if it did."
const PROVIDER_HOLDS_HELP =
  "The provider has the USDC, and signing moves none. If you decide for the user, the recovery panel below lets you pay them from the provider's stake, for a limited time. Deciding for the provider usually ends that chance, but does not cancel an earlier decision for the user."
const USER_HOLDS_HELP =
  'The user has the USDC, and signing moves none. There is nothing to recover here. Your decision is recorded and can count against the side that loses.'

const SLASH_UNREADABLE =
  'The recovery status of this trade could not be fully read from the chain. Reload this page. Before you press Recover, check how much has already been recovered and how long you have left, even if you have just signed.'
const BEHIND_VERDICT =
  'This dispute was decided against the provider, but the chain answer on this page is from before that decision. Reload this page to see how much time is left. Until then, Recover may be refused.'
const DRAFT_HEADING = 'Unconfirmed dispute'
const DRAFT_TEXT =
  'Our server has not seen a signed dispute for this order on the chain. The filer may not have signed, or may have signed moments ago. You can decide only when this shows as an open dispute.'

function usdcHolder(order: Order): 'provider' | 'user' | null {
  const where = order.settled_status ?? (order.status === 'RELEASED' || order.status === 'REFUNDED' ? order.status : null)
  if (!where) return null
  const providerHolds = order.flow === 'TOP_UP' ? where === 'REFUNDED' : where === 'RELEASED'
  return providerHolds ? 'provider' : 'user'
}

export function ResolveActions({
  order,
  onResolved,
  submitFn = defaultSubmit,
}: {
  order: Order
  onResolved: () => void
  submitFn?: SubmitFn
}) {
  const wallet = useWallet()
  const [busy, setBusy] = React.useState<null | 'release' | 'refund'>(null)
  const [error, setError] = React.useState<string | null>(null)

  async function resolve(outcome: 'release' | 'refund') {
    setBusy(outcome)
    setError(null)
    try {
      const { xdr, networkPassphrase } = await getResolveTx(client, order.id, outcome)
      const signedXdr = await wallet.signTransaction(xdr, networkPassphrase)
      await submitFn(signedXdr, networkPassphrase)
      onResolved()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Resolve failed')
    } finally {
      setBusy(null)
    }
  }

  const isTopUp = order.flow === 'TOP_UP'
  const settled = !!order.settled_at
  const releaseLabel = settled
    ? isTopUp ? 'Decide for the user' : 'Decide for the provider'
    : isTopUp ? 'Release to user' : 'Release to provider'
  const refundLabel = settled
    ? isTopUp ? 'Decide for the provider' : 'Decide for the user'
    : isTopUp ? 'Refund to provider' : 'Refund to user'
  const userFirst = settled && !isTopUp
  const holder = usdcHolder(order)
  const settledQuestion = isTopUp ? SETTLED_QUESTION_TOP_UP : SETTLED_QUESTION_WITHDRAW
  const buttons = [
    <Button
      key="release"
      size="sm"
      variant={settled ? 'outline' : 'primary'}
      className="flex-1"
      loading={busy === 'release'}
      disabled={!!busy}
      onClick={() => resolve('release')}
      data-testid="resolve-release"
      aria-label={releaseLabel}
    >
      {releaseLabel}
    </Button>,
    <Button
      key="refund"
      size="sm"
      variant={settled ? 'outline' : 'ghost'}
      className="flex-1"
      loading={busy === 'refund'}
      disabled={!!busy}
      onClick={() => resolve('refund')}
      data-testid="resolve-refund"
      aria-label={refundLabel}
    >
      {refundLabel}
    </Button>,
  ]

  return (
    <div className="mt-3 border-t border-lp-line pt-3 space-y-2">
      <p className="text-xs font-semibold text-lp-amber">Resolve dispute</p>
      {error && (
        <p className="text-xs text-lp-danger" role="alert">
          {error}
        </p>
      )}
      {settled && (
        <p className="text-[11px] leading-relaxed text-lp-muted" data-testid="settled-question">
          {settledQuestion}
        </p>
      )}
      <div className="flex gap-2">{userFirst ? [...buttons].reverse() : buttons}</div>
      {!settled && (
        <p className="text-[11px] leading-relaxed text-lp-muted" data-testid="resolve-help">
          {PRE_SETTLEMENT_HELP}
        </p>
      )}
      {settled && holder === 'provider' && (
        <p className="text-[11px] leading-relaxed text-lp-muted" data-testid="resolve-help">
          {PROVIDER_HOLDS_HELP}
        </p>
      )}
      {settled && holder === 'user' && (
        <p className="text-[11px] leading-relaxed text-lp-muted" data-testid="resolve-help">
          {USER_HOLDS_HELP}
        </p>
      )}
    </div>
  )
}

const DISPUTE_REASON_LABELS: Record<string, string> = {
  USDC_NOT_RELEASED: 'USDC not released',
  PAID_WRONG_AMOUNT: 'Paid the wrong amount',
  PAYMENT_NOT_RECEIVED: 'Payment not received',
  WRONG_AMOUNT: 'Wrong amount',
  FAKE_PROOF: 'Proof looks fake',
  OTHER: 'Other',
}

function humanizeDisputeReason(reason?: string | null): string {
  if (!reason) return 'Not specified'
  return DISPUTE_REASON_LABELS[reason] ?? reason
}

function extFromPath(p: string | null | undefined): string {
  if (!p) return 'bin'
  const parts = p.split('.')
  return parts.length > 1 ? parts[parts.length - 1] : 'bin'
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

function DownloadButton({
  label,
  testId,
  filename,
  onDownload,
}: {
  label: string
  testId: string
  filename: string
  onDownload: () => Promise<Blob>
}) {
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  async function handleClick() {
    setBusy(true)
    setError(null)
    try {
      const blob = await onDownload()
      triggerDownload(blob, filename)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <button
        type="button"
        data-testid={testId}
        onClick={handleClick}
        disabled={busy}
        className="text-xs font-semibold text-lp-accent-ink underline disabled:opacity-50"
      >
        {busy ? 'Downloading…' : label}
      </button>
      {error && (
        <p className="text-xs text-lp-danger" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

type RiskTone = 'danger' | 'muted'
const riskToneClasses: Record<RiskTone, string> = {
  danger: 'text-lp-danger bg-lp-danger-soft',
  muted: 'text-lp-ink-soft bg-lp-line-2',
}

function RiskChip({
  tone,
  testId,
  children,
}: {
  tone: RiskTone
  testId: string
  children: React.ReactNode
}) {
  return (
    <span
      data-testid={testId}
      className={`text-[10px] font-semibold uppercase tracking-wide rounded-full px-2 py-0.5 ${riskToneClasses[tone]}`}
    >
      {children}
    </span>
  )
}

function RiskChips({ orderId }: { orderId: string }) {
  const { data: risk, isLoading, error } = useQuery({
    queryKey: ['adminOrderRisk', orderId],
    queryFn: () => getAdminOrderRisk(client, orderId),
  })

  if (isLoading) {
    return (
      <p className="text-xs text-lp-muted" data-testid="risk-loading">
        Loading risk signals…
      </p>
    )
  }

  if (error || !risk) {
    return (
      <p className="text-xs text-lp-danger" data-testid="risk-error">
        Failed to load risk signals.
      </p>
    )
  }

  const walletAgeUnknown = risk.wallet_age_days === null
  const ratio = risk.amount_vs_tier_limit.ratio
  const ratioHigh = ratio != null && ratio > 1

  return (
    <div className="flex flex-wrap gap-1.5" data-testid="risk-chips">
      <RiskChip tone={walletAgeUnknown ? 'danger' : 'muted'} testId="risk-wallet-age">
        {walletAgeUnknown
          ? 'Wallet age unknown — treat as high risk'
          : `Wallet age: ${risk.wallet_age_days}d`}
      </RiskChip>
      <RiskChip
        tone={risk.user_dispute_velocity_30d > 0 ? 'danger' : 'muted'}
        testId="risk-user-disputes"
      >
        User orders disputed (30d): {risk.user_dispute_velocity_30d}
      </RiskChip>
      <RiskChip
        tone={risk.lp_dispute_velocity_30d > 0 ? 'danger' : 'muted'}
        testId="risk-lp-disputes"
      >
        Provider orders disputed (30d): {risk.lp_dispute_velocity_30d}
      </RiskChip>
      <RiskChip tone={ratioHigh ? 'danger' : 'muted'} testId="risk-amount-vs-limit">
        {ratio != null ? `${ratio.toFixed(2)}× daily limit (${risk.amount_vs_tier_limit.tier})` : 'Amount vs limit: —'}
      </RiskChip>
      {risk.lp_completion && (
        <RiskChip tone="muted" testId="risk-lp-completion">
          Provider trades completed: {risk.lp_completion.completed_trades}
          {risk.lp_completion.completion_rate != null
            ? ` · ${Math.round(risk.lp_completion.completion_rate * 100)}% completion rate`
            : ''}
        </RiskChip>
      )}
    </div>
  )
}

function hasOpenDisputeSignal(order: Order): boolean {
  if (!order.dispute_by) return false
  if (!order.resolution) return true
  return !!(
    order.dispute_at &&
    order.settled_at &&
    new Date(order.dispute_at).getTime() >= new Date(order.settled_at).getTime()
  )
}

function DisputePanel({ order }: { order: Order }) {
  const isPostSettlement = !!order.settled_at

  const awaitingOnchain = order.status !== 'DISPUTED' && !order.on_chain_disputed_by

  return (
    <div className="mt-3 border-t border-lp-line pt-3 space-y-1.5" data-testid="dispute-panel">
      <div className="flex items-center gap-2 flex-wrap">
        <p className="text-xs font-semibold uppercase tracking-wide text-lp-danger">
          {awaitingOnchain ? DRAFT_HEADING : 'Open dispute'}
        </p>
        {order.dispute_at && !awaitingOnchain && (
          <span className="text-[11px] text-lp-muted">
            opened {new Date(order.dispute_at).toLocaleString()}
          </span>
        )}
        {isPostSettlement && (
          <span
            className="text-[10px] font-semibold uppercase tracking-wide text-lp-danger bg-lp-danger-soft rounded-full px-2 py-0.5"
            data-testid="post-settlement-badge"
          >
            Post-settlement dispute
          </span>
        )}
      </div>
      {awaitingOnchain && (
        <p className="text-[11px] leading-relaxed text-lp-muted">
          {DRAFT_TEXT}
        </p>
      )}
      <p className="text-xs text-lp-muted">
        <span className="font-semibold">Filed by:</span>{' '}
        {order.dispute_by === 'lp' ? 'provider' : (order.dispute_by ?? '—')}
      </p>
      {order.on_chain_disputed_by && (
        <p
          className={
            disputeFilerDiverges(order)
              ? 'text-xs font-semibold text-lp-danger'
              : 'text-xs text-lp-muted'
          }
          data-testid="dispute-onchain"
          role={disputeFilerDiverges(order) ? 'alert' : undefined}
        >
          <span className="font-semibold">Signed on chain by:</span>{' '}
          {order.on_chain_disputed_by}
          {disputeFilerDiverges(order)
            ? ' — this is not the party whose account you are reading below. Weigh it accordingly.'
            : ''}
        </p>
      )}
      {order.resolver_disputed && (
        <p className="text-xs font-semibold text-lp-amber" data-testid="dispute-resolver">
          The resolver raised a dispute of its own on this trade.
        </p>
      )}
      <p className="text-xs text-lp-muted">
        <span className="font-semibold">Reason:</span> {humanizeDisputeReason(order.dispute_reason)}
      </p>
      {order.dispute_note && (
        <p className="text-xs text-lp-muted">
          <span className="font-semibold">Note:</span> {order.dispute_note}
        </p>
      )}
      {order.dispute_evidence_url && (
        <DownloadButton
          label="Download evidence"
          testId="download-evidence"
          filename={`evidence-${order.id}.${extFromPath(order.dispute_evidence_url)}`}
          onDownload={() => downloadDisputeEvidence(client, order.id)}
        />
      )}
      {order.flow === 'WITHDRAW' && <PaymentProofCrossCheck order={order} />}
      <RiskChips orderId={order.id} />
    </div>
  )
}

function PaymentProofCrossCheck({ order }: { order: Order }) {
  const billAmount = parseInt(order.fiat_amount, 10)
  const paidAmount = order.proof_amount != null ? parseInt(order.proof_amount, 10) : null

  const amountMismatch =
    order.proof_amount != null && BigInt(order.proof_amount) !== BigInt(order.fiat_amount)

  return (
    <div
      className="mt-2 rounded-lg border border-lp-line bg-lp-line/10 p-2.5 space-y-2"
      data-testid="proof-crosscheck"
    >
      <p className="text-xs font-semibold text-lp-amber">Payment cross-check</p>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-0.5">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-lp-muted">Order</p>
          <p className="text-xs text-lp-ink">
            <span className="text-lp-muted">Bill:</span> {formatIDR(billAmount)}
          </p>
        </div>
        <div className="space-y-0.5">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-lp-muted">Provider payment proof</p>
          <p className="text-xs text-lp-ink break-all">
            <span className="text-lp-muted">RRN:</span> {order.proof_rrn ?? '—'}
          </p>
          <p className={`text-xs ${amountMismatch ? 'font-semibold text-lp-danger' : 'text-lp-ink'}`}>
            <span className="text-lp-muted">Paid:</span>{' '}
            {paidAmount != null ? formatIDR(paidAmount) : '—'}
            {amountMismatch && ' ⚠ mismatch'}
          </p>
          <p className="text-xs text-lp-ink">
            <span className="text-lp-muted">At:</span>{' '}
            {order.proof_paid_at ? new Date(order.proof_paid_at).toLocaleString() : '—'}
          </p>
        </div>
      </div>
      {order.proof_url && (
        <DownloadButton
          label="Download receipt"
          testId="download-receipt"
          filename={`receipt-${order.id}.${extFromPath(order.proof_url)}`}
          onDownload={() => downloadOrderProof(client, order.id)}
        />
      )}
    </div>
  )
}

type FilterChip = 'ALL' | OrderStatus

const FILTERS: FilterChip[] = [
  'ALL',
  'CREATED',
  'MATCHED',
  'AWAITING_ONCHAIN',
  'FUNDED',
  'FIAT_PAID',
  'RELEASED',
  'DISPUTED',
  'EXPIRED',
  'CANCELLED',
  'REFUNDED',
]

function statusTone(s: OrderStatus): 'amber' | 'green' | 'neutral' {
  if (s === 'RELEASED') return 'green'
  if (s === 'DISPUTED' || s === 'FIAT_PAID' || s === 'FUNDED') return 'amber'
  return 'neutral'
}

function truncateAddress(addr: string): string {
  if (addr.length <= 12) return addr
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`
}

const TIMELINE_LABELS = ['Order created', 'Escrow locked', 'Fiat settled', 'Released'] as const

function timelineStepsDone(status: OrderStatus): number {
  switch (status) {
    case 'CREATED':
    case 'MATCHED':
    case 'AWAITING_ONCHAIN':
      return 1
    case 'FUNDED':
      return 2
    case 'FIAT_PAID':
    case 'DISPUTED':
      return 3
    case 'RELEASED':
    case 'REFUNDED':
      return 4
    default:
      return 1
  }
}

function OrderTimeline({ order }: { order: Order }) {
  const done = timelineStepsDone(order.status)
  return (
    <div className="mt-3 space-y-2" data-testid="order-timeline">
      <SegmentProgress total={4} done={done} />
      <ul className="flex flex-col gap-1">
        {TIMELINE_LABELS.map((label, i) => (
          <li
            key={label}
            className={`text-[11.5px] ${i < done ? 'text-lp-ink' : 'text-lp-faint'}`}
          >
            {label}
          </li>
        ))}
      </ul>
    </div>
  )
}

function OrderCard({ order, onResolved }: { order: Order; onResolved: () => void }) {
  const [showTimeline, setShowTimeline] = React.useState(false)

  return (
    <Card>
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="font-geist text-sm font-semibold text-lp-ink">
            {formatUSDC(BigInt(order.usdc_amount))} USDC
          </p>
          <p className="text-xs text-lp-muted mt-0.5">
            {formatIDR(parseInt(order.fiat_amount, 10))}
          </p>
          <SettlementLink hash={order.settlement_tx_hash} />
        </div>
        <div className="flex items-center gap-1.5">
          {order.status !== 'RELEASED' && order.status !== 'REFUNDED' && order.status !== 'CANCELLED' && order.status !== 'EXPIRED' && (
            <span
              data-testid="live-chip"
              className="inline-flex items-center gap-1 rounded-lp-pill bg-lp-green-soft px-2 py-1 text-[10px] font-bold text-lp-green"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-lp-green" />
              LIVE
            </span>
          )}
          <StatusPill tone={statusTone(order.status)}>{order.status}</StatusPill>
        </div>
      </div>

      <div className="mt-2 space-y-0.5 text-xs text-lp-muted">
        <p>
          <span className="font-semibold text-lp-ink-soft">Rate:</span> {order.rate_snapshot}
        </p>
        <p>
          <span className="font-semibold text-lp-ink-soft">Flow:</span> {order.flow} &nbsp;
          <span className="font-semibold text-lp-ink-soft">Rail:</span> {order.rail}
        </p>
        <p>
          <span className="font-semibold text-lp-ink-soft">User:</span>{' '}
          <span className="font-geist-mono">{order.user_address ? truncateAddress(order.user_address) : '—'}</span>
        </p>
        <p>
          <span className="font-semibold text-lp-ink-soft">Provider:</span>{' '}
          <span className="font-geist-mono">{order.lp_wallet ? truncateAddress(order.lp_wallet) : '—'}</span>
        </p>
        <p>
          <span className="font-semibold text-lp-ink-soft">Created:</span>{' '}
          {new Date(order.created_at).toLocaleString()}
        </p>
        {order.ref && (
          <p>
            <span className="font-semibold text-lp-ink-soft">Ref:</span>{' '}
            <span className="font-geist-mono" data-testid="order-ref">{order.ref}</span>
          </p>
        )}
      </div>

      {order.proof_url && (
        <div className="mt-2">
          <DownloadButton
            label="Download proof"
            testId="download-proof"
            filename={`proof-${order.id}.${extFromPath(order.proof_url)}`}
            onDownload={() => downloadOrderProof(client, order.id)}
          />
        </div>
      )}

      <button
        type="button"
        onClick={() => setShowTimeline((v) => !v)}
        data-testid="toggle-timeline"
        className="mt-3 w-full rounded-lp-tile border border-lp-line bg-lp-raise py-2 text-xs font-semibold text-lp-ink-soft"
      >
        {showTimeline ? 'Hide timeline' : 'Show timeline'}
      </button>
      {showTimeline && <OrderTimeline order={order} />}

      {}
      {(order.status === 'DISPUTED' || hasOpenDisputeSignal(order)) && <DisputePanel order={order} />}

      {order.status === 'DISPUTED' && (
        <ResolveActions order={order} onResolved={onResolved} />
      )}

      {order.flow === 'TOP_UP' && order.status === 'FUNDED' && (
        <AttestAction order={order} onAttested={onResolved} />
      )}

      {providerDefaulted(order) && <SlashAction order={order} onSlashed={onResolved} />}
    </Card>
  )
}

function AttestAction({ order, onAttested }: { order: Order; onAttested: () => void }) {
  const [evidence, setEvidence] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [done, setDone] = React.useState<string | null>(null)
  const ready = evidence.trim().length >= 3
  const attestBy = Math.min(order.confirm_deadline, order.pay_deadline + 3600)
  const secondsLeft = Math.max(0, attestBy - Math.floor(Date.now() / 1000))

  async function attest() {
    setBusy(true)
    setError(null)
    try {
      const result = await attestFiatPaid(client, order.id, evidence.trim())
      setDone(result.txHash ?? result.submission)
      setEvidence('')
      onAttested()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Attestation failed')
    } finally {
      setBusy(false)
    }
  }

  if (secondsLeft === 0 && !done) return null

  if (done) {
    return (
      <div className="mt-3 border-t border-lp-line pt-3 space-y-1" data-testid="attest-done">
        <p className="text-xs font-semibold text-lp-green">Marked as paid on chain</p>
        {TX_HASH.test(done) ? (
          <p>
            <SettlementLink hash={done} />
          </p>
        ) : (
          <p className="font-geist-mono text-[11px] break-all text-lp-muted">{done}</p>
        )}
      </div>
    )
  }

  return (
    <div className="mt-3 border-t border-lp-line pt-3 space-y-2" data-testid="attest-panel">
      <p className="text-xs font-semibold text-lp-amber">Rupiah paid?</p>
      <p className="text-[11px] leading-relaxed text-lp-muted">
        Use this only for a deposit the provider has not confirmed themselves. It signs the
        escrow&apos;s mark-fiat-paid with the anchor&apos;s attestor key and permanently closes the
        provider&apos;s refund. It does not release the USDC: the provider still has to release it,
        or a dispute has to settle it. You cannot see the provider&apos;s account, so record what
        you are relying on.
      </p>
      <p className="text-xs text-lp-ink">
        Expect <strong>{formatIDR(parseInt(order.fiat_amount, 10))}</strong> carrying reference{' '}
        <strong className="font-geist-mono" data-testid="attest-ref">
          {order.ref ?? '—'}
        </strong>
        {` · attest within ${formatWindow(secondsLeft)}`}
      </p>
      {error && (
        <p className="text-xs text-lp-danger" role="alert">
          {error}
        </p>
      )}
      <input
        value={evidence}
        onChange={(e) => setEvidence(e.target.value)}
        maxLength={200}
        placeholder="What you are relying on"
        aria-label="Evidence for this attestation"
        data-testid="attest-evidence"
        className="w-full border border-lp-line rounded-xl p-2.5 bg-lp-surface text-lp-ink text-sm outline-none"
      />
      <Button
        size="sm"
        className="w-full"
        loading={busy}
        disabled={busy || !ready}
        onClick={attest}
        data-testid="attest-fiat-paid"
      >
        Mark as paid on chain
      </Button>
    </div>
  )
}

export function formatWindow(seconds: number): string {
  if (seconds >= 3600) {
    const h = Math.floor(seconds / 3600)
    const m = Math.floor((seconds % 3600) / 60)
    return `${h}h ${m}m`
  }
  if (seconds >= 60) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
  return `${seconds}s`
}

export function disputeFilerDiverges(order: Order): boolean {
  const onChain = order.on_chain_disputed_by
  if (!onChain || !order.dispute_by) return false
  const filerAddress = order.dispute_by === 'user' ? order.user_address : order.lp_wallet
  if (!filerAddress) return true
  return onChain !== filerAddress
}

export function providerDefaulted(order: Order): boolean {
  if (usdcHolder(order) !== 'provider') return false
  return order.status === 'DISPUTED' || !!order.dispute_at || !!order.dispute_by || !!order.resolution
}

function exactUSDC(baseUnits: bigint): string {
  const whole = baseUnits / 10000000n
  const frac = (baseUnits % 10000000n).toString().padStart(7, '0').replace(/0+$/, '')
  return frac ? `${whole}.${frac}` : `${whole}`
}

export function SlashAction({
  order,
  onSlashed,
  submitFn = defaultSubmit,
}: {
  order: Order
  onSlashed: () => void
  submitFn?: SubmitFn
}) {
  const wallet = useWallet()
  const full = order.usdc_amount
  const [amount, setAmount] = React.useState('')
  const [sent, setSent] = React.useState(false)
  const fieldId = React.useId()
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [state, setState] = React.useState<{
    recovered: string
    remaining: string
    deadline: number | null
    established: boolean | null
  } | null>(null)
  const [unreadable, setUnreadable] = React.useState(false)
  const [now, setNow] = React.useState(() => Math.floor(Date.now() / 1000))

  React.useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000)
    return () => clearInterval(t)
  }, [])

  const load = React.useCallback(async () => {
    try {
      const st = await getSlashState(client, order.id)
      setState({
        recovered: st.recovered,
        remaining: st.remaining,
        deadline: st.slash_deadline,
        established: st.liability_established,
      })
      setUnreadable(st.liability_established === null)
    } catch {
      setState(null)
      setUnreadable(true)
    }
  }, [order.id])

  React.useEffect(() => {
    void load()
  }, [load, order.status, order.resolution, order.dispute_at])

  async function slash() {
    setBusy(true)
    setError(null)
    try {
      const { xdr, networkPassphrase } = await getSlashTx(client, order.id, amount)
      const signedXdr = await wallet.signTransaction(xdr, networkPassphrase)
      await submitFn(signedXdr, networkPassphrase)
      setAmount('')
      setSent(true)
      await load()
      onSlashed()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Slash failed')
      await load()
    } finally {
      setBusy(false)
    }
  }

  const decidedAgainstProvider = order.resolution === (order.flow === 'TOP_UP' ? 'released' : 'refunded')
  const notLiable = state?.established === false && !decidedAgainstProvider
  const overRemaining = state !== null && amount !== '' && BigInt(amount) > BigInt(state.remaining)
  const recoverLabel = amount !== '' && amount !== '0' ? `Recover ${exactUSDC(BigInt(amount))} USDC` : 'Recover'
  const behindVerdict = state?.established === false && decidedAgainstProvider
  if (notLiable && order.status !== 'DISPUTED') return null

  return (
    <div className="mt-3 border-t border-lp-line pt-3 space-y-2">
      <p className="text-xs font-semibold text-lp-amber">Recover from the provider&apos;s bond</p>
      {unreadable && (
        <p className="text-xs font-semibold text-lp-danger" role="status" data-testid="slash-unreadable">
          {SLASH_UNREADABLE}
        </p>
      )}
      {error && (
        <p className="text-xs text-lp-danger" role="alert">
          {error}
        </p>
      )}
      <div className="flex gap-2 items-center">
        <input
          type="text"
          inputMode="numeric"
          value={amount}
          onChange={(e) => {
            setSent(false)
            setAmount(e.target.value.replace(/[^0-9]/g, ''))
          }}
          disabled={busy}
          aria-label="Amount to recover, in USDC base units"
          aria-invalid={overRemaining}
          aria-describedby={overRemaining ? `${fieldId}-over` : `${fieldId}-unit`}
          data-testid="slash-amount"
          className="flex-1 rounded bg-lp-surface border border-lp-line px-2 py-1 text-xs text-lp-text"
        />
        <span id={`${fieldId}-unit`} className="text-[11px] text-lp-muted" data-testid="slash-unit">
          base units of USDC, 10000000 = 1 USDC
        </span>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !state || state.remaining === '0'}
          onClick={() => {
            if (state) {
              setSent(false)
              setAmount(state.remaining)
            }
          }}
          data-testid="slash-fill"
        >
          Use all that is left
        </Button>
        <Button
          size="sm"
          loading={busy}
          disabled={busy || notLiable || amount === '' || amount === '0' || overRemaining}
          onClick={slash}
          data-testid="slash-submit"
          aria-label={`${recoverLabel} from bond`}
        >
          {recoverLabel}
        </Button>
      </div>
      {sent && (
        <p className="text-xs text-lp-muted" role="status" data-testid="slash-sent">
          Sent. The figures above can take a few seconds to catch up. Check the recovered figure before you send another.
        </p>
      )}
      {overRemaining && state && (
        <p id={`${fieldId}-over`} className="text-xs font-semibold text-lp-danger" role="alert" data-testid="slash-over">
          {state.remaining === '0'
            ? 'This trade has already been recovered in full. There is nothing left to take.'
            : `The amount is more than is left to recover on this trade. Type ${state.remaining} or less. That is ${exactUSDC(BigInt(state.remaining))} USDC, because this field counts 1 USDC as 10000000. If the provider's stake holds less than the amount you type, Recover is refused and no USDC moves.`}
        </p>
      )}
      {state && behindVerdict && (
        <p className="text-xs font-semibold text-lp-amber" data-testid="slash-window">
          {BEHIND_VERDICT}
        </p>
      )}
      {state && state.established !== null && !behindVerdict && (
        <p
          className={
            state.deadline && state.deadline - now <= 3600
              ? 'text-xs font-semibold text-lp-danger'
              : 'text-xs font-semibold text-lp-amber'
          }
          data-testid="slash-window"
          role={state.deadline && state.deadline - now <= 3600 ? 'alert' : undefined}
        >
          {!state.established
            ? 'No liability established yet — resolve the dispute against the provider first; the contract will refuse a slash until then.'
            : state.deadline === null
              ? 'The recovery window is closed on this trade.'
              : state.deadline - now <= 0
                ? 'The recovery window has closed — the bond is no longer reachable for this trade.'
                : `${formatWindow(state.deadline - now)} left to sign this.`}
        </p>
      )}
      <p className="text-[11px] leading-relaxed text-lp-muted" data-testid="slash-state">
        {state
          ? `${formatUSDC(BigInt(state.recovered))} of ${formatUSDC(BigInt(full))} USDC already recovered on this trade; ${formatUSDC(BigInt(state.remaining))} left.`
          : `Up to ${formatUSDC(BigInt(full))} USDC on this trade.`}{' '}
        Pays the counterparty out of the provider&apos;s staked collateral. Partial recovery is
        allowed and may be repeated, but the total can never exceed the trade value — check the
        figure above before signing, because a repeated submission recovers twice. Requires the
        resolver or administrator key, and only works after the dispute has been resolved.
      </p>
    </div>
  )
}

function OrdersList() {
  const searchParams = useSearchParams()
  const initialFilter = React.useMemo<FilterChip>(() => {
    const s = searchParams?.get('status')
    return s && (FILTERS as string[]).includes(s) ? (s as FilterChip) : 'ALL'
  }, [searchParams])
  const [filter, setFilter] = React.useState<FilterChip>(initialFilter)

  const statusParam = filter === 'ALL' || filter === 'DISPUTED' ? undefined : (filter as OrderStatus)
  const qc = useQueryClient()

  const { data: listOrders, isLoading, error } = useQuery({
    queryKey: ['adminOrders', filter],
    queryFn: () => getAdminOrders(client, statusParam),
  })
  const { data: disputedOrders } = useQuery({
    queryKey: ['adminOrders', filter, 'by-status'],
    queryFn: () => getAdminOrders(client, 'DISPUTED'),
    enabled: filter === 'DISPUTED',
  })
  const rawOrders = React.useMemo(() => {
    if (!listOrders) return listOrders
    if (!disputedOrders) return listOrders
    const seen = new Set(listOrders.map((o) => o.id))
    return [...listOrders, ...disputedOrders.filter((o) => !seen.has(o.id))]
  }, [listOrders, disputedOrders])
  const orders = React.useMemo(
    () =>
      filter === 'DISPUTED'
        ? rawOrders?.filter((o) => o.status === 'DISPUTED' || hasOpenDisputeSignal(o))
        : rawOrders,
    [rawOrders, filter],
  )

  useRealtimeChannel({
    onOrderUpdate: () => {
      qc.invalidateQueries({ queryKey: ['adminOrders'] })
    },
  })

  return (
    <div>
      {}
      <div className="flex gap-2 overflow-x-auto pb-1 mb-4">
        {FILTERS.map((f) => (
          <button
            key={f}
            onClick={() => setFilter(f)}
            className={`flex-shrink-0 text-xs font-semibold px-3 py-1.5 rounded-lp-pill border transition ${
              filter === f
                ? 'bg-lp-ink text-white border-lp-ink'
                : 'bg-lp-surface text-lp-muted border-lp-line hover:border-lp-accent'
            }`}
          >
            {f === 'ALL' ? 'All' : f}
          </button>
        ))}
      </div>

      {isLoading && (
        <p className="text-lp-muted text-sm text-center py-8">Loading…</p>
      )}

      {error && !isLoading && !orders && (
        <p className="text-lp-danger text-sm text-center py-8">
          Failed to load orders. Please try again.
        </p>
      )}

      {error && !isLoading && orders && (
        <p className="text-lp-danger text-xs text-center py-2" role="status" data-testid="orders-stale">
          Could not refresh the list. Showing the last list that loaded.
        </p>
      )}

      {!isLoading && orders && orders.length === 0 && !error && (
        <p className="text-lp-muted text-sm text-center py-8">No orders found.</p>
      )}

      {!isLoading && orders && orders.length > 0 && (
        <ul className="space-y-3">
          {orders.map((o) => (
            <li key={o.id}>
              <OrderCard
                order={o}
                onResolved={() => qc.invalidateQueries({ queryKey: ['adminOrders'] })}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export default function OrdersPage() {
  return (
    <div className={`flex flex-col min-h-screen bg-lp-paper ${NAV_CLEARANCE_CLASS}`}>
      <AppHeader title="Orders" />
      <main className="flex-1 px-[18px] pt-1">
        {}
        <React.Suspense fallback={null}>
          <OrdersList />
        </React.Suspense>
      </main>
    </div>
  )
}
