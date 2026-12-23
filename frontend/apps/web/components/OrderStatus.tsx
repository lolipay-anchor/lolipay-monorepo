'use client'

import { txUrl } from '@/lib/explorer'

import * as React from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  Copy,
  Handshake,
  Loader2,
  ShieldAlert,
  Undo2,
} from 'lucide-react'
import {
  getOrder,
  getCreateTradeTx,
  getConfirmReleaseTx,
  cancelOrder,
  ApiError,
} from '@lolipay/api-client'
import { DarkHeroCard, StatusPill, Stepper, Countdown, HoldToRelease, SkeletonList } from '@lolipay/ui'
import { client } from '@/lib/client'
import { formatIDR, formatUSDC, effectiveIdrPerUsdc } from '@/lib/money'
import { stepsFor, isTerminal, activeCountdown, formatDeadline } from '@/lib/steps'
import type { Flow, Rail } from '@lolipay/api-client'
import { pillFor } from '@/lib/format'
import { IvePaidSheet } from '@/components/IvePaidSheet'
import { EscrowLocked } from '@/components/EscrowLocked'
import { LpReputationCard } from '@/components/LpReputationCard'
import { TrustlineNotice } from '@/components/TrustlineNotice'
import { DisputeForm } from '@/components/DisputeForm'
import { DISPUTE_GONE_PAGE_DECIDED, gonePageText, submitErrorText, type GoneOrder } from '@/lib/submit-text'
import { useSignOrderTx, type SubmitFn } from '@/hooks/useSignOrderTx'
import { DISPUTE_DECIDED_LINE, DISPUTE_DECIDED_SENTENCE, disputeFormKey, disputePhase, settledWithDispute, supportLine as supportSentence } from '@lolipay/api-client'
import { useRealtimeChannel } from '@/hooks/useRealtimeChannel'
import { useToast } from '@/components/Toast'


export { disputePhase }

const RAIL_WORDS: Record<Rail, string> = {
  BANK: 'bank account',
  EWALLET: 'e-wallet',
  QRIS: 'QRIS code',
}

function releasedTitle(flow: Flow): string {
  return flow === 'TOP_UP' ? 'USDC delivered ✓' : 'Payment complete'
}

const STAKE_SENTENCE =
  " A dispute was then decided for you. You may be paid from the provider's stake, up to the trade amount, but a person has to sign that payment and the time for it is limited. If it is paid, the USDC goes to the wallet you used for this order. This page does not show it, so check your wallet."

function caseId(orderId: string): string {
  return '#' + orderId.slice(-6).toUpperCase()
}

function isPast(ms: number | null): boolean {
  return ms !== null && ms <= Date.now()
}

export function useElapsed(deadlineMs: number | null): boolean {
  const [elapsed, setElapsed] = React.useState(false)
  React.useEffect(() => {
    setElapsed(false)
    if (deadlineMs == null) return
    if (!(deadlineMs - Date.now() > 0)) return
    let timer: ReturnType<typeof setTimeout>
    const tick = () => {
      const msLeft = deadlineMs - Date.now()
      if (msLeft <= 0) setElapsed(true)
      else timer = setTimeout(tick, Math.min(msLeft, 2 ** 31 - 1))
    }
    tick()
    return () => clearTimeout(timer)
  }, [deadlineMs])
  return elapsed
}

interface Props {
  id: string

  submitFn?: SubmitFn
}

function DestinationNumber({ value, bold }: { value: string; bold: boolean }) {
  return (
    <p
      className={`font-geist-mono text-[15px] text-lp-accent-ink ${bold ? 'font-bold' : 'font-normal'}`}
      dir="ltr"
    >
      {value}
    </p>
  )
}

