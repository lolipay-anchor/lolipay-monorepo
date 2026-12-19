import * as React from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TestProviders, fakeKit } from './helpers'

vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode; [key: string]: unknown }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}))

vi.mock('next/navigation', () => ({
  usePathname: vi.fn(() => '/orders'),
  useRouter: vi.fn(() => ({ back: vi.fn() })),
  useSearchParams: vi.fn(() => ({ get: () => null })),
}))

vi.mock('@lolipay/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lolipay/api-client')>()
  return {
    ...actual,
    getAdminOrders: vi.fn(),
    getAdminOrderRisk: vi.fn(),
    getSlashState: vi.fn(),
  }
})

const OrdersPage = (await import('@/app/orders/page')).default
const apiClient = await import('@lolipay/api-client')
const { queryClient } = await import('@/app/providers')

const SETTLED_AT = '2026-12-19T08:00:00.000Z'
const DISPUTE_AT = '2026-12-19T09:00:00.000Z'

const DISPUTED = {
  id: 'order-1',
  trade_id: 'trade-abc',
  user_address: 'GUSER111AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  lp_wallet: 'GLPWALLET222AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  flow: 'TOP_UP' as const,
  rail: 'BANK' as const,
  usdc_amount: '50000000',
  fiat_amount: '82500',
  fiat_currency: 'IDR',
  rate_snapshot: '16500',
  platform_fee_bps: 30,
  lp_fee_bps: 20,
  status: 'DISPUTED' as const,
  pay_deadline: 1700000000,
  confirm_deadline: 1700003600,
  refund_opens_at: 1700003600,
  dispute_deadline: 1700090000,
  expires_at: '2026-12-20T10:00:00.000Z',
  created_at: '2026-12-19T07:00:00.000Z',
  dispute_by: 'user' as const,
  dispute_reason: 'PAYMENT_NOT_RECEIVED' as const,
  dispute_at: DISPUTE_AT,
}

const PRE_HELP =
  "The USDC is still in the escrow. Release if the rupiah arrived in full. Refund if it did not. When you sign, the escrow pays the side named on the button, and this cannot be undone. A release takes the trade fees off first, and a refund pays the full amount. Nothing comes out of the provider's stake."
const QUESTION_TOP_UP =
  'Decide for the user if their rupiah reached the provider in full. Decide for the provider if it did not.'
const QUESTION_WITHDRAW =
  "Decide for the user if the provider's rupiah did not reach them in full. Decide for the provider if it did."
const PROVIDER_HOLDS =
  "The provider has the USDC, and signing moves none. If you decide for the user, the recovery panel below lets you pay them from the provider's stake, for a limited time. Deciding for the provider usually ends that chance, but does not cancel an earlier decision for the user."
const USER_HOLDS =
  'The user has the USDC, and signing moves none. There is nothing to recover here. Your decision is recorded and can count against the side that loses.'

async function show(order: object) {
  vi.mocked(apiClient.getAdminOrders).mockResolvedValueOnce([order as never])
  render(
    <TestProviders kit={fakeKit}>
      <OrdersPage />
    </TestProviders>,
  )
  await screen.findByTestId('resolve-release')
}

const helpText = () => screen.queryByTestId('resolve-help')?.textContent ?? null

