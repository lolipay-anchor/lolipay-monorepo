import * as React from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { TestProviders } from './helpers'
import type { Order } from '@lolipay/api-client'

vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode; [key: string]: unknown }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
}))

const mockGetOrder = vi.hoisted(() => vi.fn())

vi.mock('@lolipay/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lolipay/api-client')>()
  return { ...actual, getOrder: mockGetOrder }
})

const { OrderStatus } = await import('@/components/OrderStatus')
const { queryClient } = await import('@/app/providers')

const NOW = Date.parse('2026-12-19T10:00:00.000Z')
const UNTIL = '2026-12-20T09:59:00.000Z'
const UNTIL_TEXT = '20 Dec 2026, 09:59 UTC'

const BASE: Order = {
  id: 'ord-ps',
  trade_id: 'tr-ps',
  user_address: 'GDXXX',
  lp_wallet: 'GDYYY',
  flow: 'TOP_UP',
  rail: 'BANK',
  usdc_amount: '1000000000',
  fiat_amount: '1600000',
  fiat_currency: 'IDR',
  rate_snapshot: '16000',
  platform_fee_bps: 30,
  lp_fee_bps: 120,
  status: 'REFUNDED',
  pay_deadline: NOW / 1000 - 7200,
  confirm_deadline: NOW / 1000 - 3600,
  refund_opens_at: NOW / 1000 - 3600,
  dispute_deadline: NOW / 1000 + 86400,
  expires_at: '2026-12-19T09:00:00.000Z',
  created_at: '2026-12-19T08:00:00.000Z',
  post_settle_dispute_until: UNTIL,
}

async function show(order: Order) {
  mockGetOrder.mockResolvedValue(order)
  render(
    <TestProviders>
      <OrderStatus id={order.id} />
    </TestProviders>,
  )
  await waitFor(() => expect(screen.getByTestId('terminal-panel')).toBeTruthy())
}

describe('post-settlement dispute deadline shows a date, not a countdown', () => {
  beforeAll(() => {
    process.env.TZ = 'UTC'
  })
  beforeEach(() => {
    queryClient.clear()
    vi.clearAllMocks()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('refunded top-up: the approved sentence carries the date and time from post_settle_dispute_until', async () => {
    await show(BASE)
    expect(screen.getByTestId('post-settle-dispute-line').textContent).toBe(
      `Sent the rupiah and got no USDC? You can open a dispute until ${UNTIL_TEXT}, with your transfer receipt attached.`,
    )
    expect(screen.getByTestId('open-dispute').textContent).toBe('Something wrong? Open a dispute')
    expect(screen.queryByText(/^\d+:\d{2}$/)).toBeNull()
  })

  it('refunded withdrawal: the rupiah sentence is not shown, because the user sent no rupiah', async () => {
    await show({ ...BASE, flow: 'WITHDRAW' })
    expect(screen.queryByTestId('post-settle-dispute-line')).toBeNull()
    expect(screen.queryByText(/Sent the rupiah/)).toBeNull()
    expect(screen.getByTestId('post-settle-deadline').textContent).toBe(UNTIL_TEXT)
    expect(screen.queryByText(/^\d+:\d{2}$/)).toBeNull()
  })

  it('released panel: the bare countdown is replaced by the same date format', async () => {
    await show({ ...BASE, status: 'RELEASED' })
    expect(screen.getByTestId('post-settle-deadline').textContent).toBe(UNTIL_TEXT)
    expect(screen.queryByText(/^\d+:\d{2}$/)).toBeNull()
    expect(screen.queryByText(/Sent the rupiah/)).toBeNull()
  })

  it('a lapsed deadline shows neither the line nor the date', async () => {
    await show({ ...BASE, post_settle_dispute_until: '2026-12-19T09:59:00.000Z' })
    expect(screen.queryByTestId('post-settle-dispute-line')).toBeNull()
    expect(screen.queryByTestId('open-dispute')).toBeNull()
  })

  const SETTLED_SENTENCE =
    "The dispute resolver reviews the evidence and decides. If they have not decided 24 hours after the dispute opened, the platform can decide instead, but a person has to do it, so it can take longer. If the decision is for you and the provider ended up with the USDC, you may be paid from the provider's stake, up to the trade amount."

  async function showDisputed(order: Order) {
    mockGetOrder.mockResolvedValue(order)
    render(
      <TestProviders>
        <OrderStatus id={order.id} />
      </TestProviders>,
    )
    await waitFor(() => expect(screen.getByText(/Dispute open/)).toBeTruthy())
  }

  it.each(['TOP_UP', 'WITHDRAW'] as const)(
    'disputed after settlement (%s): the approved sentence replaces the operator sentence',
    async (flow) => {
      await showDisputed({ ...BASE, flow, status: 'DISPUTED', settled_at: '2026-12-19T08:30:00.000Z' })
      expect(screen.getByText(new RegExp(SETTLED_SENTENCE.slice(0, 60)))).toBeTruthy()
      expect(document.body.textContent).toContain(SETTLED_SENTENCE)
      expect(document.body.textContent).not.toContain('An operator reviews')
    },
  )

  it('disputed before settlement: the post-settlement sentence does not appear', async () => {
    await showDisputed({ ...BASE, status: 'DISPUTED', settled_at: null })
    expect(document.body.textContent).toContain('An operator reviews the case and releases or refunds the escrow.')
    expect(document.body.textContent).not.toContain('dispute resolver reviews')
  })
})