function SettlementLink({ hash, className }: { hash: string | null | undefined; className: string }) {
  if (!hash) return null
  const url = txUrl(hash)
  const mono = `${className} font-geist-mono break-all`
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

export function OrderStatus({ id, submitFn }: Props) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const toast = useToast()
  const [sheetOpen, setSheetOpen] = React.useState(false)
  const [disputeOpen, setDisputeOpen] = React.useState(false)
  const [seenPhase, setSeenPhase] = React.useState<string | null>(null)
  const [disputeGone, setDisputeGone] = React.useState<{ reply: GoneOrder | null } | false>(false)
  const currentKey = React.useRef<string | null>(null)
  React.useEffect(() => {
    currentKey.current = seenPhase
  }, [seenPhase])
  const latestForm = React.useRef<string | null>(null)
  const openDispute = () => {
    latestForm.current = formKey
    setDisputeGone(false)
    setDisputeOpen(true)
  }

  const lockTx = useSignOrderTx(getCreateTradeTx, submitFn)
  const releaseTx = useSignOrderTx(getConfirmReleaseTx, submitFn)
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['order', id] })
  const goToOrders = () => router.push('/orders')

  useRealtimeChannel({
    orderIds: [id],
    onOrderUpdate: (payload) => {
      if (payload.id === id) invalidate()
    },
  })

  const cancelMut = useMutation({
    mutationFn: () => cancelOrder(client, id),
    onSuccess: () => invalidate(),
  })

  const copyRef = async (ref: string) => {
    await navigator.clipboard.writeText(ref)
    toast('Reference copied', 'success')
  }

  const { data: order, isLoading, error, fetchStatus, dataUpdatedAt } = useQuery({
    queryKey: ['order', id],
    queryFn: () => getOrder(client, id),
    refetchInterval: (q) => {
      const status = q.state?.data?.status
      if (!status) return false
      if (status === 'DISPUTED') return 30_000
      if (isTerminal(status)) return false
      return 5000
    },
  })

  const cd = order ? activeCountdown(order) : null
  const payDeadlineMs = order ? order.pay_deadline * 1000 : null
  const refundOpensAtMs = order ? (order.refund_opens_at + 1) * 1000 : null
  const pastDeadline = useElapsed(payDeadlineMs)
  const refundElapsed = useElapsed(refundOpensAtMs)
  useElapsed(cd && !cd.expired ? cd.deadline * 1000 : null)
  useElapsed(order?.post_settle_dispute_until ? Date.parse(order.post_settle_dispute_until) : null)

  const oldAfterMs = order?.status === 'DISPUTED' ? 90_000 : order && !isTerminal(order.status) ? 20_000 : null
  const oldAtMs = oldAfterMs === null ? null : dataUpdatedAt + oldAfterMs
  const wentOld = useElapsed(oldAtMs)

  if (isLoading) {
    return (
      <div className="min-h-screen bg-lp-paper px-[18px] pt-4">
        <SkeletonList rows={3} />
      </div>
    )
  }

  const accessLost = error instanceof ApiError && (error.status === 401 || error.status === 403)

  if (!order || accessLost) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-lp-paper">
        <p className="text-sm text-lp-muted">
          {error instanceof Error ? error.message : 'Failed to load order.'}
        </p>
      </div>
    )
  }

  const usdcAmount = formatUSDC(BigInt(order.usdc_amount))
  const fiatAmount = parseInt(order.fiat_amount, 10)
  const effectiveRate = effectiveIdrPerUsdc(fiatAmount, order.usdc_amount)

  const formKey = disputeFormKey(order)
  if (seenPhase !== formKey) {
    setSeenPhase(formKey)
    setDisputeOpen(false)
  }

  const lpPaysFiat = order.flow !== 'TOP_UP'
  const claimed = !!order.user_claimed_paid_at
  const steps = stepsFor(order.status, order.flow, claimed)
  const pill = pillFor(order.status, order.flow)

  const postSettleDeadlineMs = order.post_settle_dispute_until
    ? Date.parse(order.post_settle_dispute_until)
    : null
  const decidedForUser =
    (order.flow === 'TOP_UP' && order.status === 'REFUNDED' && order.resolution === 'released') ||
    (order.flow === 'WITHDRAW' && order.status === 'RELEASED' && order.resolution === 'refunded')
  const canPostSettleDispute =
    postSettleDeadlineMs != null && !isPast(postSettleDeadlineMs) && !decidedForUser
  const sayingDecidedAlready = disputeGone && gonePageText(order, disputeGone.reply) === DISPUTE_GONE_PAGE_DECIDED
  const decidedLine =
    settledWithDispute(order) && !sayingDecidedAlready ? (
      <p className="text-[12px] text-lp-ink-soft" data-testid="dispute-decided-line">
        {canPostSettleDispute ? DISPUTE_DECIDED_LINE : DISPUTE_DECIDED_SENTENCE}
      </p>
    ) : null

  const supportLine = !canPostSettleDispute ? (
    <p className="text-[12px] text-lp-ink-soft" data-testid="support-line">
      {supportSentence(caseId(order.id))}
    </p>
  ) : null

  const paymentWindowClosed = pastDeadline || isPast(payDeadlineMs)
  const cannotRefresh =
    !!error || fetchStatus === 'paused' || wentOld || isPast(oldAtMs)
  const closedStale = cannotRefresh && !lpPaysFiat && order.status === 'FUNDED' && paymentWindowClosed
  const dangerousStale =
    cannotRefresh && !lpPaysFiat && order.status === 'FUNDED' && !paymentWindowClosed && !claimed && !!order.payment_instructions
  const refundWindowOpen = refundElapsed || isPast(refundOpensAtMs)

  return (
    <div className="flex min-h-screen flex-col bg-lp-paper pb-28">
      <main className="flex flex-1 flex-col gap-3.5 px-[18px] pt-4 animate-lp-rise">
        {disputeGone && (
          <p
            className="text-center text-sm text-lp-ink-soft"
            role="status"
            data-testid="dispute-gone"
          >
            {gonePageText(order, disputeGone.reply)}
          </p>
        )}
        {cannotRefresh && !dangerousStale && (
          <p role="status" className="text-[13px] text-lp-ink" data-testid="refresh-failed">
            We could not refresh this order. What you see may be out of date.
          </p>
        )}

        {}
        <DarkHeroCard>
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="font-geist-mono text-[30px] font-bold leading-none tracking-[-0.02em] tabular-nums">
                {usdcAmount} <span className="text-base font-semibold opacity-60">USDC</span>
              </p>
              <p className="mt-[3px] text-[13px] opacity-60">
                {lpPaysFiat ? 'You receive' : 'You pay'}{' '}
                {formatIDR(fiatAmount)}
                {effectiveRate != null && ` · rate ${formatIDR(effectiveRate)}`}
              </p>
            </div>
            <StatusPill tone={pill.tone} className="shrink-0">
              {pill.label}
            </StatusPill>
          </div>
        </DarkHeroCard>

        {}
        {order.lp_reputation && <LpReputationCard rep={order.lp_reputation} />}

        {}
        {!lpPaysFiat && !isTerminal(order.status) && <TrustlineNotice />}

        {}
        {cd && !(cd.expired && cannotRefresh) && !closedStale && (
          <div className="flex items-center justify-between rounded-lp-card border border-lp-line bg-lp-surface px-4 py-[14px]">
            <span className="text-[13px] text-lp-muted">{cd.label}</span>
            {cd.expired ? (
              <span className="text-[17px] font-bold text-lp-ink">{cd.value}</span>
            ) : (
              <Countdown
                deadline={cd.deadline * 1000}
                onExpire={invalidate}
                className="text-[17px] font-bold"
              />
            )}
          </div>
        )}

        {}
        {!(cannotRefresh && !isTerminal(order.status)) && !(order.status === 'DISPUTED' && order.settled_at) && (
          <EscrowLocked status={order.status} />
        )}

        {}
        {!(!lpPaysFiat && order.status === 'FUNDED' && (paymentWindowClosed || cannotRefresh)) && (
          <div className="rounded-lp-card border border-lp-line bg-lp-surface p-4">
            <Stepper
              steps={steps.map((s, i) => ({
                label: s.label,
                state: s.state,
                at: i === 0 ? new Date(order.created_at).toLocaleString('id-ID') : undefined,
              }))}
            />
          </div>
        )}

        {}
        {}
        {!lpPaysFiat && order.status === 'FUNDED' && (
          <div className="flex flex-col gap-3" data-testid="ive-paid-slot">
            {claimed ? (
              <div className="rounded-lp-card border border-lp-line bg-lp-surface p-4" data-testid="claimed-card">
                <p className="mb-1 font-geist-mono text-[11px] uppercase tracking-[.08em] text-lp-muted">
                  Transfer reported
                </p>
                <p className="mb-1 text-[13.5px] font-semibold text-lp-ink">
                  You told us you sent the rupiah.
                </p>
                {refundWindowOpen ? (
                  <p className="text-[13px] text-lp-ink-soft">
                    {`You told us at ${formatDeadline(Date.parse(order.user_claimed_paid_at!))} that you sent ${formatIDR(fiatAmount)}. The time for the provider to confirm it ran out at ${formatDeadline(order.refund_opens_at * 1000)}, and from then the escrow can be returned to the provider. Do not send any more money for this order. Keep your transfer receipt. If the escrow is returned to the provider and you did pay, open a dispute from this page.`}
                  </p>
                ) : (
                  <>
                    <p className="text-[13px] text-lp-ink-soft">
                      {`You told us at ${formatDeadline(Date.parse(order.user_claimed_paid_at!))} that you sent ${formatIDR(fiatAmount)}. That is recorded on this order, and we have asked the provider to check their own account. `}
                      <span className="font-semibold text-lp-ink">Do not send it again.</span>
                      {' Keep your transfer receipt.'}
                    </p>
                    <p className="mt-2 text-[13px] text-lp-ink-soft">
                      {`If it is not confirmed by ${formatDeadline(order.refund_opens_at * 1000)}, the escrow can be returned to the provider and this order closes without sending you USDC.`}
                    </p>
                    <p className="mt-2 text-[13px] text-lp-ink-soft">
                      {paymentWindowClosed
                        ? 'The time to send the rupiah has passed, so do not start a transfer now. If you have not sent any, this order closes without moving anything of yours.'
                        : 'If you have not sent any rupiah yet, this order closes without moving anything of yours as long as you send none now and do not press "I\'ve paid".'}
                    </p>
                  </>
                )}
              </div>
            ) : paymentWindowClosed ? (
              <div className="rounded-lp-card border border-lp-line bg-lp-surface p-4">
                <p className="mb-1 font-geist-mono text-[11px] uppercase tracking-[.08em] text-lp-muted">
                  Payment window closed
                </p>
                <p className="mb-1 text-[13.5px] font-semibold text-lp-ink">
                  Do not start a transfer now.
                </p>
                <p className="text-[13px] text-lp-ink-soft">
                  {closedStale
                    ? 'When this page last refreshed, this order was not marked as paid. This page tries again by itself while it is open.'
                    : refundWindowOpen ? (
                    <>
                      Your USDC has not moved, but lolipay can no longer confirm a transfer for
                      you. The escrow can now be returned to the provider.
                    </>
                  ) : (
                    <>
                      Your USDC has not moved. A transfer that has already arrived can still be
                      confirmed by lolipay; after that, the escrow can be returned to the
                      provider.
                    </>
                  )}
                </p>
                {order.payment_instructions && (
                  <>
                    <p className="mb-1 mt-2 text-[13.5px] font-semibold text-lp-ink">
                      The account you were given:
                    </p>
                    {order.payment_institution && (
                      <p className="mb-1 text-[13.5px] font-semibold text-lp-ink" dir="ltr">
                        {'The '}
                        <span dir="ltr">{order.payment_institution}</span>
                        {` ${RAIL_WORDS[order.rail]} below.`}
                      </p>
                    )}
                    {order.payment_instructions && (
                      <DestinationNumber value={order.payment_instructions} bold={false} />
                    )}
                  </>
                )}
                <p className="mt-3 text-[13px] text-lp-ink-soft">
                  <span className="font-semibold text-lp-ink">Already transferred?</span>{' '}
                  {closedStale
                    ? 'Do not send it again, and keep your receipt. Once this page refreshes, it shows what happened to the order. If the USDC went back to the provider, you can open a dispute from this page, but only for a limited time. If the page still does not refresh, try another connection or write to support@lolipay.app.'
                    : 'Keep your receipt and stay on this page — it updates on its own. If the escrow is returned to the provider and you did pay, open a dispute from this page.'}
                </p>
              </div>
            ) : order.payment_instructions ? (
              <div className="rounded-lp-card border border-lp-line bg-lp-surface p-4">
                <p className="mb-1 font-geist-mono text-[11px] uppercase tracking-[.08em] text-lp-muted">
                  Transfer to
                </p>
                {dangerousStale && (
                  <div role="alert" className="mb-2 flex items-start gap-2.5 rounded-[14px] bg-lp-amber-soft px-[14px] py-[12px]" data-testid="stale-do-not-send">
                    <AlertTriangle size={17} strokeWidth={1.8} className="mt-0.5 flex-none text-lp-amber" aria-hidden="true" />
                    <p className="text-xs leading-[1.45] text-lp-ink">
                      <strong>Do not send the rupiah yet.</strong> We could not refresh this order, so it may have changed. This page tries again by itself while it is open. Send only after this message is gone. Already sent it? Do not send it again, and keep your receipt.
                    </p>
                  </div>
                )}
                <p
                  className="mb-1 text-[13.5px] font-semibold text-lp-ink"
                  dir={order.payment_institution ? 'ltr' : undefined}
                >
                  {order.payment_institution ? (
                    <>
                      {`Send exactly ${formatIDR(fiatAmount)} to the `}
                      <span dir="ltr">{order.payment_institution}</span>
                      {` ${RAIL_WORDS[order.rail]} below:`}
                    </>
                  ) : (
                    `Send exactly ${formatIDR(fiatAmount)} to:`
                  )}
                </p>
                {order.payment_instructions && (
                  <DestinationNumber value={order.payment_instructions} bold={true} />
                )}
                {order.ref && (
                  <>
                    <p className="mb-1 mt-3 text-[13.5px] font-semibold text-lp-ink">
                      Include this reference in your transfer note
                    </p>
                    <button
                      type="button"
                      data-testid="transfer-ref"
                      aria-label="Copy transfer reference"
                      onClick={() => copyRef(order.ref!)}
                      className="flex items-center gap-1.5 font-geist-mono text-[15px] font-bold text-lp-accent-ink"
                    >
                      {order.ref}
                      <Copy size={13} strokeWidth={1.9} className="opacity-70" aria-hidden="true" />
                    </button>
                  </>
                )}
              </div>
            ) : order.payment_instructions_withheld === 'kyc_required' ? (
              <div className="rounded-lp-card border border-lp-line bg-lp-surface p-4">
                <p className="mb-1 font-geist-mono text-[11px] uppercase tracking-[.08em] text-lp-muted">
                  Transfer to
                </p>
                <p className="text-[13.5px] text-lp-ink">
                  Your USDC is locked, but we cannot show you where to send the money until your
                  identity check is complete.{' '}
                  <Link href="/profile" className="font-semibold underline">
                    Open Profile
                  </Link>{' '}
                  to finish it.
                </p>
                <p className="mt-2 text-[11.5px] text-lp-faint">
                  The payment timer above keeps running.
                </p>
              </div>
            ) : null}

            {!paymentWindowClosed && (
              <>
                {!claimed && (
                  <div className="flex items-start gap-2.5 rounded-[14px] bg-lp-amber-soft px-[14px] py-[12px]">
                    <AlertTriangle size={17} strokeWidth={1.8} className="mt-0.5 flex-none text-lp-amber" aria-hidden="true" />
                    <span className="text-xs leading-[1.45] text-lp-ink">
                      Send the rupiah from an account in your own name. lolipay does not check who
                      sent it.
                    </span>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => setSheetOpen(true)}
                  className="w-full rounded-lp-cta bg-lp-ink py-4 font-geist text-[15px] font-semibold text-lp-paper transition"
                >
                  I&apos;ve paid
                </button>

                <IvePaidSheet
                  order={order}
                  open={sheetOpen}
                  onClose={() => setSheetOpen(false)}
                  onConfirmed={() => {
                    setSheetOpen(false)
                    invalidate()
                  }}
                />
              </>
            )}
          </div>
        )}

        {!lpPaysFiat && order.status === 'FIAT_PAID' && (
          <div className="flex flex-col gap-2">
            <p className="text-center text-[13px] text-lp-muted">
              Payment confirmed — waiting for merchant to release
            </p>
            <button
              type="button"
              className="w-full py-1 text-center text-[13px] font-semibold text-lp-danger underline"
              data-testid="open-dispute"
              onClick={openDispute}
            >
              Open dispute
            </button>
          </div>
        )}

        {}
        {lpPaysFiat &&
          (order.status === 'MATCHED' || order.status === 'AWAITING_ONCHAIN') && (
            <div className="flex flex-col gap-2.5 rounded-lp-card border border-lp-line bg-lp-surface p-4">
              <p className="text-center text-[13px] text-lp-muted">
                Lock your USDC in escrow to start the sale.
              </p>
              {lockTx.error && lockTx.isUnconfirmed && (
                <p className="text-center text-sm text-lp-ink-soft" role="status" data-testid="lock-unconfirmed">
                  {submitErrorText('lock', lockTx.error)}
                </p>
              )}
              {lockTx.error && !lockTx.isUnconfirmed && (
                <p className="text-center text-sm text-lp-danger" role="alert">
                  {submitErrorText('lock', lockTx.error)}
                </p>
              )}
              <button
                type="button"
                disabled={lockTx.isPending || lockTx.isUnconfirmed}
                data-testid="lock-usdc"
                onClick={() => {
                  lockTx.submit(order.id).catch(() => {}).finally(invalidate)
                }}
                className="w-full rounded-lp-cta bg-lp-accent py-4 font-geist text-[15px] font-semibold text-white shadow-lp-cta transition disabled:cursor-not-allowed disabled:opacity-60"
              >
                {lockTx.isPending ? 'Locking…' : 'Lock USDC — sign'}
              </button>
            </div>
          )}

        {lpPaysFiat && order.status === 'FUNDED' && (
          cd?.expired && !cannotRefresh ? (
            <div className="flex flex-col gap-1.5 rounded-lp-card border border-lp-line bg-lp-surface p-4">
              <p className="text-center text-[13.5px] font-semibold text-lp-ink">
                The merchant did not confirm your payout in time.
              </p>
              <p className="text-center text-[13px] text-lp-ink-soft">
                The escrow is now open to return your USDC to your wallet, and no one&apos;s
                permission is needed to do it.
              </p>
              <p className="text-center text-[11.5px] text-lp-faint">
                This page updates on its own.
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-1.5 rounded-lp-card border border-lp-line bg-lp-surface p-4">
              <p className="text-center text-[13px] text-lp-muted">
                {cd?.expired
                  ? `When this page last refreshed, the provider had not marked ${formatIDR(fiatAmount)} as sent to your bank. They had until ${formatDeadline(refundOpensAtMs!)}. If they marked it in time, this page asks you to confirm once it refreshes. Do that only after the rupiah has arrived. If they did not, your USDC can go back to your wallet, or may already be there.`
                  : `Your USDC is locked. The provider has not marked ${formatIDR(fiatAmount)} as sent to your bank yet. If that does not happen ${
                  refundOpensAtMs !== null && Number.isFinite(refundOpensAtMs)
                    ? `by ${formatDeadline(refundOpensAtMs)}`
                    : 'in time'
                }, your USDC can go back to your wallet.`}
              </p>
            </div>
          )
        )}

        {lpPaysFiat && order.status === 'FIAT_PAID' && (
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2.5 rounded-[13px] bg-lp-green-soft px-[13px] py-[11px]">
              <CheckCircle2 size={17} strokeWidth={1.8} className="flex-none text-lp-green" aria-hidden="true" />
              <p className="text-xs text-lp-ink">The provider marked your payout as paid.</p>
            </div>
            <div className="rounded-lg bg-lp-danger-soft p-3 text-sm text-lp-danger">
              {'Only confirm AFTER the IDR has actually arrived in your bank. Releasing without receiving payment cannot be undone.'}
            </div>
            <p className="text-[13px] text-lp-ink">
              {`Release only after ${formatIDR(fiatAmount)} has actually arrived in your bank.`}
            </p>
            {releaseTx.error && releaseTx.isUnconfirmed && (
              <p className="text-center text-sm text-lp-ink-soft" role="status" data-testid="release-unconfirmed">
                {submitErrorText('release', releaseTx.error)}
              </p>
            )}
            {releaseTx.error && !releaseTx.isUnconfirmed && (
              <p className="text-center text-sm text-lp-danger" role="alert">
                {submitErrorText('release', releaseTx.error)}
              </p>
            )}
            {}
            <div data-testid="confirm-release">
              <HoldToRelease
                label={releaseTx.isPending ? 'Releasing…' : 'Hold to release USDC'}
                onComplete={() => releaseTx.submit(order.id).catch(() => {}).finally(invalidate)}
                disabled={releaseTx.isPending || releaseTx.isSuccess || releaseTx.isUnconfirmed}
              />
            </div>
            <button
              type="button"
              className="w-full py-1 text-center text-[13px] font-semibold text-lp-danger underline"
              data-testid="open-dispute"
              onClick={openDispute}
            >
              Didn&apos;t receive it? Open dispute
            </button>
          </div>
        )}

        {}
        {order.status === 'DISPUTED' && (
          <div className="flex items-start gap-3 rounded-lp-card border border-lp-danger/30 bg-lp-danger-soft p-4">
            <ShieldAlert size={20} strokeWidth={1.7} className="mt-0.5 flex-none text-lp-danger" aria-hidden="true" />
            <div className="flex-1">
              <p className="text-sm font-semibold text-lp-danger">Dispute open — under review</p>
              <p className="mt-1 text-xs leading-[1.45] text-lp-ink-soft">
                {order.settled_at
                  ? "The dispute resolver reviews the evidence and decides. If they have not decided 24 hours after the dispute opened, the platform can decide instead, but a person has to do it, so it can take longer. If the decision is for you and the provider ended up with the USDC, you may be paid from the provider's stake, up to the trade amount."
                  : 'An operator reviews the case and releases or refunds the escrow.'}{' '}
                Case {caseId(order.id)}.
              </p>
            </div>
          </div>
        )}

        {}
        {order.status === 'REFUNDED' && (
          <div
            className="flex flex-col items-center gap-2.5 rounded-lp-card bg-lp-amber-soft p-[22px] text-center"
            data-testid="terminal-panel"
          >
            <Undo2 size={38} strokeWidth={1.7} className="text-lp-amber" aria-hidden="true" />
            <p className="font-geist text-[19px] font-bold text-lp-ink">Refunded — escrow returned</p>
            <p className="text-[13px] font-semibold text-lp-ink">
              {lpPaysFiat
                ? 'Your USDC came back to you.'
                : decidedForUser
                  ? `The USDC went back to the provider.${STAKE_SENTENCE}`
                  : 'The USDC went back to the provider.'}
            </p>
            <SettlementLink hash={order.settlement_tx_hash} className="text-[13px] font-semibold" />
            {decidedLine}
            {supportLine}
            {canPostSettleDispute && (
              <div className="mt-1 flex flex-col items-center gap-1">
                <button
                  type="button"
                  data-testid="open-dispute"
                  onClick={openDispute}
                  className="text-[13px] font-semibold text-lp-danger underline"
                >
                  Something wrong? Open a dispute
                </button>
                {order.flow === 'TOP_UP' && !settledWithDispute(order) ? (
                  <p className="text-[11px] text-lp-ink-soft" data-testid="post-settle-dispute-line">
                    Sent the rupiah and got no USDC? You can open a dispute until{' '}
                    {formatDeadline(postSettleDeadlineMs!)}, with your transfer receipt attached.
                  </p>
                ) : (
                  <span className="text-[11px] text-lp-ink-soft" data-testid="post-settle-deadline">
                    Dispute deadline: {formatDeadline(postSettleDeadlineMs!)}
                  </span>
                )}
              </div>
            )}
            <button
              type="button"
              onClick={goToOrders}
              className="mt-1 rounded-xl border border-lp-amber px-[22px] py-[11px] font-geist text-[13px] font-semibold text-lp-amber"
            >
              Done
            </button>
          </div>
        )}

        {}
        {order.status === 'RELEASED' && (
          <div
            className="flex flex-col items-center gap-2.5 rounded-lp-card bg-lp-green-soft p-[22px] text-center"
            data-testid="terminal-panel"
          >
            <CheckCircle2 size={38} strokeWidth={1.7} className="text-lp-green" aria-hidden="true" />
            <p className="font-geist text-[19px] font-bold text-lp-ink">
              {decidedForUser ? 'Released, dispute decided for you' : releasedTitle(order.flow)}
            </p>
            <p className="text-[13px] text-lp-ink-soft">
              {decidedForUser
                ? `The USDC went to the provider.${STAKE_SENTENCE}`
                : 'Settled on-chain — this order is complete.'}
            </p>
            <SettlementLink hash={order.settlement_tx_hash} className="text-[13px] font-semibold" />
            {decidedLine}
            {supportLine}
            {canPostSettleDispute && (
              <div className="mt-1 flex flex-col items-center gap-1">
                <button
                  type="button"
                  data-testid="open-dispute"
                  onClick={openDispute}
                  className="text-[13px] font-semibold text-lp-danger underline"
                >
                  Something wrong? Open a dispute
                </button>
                <span className="text-[11px] text-lp-ink-soft" data-testid="post-settle-deadline">
                  Dispute deadline: {formatDeadline(postSettleDeadlineMs!)}
                </span>
              </div>
            )}
            <button
              type="button"
              onClick={goToOrders}
              className="mt-1 rounded-xl border border-lp-green px-[22px] py-[11px] font-geist text-[13px] font-semibold text-lp-green"
            >
              Done
            </button>
          </div>
        )}

        {}
        {(order.status === 'EXPIRED' || order.status === 'CANCELLED') && (
          <div
            className="flex flex-col items-center gap-2 rounded-lp-card border border-lp-line bg-lp-raise p-[22px] text-center"
            data-testid="terminal-panel"
          >
            {order.status === 'EXPIRED' ? (
              <Clock size={34} strokeWidth={1.7} className="text-lp-muted" aria-hidden="true" />
            ) : (
              <Ban size={34} strokeWidth={1.7} className="text-lp-muted" aria-hidden="true" />
            )}
            <p className="font-geist text-[16px] font-bold text-lp-ink">
              {order.status === 'EXPIRED' ? 'Order expired' : 'Order cancelled'}
            </p>
            <p className="text-[13px] text-lp-ink-soft">
              {order.settlement_tx_hash
                ? 'The USDC locked for this order was returned on-chain.'
                : order.status === 'EXPIRED'
                  ? 'This order expired before it was completed. No funds were moved.'
                  : 'This order was cancelled. No funds were moved.'}
            </p>
            <SettlementLink hash={order.settlement_tx_hash} className="text-[13px] font-semibold" />
          </div>
        )}
      </main>

      <DisputeForm
        orderId={order.id}
        flow={order.flow}
        key={formKey}
        phaseKey={formKey}
        onGone={(reply) => {
          if (latestForm.current === formKey) setDisputeGone({ reply })
        }}
        open={disputeOpen}
        onClose={() => setDisputeOpen(false)}
        onSubmitted={() => {
          invalidate()
          if (currentKey.current !== formKey) return
          setDisputeGone(false)
          setDisputeOpen(false)
        }}
        onUnconfirmed={invalidate}
        submitFn={submitFn}
      />
    </div>
  )
}
