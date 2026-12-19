import * as React from 'react'
import { render, screen } from '@testing-library/react'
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

const VERDICT_ONLY = 'This is a verdict only, and no USDC moves when you sign it.'
const OLD_HELP = 'Resolve first. Resolving is what establishes the liability a slash requires'

async function show(order: object) {
  vi.mocked(apiClient.getAdminOrders).mockResolvedValueOnce([order as never])
  render(
    <TestProviders kit={fakeKit}>
      <OrdersPage />
    </TestProviders>,
  )
  await screen.findByTestId('resolve-release')
}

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

  it('top-up: release finds for the user, refund finds for the provider', async () => {
    await show({ ...DISPUTED, settled_at: SETTLED_AT })
    expect(screen.getByTestId('resolve-release').textContent).toBe('Find for the user')
    expect(screen.getByTestId('resolve-refund').textContent).toBe('Find for the provider')
  })

  it('withdrawal: the same labels with the actions swapped', async () => {
    await show({ ...DISPUTED, flow: 'WITHDRAW', settled_at: SETTLED_AT })
    expect(screen.getByTestId('resolve-release').textContent).toBe('Find for the provider')
    expect(screen.getByTestId('resolve-refund').textContent).toBe('Find for the user')
  })

  it('before settlement the labels and the help text are the old ones', async () => {
    await show({ ...DISPUTED, settled_at: null })
    expect(screen.getByTestId('resolve-release').textContent).toBe('Release to user')
    expect(screen.getByTestId('resolve-refund').textContent).toBe('Refund to LP')
    expect(document.body.textContent).toContain(OLD_HELP)
    expect(document.body.textContent).not.toContain(VERDICT_ONLY)
  })

  it('after settlement with the recovery panel below, the verdict-only help text replaces the old one', async () => {
    await show({ ...DISPUTED, resolution: 'refunded', settled_at: SETTLED_AT })
    expect(screen.getByTestId('slash-state')).toBeTruthy()
    expect(document.body.textContent).toContain(VERDICT_ONLY)
    expect(document.body.textContent).toContain('the recovery panel below lets you pay the user')
    expect(document.body.textContent).not.toContain(OLD_HELP)
  })

  it('after settlement with no verdict recorded (a timeout refund), the approved text is shown', async () => {
    await show({ ...DISPUTED, resolution: null, settled_at: SETTLED_AT })
    expect(document.body.textContent).toContain(VERDICT_ONLY)
  })

  it('withdrawal settled as released: the approved text is shown', async () => {
    await show({ ...DISPUTED, flow: 'WITHDRAW', resolution: 'released', settled_at: SETTLED_AT })
    expect(document.body.textContent).toContain(VERDICT_ONLY)
  })

  it('after settlement with no recovery panel below, the sentence that points at that panel is not shown', async () => {
    await show({ ...DISPUTED, resolution: 'refunded', settled_at: SETTLED_AT, dispute_at: '2026-12-19T07:30:00.000Z' })
    expect(screen.queryByTestId('slash-state')).toBeNull()
    expect(document.body.textContent).not.toContain('the recovery panel below')
  })
})
