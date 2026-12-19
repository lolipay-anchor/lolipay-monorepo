import * as React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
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
    getResolveTx: vi.fn(() => Promise.reject(new Error('stop'))),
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

async function show(order: object) {
  vi.mocked(apiClient.getAdminOrders).mockResolvedValueOnce([order as never])
  render(
    <TestProviders kit={fakeKit}>
      <OrdersPage />
    </TestProviders>,
  )
  await screen.findByTestId('resolve-release')
}

describe('each verdict button asks for the verdict its label names', () => {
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

  it.each([
    ['TOP_UP', SETTLED_AT, 'Decide for the user', 'release'],
    ['TOP_UP', SETTLED_AT, 'Decide for the provider', 'refund'],
    ['WITHDRAW', SETTLED_AT, 'Decide for the user', 'refund'],
    ['WITHDRAW', SETTLED_AT, 'Decide for the provider', 'release'],
    ['TOP_UP', null, 'Release to user', 'release'],
    ['TOP_UP', null, 'Refund to provider', 'refund'],
    ['WITHDRAW', null, 'Release to provider', 'release'],
    ['WITHDRAW', null, 'Refund to user', 'refund'],
  ])('%s settled=%s: "%s" asks for %s', async (flow, settled_at, name, outcome) => {
    await show({ ...DISPUTED, flow, settled_at })
    fireEvent.click(screen.getByRole('button', { name }))
    await waitFor(() => expect(apiClient.getResolveTx).toHaveBeenCalledWith(expect.anything(), 'order-1', outcome))
  })

  it.each([
    ['TOP_UP', SETTLED_AT, ['Decide for the user', 'Decide for the provider']],
    ['WITHDRAW', SETTLED_AT, ['Decide for the user', 'Decide for the provider']],
    ['TOP_UP', null, ['Release to user', 'Refund to provider']],
    ['WITHDRAW', null, ['Release to provider', 'Refund to user']],
  ])('%s settled=%s: the buttons stand in this order', async (flow, settled_at, expected) => {
    await show({ ...DISPUTED, flow, settled_at })
    const names = screen
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label'))
      .filter((n) => expected.includes(n as string))
    expect(names).toEqual(expected)
  })
})
