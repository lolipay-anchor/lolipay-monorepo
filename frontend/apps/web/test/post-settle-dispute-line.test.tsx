import * as React from 'react'
import { render, screen, waitFor, act } from '@testing-library/react'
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

  it('released withdrawal: the rupiah sentence is not shown, because the user sent no rupiah', async () => {
    await show({ ...BASE, flow: 'WITHDRAW', status: 'RELEASED' })
    expect(screen.queryByTestId('post-settle-dispute-line')).toBeNull()
    expect(screen.queryByText(/Sent the rupiah/)).toBeNull()
    expect(screen.getByTestId('post-settle-deadline').textContent).toBe(`Dispute deadline: ${UNTIL_TEXT}`)
    expect(screen.queryByText(/^\d+:\d{2}$/)).toBeNull()
  })

  it('refunded top-up whose dispute was already decided: the neutral deadline, not the promise to open one', async () => {
    await show({ ...BASE, dispute_at: '2026-12-18T10:00:00.000Z' })
    expect(screen.queryByTestId('post-settle-dispute-line')).toBeNull()
    expect(screen.queryByText(/Sent the rupiah/)).toBeNull()
    expect(screen.getByTestId('post-settle-deadline').textContent).toBe(`Dispute deadline: ${UNTIL_TEXT}`)
  })

  it('released withdrawal panel: the bare countdown is replaced by the same date format', async () => {
    await show({ ...BASE, flow: 'WITHDRAW', status: 'RELEASED' })
    expect(screen.getByTestId('post-settle-deadline').textContent).toBe(`Dispute deadline: ${UNTIL_TEXT}`)
    expect(screen.queryByText(/^\d+:\d{2}$/)).toBeNull()
    expect(screen.queryByText(/Sent the rupiah/)).toBeNull()
  })

  it('a lapsed deadline shows neither the line nor the date', async () => {
    await show({ ...BASE, post_settle_dispute_until: '2026-12-19T09:59:00.000Z' })
    expect(screen.queryByTestId('post-settle-dispute-line')).toBeNull()
    expect(screen.queryByTestId('open-dispute')).toBeNull()
  })

  const DECIDED_REFUNDED_TOP_UP =
    "The USDC went back to the provider. A dispute was then decided for you. You may be paid from the provider's stake, up to the trade amount, but a person has to sign that payment and the time for it is limited. If it is paid, the USDC goes to the wallet you used for this order. This page does not show it, so check your wallet."
  const DECIDED_RELEASED_WITHDRAWAL = DECIDED_REFUNDED_TOP_UP.replace(
    'The USDC went back to the provider.',
    'The USDC went to the provider.',
  )

  it('refunded top-up decided for the user: the stake sentence replaces the old one, and the dispute button and line are gone', async () => {
    await show({ ...BASE, resolution: 'released' })
    const panel = screen.getByTestId('terminal-panel')
    expect(panel.textContent).toContain(DECIDED_REFUNDED_TOP_UP)
    expect(screen.queryByTestId('open-dispute')).toBeNull()
    expect(screen.queryByTestId('post-settle-dispute-line')).toBeNull()
  })

  it('refunded top-up with no verdict recorded keeps the old sentence and the dispute line', async () => {
    await show({ ...BASE, resolution: null })
    expect(screen.getByTestId('terminal-panel').textContent).toContain('The USDC went back to the provider.')
    expect(screen.getByTestId('terminal-panel').textContent).not.toContain('decided for you')
    expect(screen.getByTestId('post-settle-dispute-line')).toBeTruthy()
  })

  it('refunded top-up with a verdict for the provider keeps the old sentence, with the neutral deadline instead of the dispute line', async () => {
    await show({ ...BASE, resolution: 'refunded' })
    expect(screen.getByTestId('terminal-panel').textContent).toContain('The USDC went back to the provider.')
    expect(screen.getByTestId('terminal-panel').textContent).not.toContain('decided for you')
    expect(screen.queryByTestId('post-settle-dispute-line')).toBeNull()
    expect(screen.getByTestId('post-settle-deadline').textContent).toBe(`Dispute deadline: ${UNTIL_TEXT}`)
  })

  it('released withdrawal decided for the user: new title and text, no dispute button, no deadline', async () => {
    await show({ ...BASE, flow: 'WITHDRAW', status: 'RELEASED', resolution: 'refunded' })
    const panel = screen.getByTestId('terminal-panel')
    expect(panel.textContent).toContain('Released, dispute decided for you')
    expect(panel.textContent).toContain(DECIDED_RELEASED_WITHDRAWAL)
    expect(panel.textContent).not.toContain('Payment complete')
    expect(panel.textContent).not.toContain('this order is complete')
    expect(screen.queryByTestId('open-dispute')).toBeNull()
    expect(screen.queryByTestId('post-settle-deadline')).toBeNull()
  })

  it('released withdrawal with no verdict keeps its title and dispute button', async () => {
    await show({ ...BASE, flow: 'WITHDRAW', status: 'RELEASED', resolution: 'released' })
    expect(screen.getByTestId('terminal-panel').textContent).toContain('Payment complete')
    expect(screen.getByTestId('open-dispute')).toBeTruthy()
  })

  it.each([
    ['refunded top-up after a verdict for the provider', { flow: 'TOP_UP', status: 'REFUNDED', resolution: 'refunded' }],
    ['released withdrawal after a verdict for the provider', { flow: 'WITHDRAW', status: 'RELEASED', resolution: 'released' }],
  ])('a %s was never decided for the user while the provider holds the USDC, so the dispute button stays', async (_n, extra) => {
    await show({ ...BASE, ...extra } as Order)
    expect(screen.getByTestId('open-dispute')).toBeTruthy()
    expect(screen.getByTestId('terminal-panel').textContent).not.toContain('decided for you')
  })

  it('refunded withdrawal after a verdict for the user, with a deadline present (the server sends none to this holder): the client still keeps the dispute button', async () => {
    await show({ ...BASE, flow: 'WITHDRAW', status: 'REFUNDED', resolution: 'refunded' })
    expect(screen.getByTestId('open-dispute')).toBeTruthy()
    expect(screen.getByTestId('terminal-panel').textContent).not.toContain('decided for you')
  })

  it('released withdrawal shows the labelled deadline', async () => {
    await show({ ...BASE, flow: 'WITHDRAW', status: 'RELEASED' })
    expect(screen.getByTestId('post-settle-deadline').textContent).toBe(`Dispute deadline: ${UNTIL_TEXT}`)
  })

  it.each([
    ['released top-up after a verdict for the user', { flow: 'TOP_UP', status: 'RELEASED', resolution: 'released' }],
    ['refunded withdrawal after a verdict for the user', { flow: 'WITHDRAW', status: 'REFUNDED', resolution: 'refunded' }],
  ])('a %s was never decided against a provider holding the USDC: no "decided for you", no button, the support line stays', async (_n, extra) => {
    await show({ ...BASE, ...extra, post_settle_dispute_until: null } as Order)
    expect(screen.getByTestId('terminal-panel').textContent).not.toContain('decided for you')
    expect(screen.queryByTestId('open-dispute')).toBeNull()
    expect(screen.getByTestId('support-line').textContent).toBe(
      'If something is wrong with this order, write to support@lolipay.app and name case #ORD-PS.',
    )
  })

  it.each([
    ['released top-up', { flow: 'TOP_UP', status: 'RELEASED' }],
    ['refunded withdrawal', { flow: 'WITHDRAW', status: 'REFUNDED' }],
  ])('%s: the user holds the USDC, the server sends no deadline, so there is no dispute button and the support line stays', async (_n, extra) => {
    await show({ ...BASE, ...extra, post_settle_dispute_until: null } as Order)
    expect(screen.queryByTestId('open-dispute')).toBeNull()
    expect(screen.queryByTestId('post-settle-deadline')).toBeNull()
    expect(screen.queryByTestId('post-settle-dispute-line')).toBeNull()
    expect(screen.getByTestId('support-line').textContent).toBe(
      'If something is wrong with this order, write to support@lolipay.app and name case #ORD-PS.',
    )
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

describe('the dispute line leaves the page when the deadline passes while it is open', () => {
  beforeEach(() => {
    queryClient.clear()
    vi.clearAllMocks()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('removes the button and the line at the deadline without a reload', async () => {
    mockGetOrder.mockResolvedValue({ ...BASE, post_settle_dispute_until: '2026-12-19T10:00:01.000Z' })
    render(
      <TestProviders>
        <OrderStatus id={BASE.id} />
      </TestProviders>,
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.getByTestId('open-dispute').textContent).toBe('Something wrong? Open a dispute')
    expect(screen.getByTestId('post-settle-dispute-line').textContent).toBe(
      'Sent the rupiah and got no USDC? You can open a dispute until 19 Dec 2026, 10:00 UTC, with your transfer receipt attached.',
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500)
    })
    expect(screen.queryByTestId('open-dispute')).toBeNull()
    expect(screen.queryByTestId('post-settle-dispute-line')).toBeNull()
  })
})