describe('admin resolve actions on a dispute raised after settlement', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    queryClient.clear()
    vi.mocked(apiClient.getAdminOrderRisk).mockResolvedValue({
      wallet_age_days: 30,
      user_dispute_velocity_30d: 0,
      lp_dispute_velocity_30d: 0,
      amount_vs_tier_limit: { order_usdc: 5, tier: 'BRONZE', daily_limit_usdc: 100, ratio: 0.05 },
      lp_completion: { completed_trades: 10, completion_rate: 0.9, member_since: '2026-01-01T00:00:00Z', online: true },
    })
    vi.mocked(apiClient.getSlashState).mockRejectedValue(new Error('no state'))
  })

  it('top-up: the user button comes first, then the provider button, and the question is shown above them', async () => {
    await show({ ...DISPUTED, settled_at: SETTLED_AT, settled_status: 'REFUNDED' })
    const names = screen.getAllByRole('button', { name: /^Decide for/ }).map((b) => b.textContent)
    expect(names).toEqual(['Decide for the user', 'Decide for the provider'])
    expect(screen.getByTestId('resolve-release').textContent).toBe('Decide for the user')
    expect(screen.getByTestId('settled-question').textContent).toBe(QUESTION_TOP_UP)
  })

  it('withdrawal: the user button is still first, and it is the refund', async () => {
    await show({ ...DISPUTED, flow: 'WITHDRAW', settled_at: SETTLED_AT, settled_status: 'RELEASED' })
    const names = screen.getAllByRole('button', { name: /^Decide for/ }).map((b) => b.textContent)
    expect(names).toEqual(['Decide for the user', 'Decide for the provider'])
    expect(screen.getByTestId('resolve-refund').textContent).toBe('Decide for the user')
    expect(screen.getByTestId('settled-question').textContent).toBe(QUESTION_WITHDRAW)
  })

  it('the two verdict buttons carry the same weight', async () => {
    await show({ ...DISPUTED, settled_at: SETTLED_AT, settled_status: 'REFUNDED' })
    expect(screen.getByTestId('resolve-release').className).toBe(screen.getByTestId('resolve-refund').className)
  })

  it.each([
    ['TOP_UP', 'REFUNDED', PROVIDER_HOLDS],
    ['WITHDRAW', 'RELEASED', PROVIDER_HOLDS],
    ['TOP_UP', 'RELEASED', USER_HOLDS],
    ['WITHDRAW', 'REFUNDED', USER_HOLDS],
  ])('%s settled as %s: the text under the buttons is the whole holder sentence', async (flow, settled_status, text) => {
    await show({ ...DISPUTED, flow, settled_at: SETTLED_AT, settled_status })
    expect(helpText()).toBe(text)
    expect(document.body.textContent).not.toContain('Resolve first')
  })

  it('the recovery panel is shown only where the provider holds the USDC', async () => {
    await show({ ...DISPUTED, settled_at: SETTLED_AT, settled_status: 'REFUNDED' })
    expect(screen.getByTestId('slash-state')).toBeTruthy()
  })

  it('the recovery panel is not shown where the user holds the USDC', async () => {
    await show({ ...DISPUTED, settled_at: SETTLED_AT, settled_status: 'RELEASED' })
    expect(screen.queryByTestId('slash-state')).toBeNull()
  })

  it('without settled_status neither holder text and no recovery panel are shown, and the buttons still work', async () => {
    await show({ ...DISPUTED, settled_at: SETTLED_AT })
    expect(helpText()).toBeNull()
    expect(screen.queryByTestId('slash-state')).toBeNull()
    expect(screen.getByTestId('settled-question').textContent).toBe(QUESTION_TOP_UP)
    expect(screen.getByTestId('resolve-release').textContent).toBe('Decide for the user')
  })

  it('the recovery panel is shown when the dispute and the settlement carry the same time', async () => {
    await show({ ...DISPUTED, settled_at: SETTLED_AT, settled_status: 'REFUNDED', dispute_at: SETTLED_AT })
    expect(screen.getByTestId('slash-state')).toBeTruthy()
  })

  it('a trade settled without any dispute shows no recovery panel', async () => {
    vi.mocked(apiClient.getAdminOrders).mockResolvedValueOnce([
      { ...DISPUTED, status: 'REFUNDED', settled_at: SETTLED_AT, settled_status: 'REFUNDED', dispute_by: null, dispute_at: null, resolution: null },
    ] as never)
    render(
      <TestProviders kit={fakeKit}>
        <OrdersPage />
      </TestProviders>,
    )
    await screen.findByText('REFUNDED')
    expect(screen.queryByTestId('slash-state')).toBeNull()
    expect(screen.queryByTestId('dispute-panel')).toBeNull()
  })

  it.each([
    ['later than the settlement', '2026-12-19T09:00:00.000Z', true],
    ['the same time as the settlement', SETTLED_AT, true],
    ['earlier than the settlement', '2026-12-19T07:30:00.000Z', false],
  ])('a second round on a settled order whose dispute is %s', async (_n, disputeAt, shown) => {
    vi.mocked(apiClient.getAdminOrders).mockResolvedValueOnce([
      { ...DISPUTED, status: 'REFUNDED', settled_at: SETTLED_AT, resolution: 'refunded', dispute_at: disputeAt },
    ] as never)
    render(
      <TestProviders kit={fakeKit}>
        <OrdersPage />
      </TestProviders>,
    )
    await screen.findByText('REFUNDED')
    await waitFor(() => expect(screen.queryByTestId('dispute-panel') !== null).toBe(shown))
  })

  it('before settlement: the escrow text, no question, release first, old weights', async () => {
    await show({ ...DISPUTED, settled_at: null })
    expect(helpText()).toBe(PRE_HELP)
    expect(screen.queryByTestId('settled-question')).toBeNull()
    expect(screen.getByTestId('resolve-release').textContent).toBe('Release to user')
    expect(screen.getByTestId('resolve-refund').textContent).toBe('Refund to provider')
    expect(document.body.textContent).not.toContain('Resolve first')
  })

  it('the dispute card says provider, never LP', async () => {
    await show({ ...DISPUTED, settled_at: SETTLED_AT, settled_status: 'REFUNDED' })
    await screen.findByTestId('risk-chips')
    expect(document.body.textContent).not.toMatch(/\bLP\b/)
  })
})
