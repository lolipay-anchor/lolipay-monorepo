import * as React from 'react'
import { render, screen, waitFor, act } from '@testing-library/react'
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

describe('the recovery panel follows the verdict and the chain, not the clock', () => {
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


  const st = (liability_established: boolean | null, deadline: number | null = Math.floor(Date.now() / 1000) + 7200) =>
    ({ trade_amount: '50000000', recovered: '0', remaining: '50000000', slash_deadline: deadline, liability_established }) as never
  const DONE = { ...DISPUTED, status: 'REFUNDED', settled_at: SETTLED_AT, settled_status: 'REFUNDED', dispute_by: null, resolution: 'released' }
  async function list(order: object) {
    vi.mocked(apiClient.getAdminOrders).mockResolvedValue([order] as never)
    const r = render(<TestProviders kit={fakeKit}><OrdersPage /></TestProviders>)
    await waitFor(() => expect(apiClient.getAdminOrders).toHaveBeenCalled())
    await screen.findAllByText(/REFUNDED|DISPUTED/)
    return r
  }
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 50)) })

  it('offers the recovery panel when the server could not read the chain and a verdict is recorded', async () => {
    vi.mocked(apiClient.getSlashState).mockResolvedValue(st(null, null))
    await list(DONE); await settle()
    expect(screen.queryByTestId('slash-submit')).toBeTruthy()
  })
  it('shows the panel without a reload when the verdict lands while the page is open', async () => {
    vi.mocked(apiClient.getSlashState).mockResolvedValueOnce(st(false)).mockResolvedValue(st(true))
    await list({ ...DONE, status: 'DISPUTED', dispute_by: 'user', resolution: null }); await settle()
    expect(screen.queryByTestId('slash-submit')).toBeTruthy()
    vi.mocked(apiClient.getAdminOrders).mockResolvedValue([DONE] as never)
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ['adminOrders'] }) })
    await waitFor(() => expect(screen.queryByTestId('resolve-release')).toBeNull()); await settle()
    expect(screen.queryByTestId('slash-submit')).toBeTruthy()
    expect(screen.getByTestId('slash-window').textContent).toMatch(/left to sign this/)
  })
  it('offers the panel on a recorded verdict even when the dispute was never applied to the row', async () => {
    vi.mocked(apiClient.getSlashState).mockResolvedValue(st(true))
    await list({ ...DONE, dispute_at: null }); await settle()
    expect(screen.queryByTestId('slash-submit')).toBeTruthy()
  })
  it('shows the panel with the warning when the chain read fails after a verdict', async () => {
    vi.mocked(apiClient.getSlashState).mockRejectedValue(new Error('x'))
    await list(DONE); await settle()
    expect(screen.queryByTestId('slash-submit')).toBeTruthy()
    expect(screen.queryByTestId('slash-unreadable')).toBeTruthy()
  })
  it('shows the panel while the chain read has not answered', async () => {
    vi.mocked(apiClient.getSlashState).mockReturnValue(new Promise(() => {}) as never)
    await list(DONE); await settle()
    expect(screen.queryByTestId('slash-submit')).toBeTruthy()
  })
  it('shows the panel on a second round when round one made the provider liable', async () => {
    vi.mocked(apiClient.getSlashState).mockResolvedValue(st(true))
    await list({ ...DONE, status: 'DISPUTED', dispute_by: 'lp' }); await settle()
    expect(screen.queryByTestId('slash-submit')).toBeTruthy()
  })
  it('disables Recover on an undecided dispute when the chain says not liable', async () => {
    vi.mocked(apiClient.getSlashState).mockResolvedValue(st(false))
    await list({ ...DONE, status: 'DISPUTED', dispute_by: 'user', resolution: null }); await settle()
    expect((screen.getByTestId('slash-submit') as HTMLButtonElement).disabled).toBe(true)
  })
  it('hides the panel when only a pre-settlement dispute exists and the chain says not liable', async () => {
    vi.mocked(apiClient.getSlashState).mockResolvedValue(st(false))
    await list({ ...DONE, resolution: 'refunded', dispute_at: '2026-12-19T07:30:00.000Z' }); await settle()
    expect(screen.queryByTestId('slash-submit')).toBeNull()
  })
  it('does not claim no liability when the chain read failed on an undecided dispute', async () => {
    vi.mocked(apiClient.getSlashState).mockResolvedValue(st(null, null))
    await list(DONE.status ? { ...DONE, status: 'DISPUTED', dispute_by: 'lp' } : DONE); await settle()
    expect(screen.queryByText(/No liability established yet/)).toBeNull()
  })
  it('hides the panel and reads nothing on a healthy settlement', async () => {
    await list({ ...DONE, dispute_at: null, resolution: null }); await settle()
    expect(screen.queryByTestId('slash-submit')).toBeNull()
    expect(apiClient.getSlashState).not.toHaveBeenCalled()
  })
  it('shows no warning when the chain read succeeds and says the provider is liable', async () => {
    vi.mocked(apiClient.getSlashState).mockResolvedValue(st(true))
    await list(DONE); await settle()
    expect(screen.queryByTestId('slash-submit')).toBeTruthy()
    expect(screen.queryByTestId('slash-unreadable')).toBeNull()
  })
  it('keeps Recover enabled when the chain still answers not liable just after the verdict', async () => {
    vi.mocked(apiClient.getSlashState).mockResolvedValue(st(false))
    await list(DONE); await settle()
    expect((screen.queryByTestId('slash-submit') as HTMLButtonElement | null)?.disabled).toBe(false)
  })
  it('shows the panel with the warning when the second round was for the provider and the read fails', async () => {
    vi.mocked(apiClient.getSlashState).mockResolvedValue(st(null, null))
    await list({ ...DONE, resolution: 'refunded' }); await settle()
    expect(screen.queryByTestId('slash-submit')).toBeTruthy()
    expect(screen.queryByTestId('slash-unreadable')).toBeTruthy()
  })
  it('does not call a dispute unsigned when it is signed on chain', async () => {
    await list({ ...DONE, dispute_by: 'user', resolution: null, on_chain_disputed_by: DISPUTED.user_address }); await settle()
    const t = screen.getByTestId('dispute-panel').textContent
    expect(t).toContain('Signed on chain by')
    expect(t).not.toContain('has not seen a signed dispute')
  })
  it('calls a resolver-raised dispute open, never unconfirmed', async () => {
    await list({ ...DISPUTED, settled_at: SETTLED_AT, settled_status: 'REFUNDED', dispute_by: null, on_chain_disputed_by: 'GRES', resolver_disputed: true }); await settle()
    const t = screen.getByTestId('dispute-panel').textContent
    expect(t).toContain('Open dispute'); expect(t).not.toContain('Unconfirmed')
  })
  it('calls an indexed second-round dispute open, never unconfirmed', async () => {
    await list({ ...DISPUTED, settled_at: SETTLED_AT, settled_status: 'REFUNDED', resolution: 'refunded' }); await settle()
    const t = screen.getByTestId('dispute-panel').textContent
    expect(t).toContain('Open dispute'); expect(t).not.toContain('Unconfirmed')
  })
  it('offers the panel with the warning when the read fails on a pre-settlement-only dispute', async () => {
    vi.mocked(apiClient.getSlashState).mockRejectedValue(new Error('x'))
    await list({ ...DONE, resolution: 'refunded', dispute_at: '2026-12-19T07:30:00.000Z' }); await settle()
    expect((screen.getByTestId('slash-submit') as HTMLButtonElement).disabled).toBe(false)
    expect(screen.getByTestId('slash-unreadable')).toBeTruthy()
  })
})
