import * as React from 'react'
import { render, screen, waitFor, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { TestProviders, fakeKit } from './helpers'
import { queryClient } from '@/app/providers'
import { NOT_STARTED, AT_DIDIT, ACCEPTED, provider } from './identity-fixtures'

vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))
vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...props}>{children}</a>
  ),
}))
vi.mock('next/navigation', () => ({
  usePathname: vi.fn(() => '/'),
  useRouter: vi.fn(() => ({ back: vi.fn() })),
}))
vi.mock('@lolipay/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lolipay/api-client')>()
  return {
    ...actual,
    getLpMe: vi.fn(),
    getCustomer: vi.fn(),
    heartbeat: vi.fn(),
    getAssignments: vi.fn().mockResolvedValue([]),
    getLpEarnings: vi.fn().mockResolvedValue({ today_trades: 0, today_earned_usdc: 0, today_volume_usdc: 0, week_bars: [], all_time_trades: 0, all_time_earned_usdc: 0 }),
    getLpEligibility: vi.fn().mockResolvedValue({ staked: '0', unbonding: '0', unbond_available_at: 0, min_stake: '1', eligible: false }),
    getNotifications: vi.fn().mockResolvedValue({ items: [], unread: 0 }),
  }
})

const DashboardPage = (await import('@/app/page')).default
const apiClient = await import('@lolipay/api-client')

describe('the dashboard puts the identity row in the list and the reason under the state line', () => {
  beforeEach(() => {
    queryClient.clear()
    vi.clearAllMocks()
    sessionStorage.setItem('lp_jwt', 'jwt')
    vi.mocked(apiClient.getCustomer).mockResolvedValue(NOT_STARTED as never)
  })

  it('an online provider with no passed identity check sees To do in the list and the identity sentence under "Online — not receiving orders"', async () => {
    vi.mocked(apiClient.getLpMe).mockResolvedValue(provider({ online: true, identityAccepted: false }))
    render(
      <TestProviders kit={fakeKit}>
        <DashboardPage />
      </TestProviders>,
    )
    await waitFor(() => expect(screen.getByTestId('availability-state').textContent).toBe('Online — not receiving orders'))
    await waitFor(() => expect(screen.getByTestId('identity-badge').textContent).toBe('To do'))
    expect(screen.getByTestId('prereq-card').contains(screen.getByTestId('prereq-identity'))).toBe(true)
    expect(screen.getByTestId('not-receiving-reason').textContent).toBe(
      'Orders are not sent to you until your identity check passes. Finish it in the list below.',
    )
  })

  it('says the status is not confirmed, not that orders are refused, when the stake cannot be read', async () => {
    vi.mocked(apiClient.getLpMe).mockResolvedValue(
      provider({
        online: true,
        identityAccepted: true,
        paymentMethods: [{ id: 'pm-1', lpId: 'lp-1', rail: 'BANK', label: 'BCA', details: '1234567890', currency: 'IDR', active: true }],
        lastHeartbeatAt: new Date().toISOString(),
      }),
    )
    vi.mocked(apiClient.getLpEligibility).mockRejectedValue(new Error('down'))
    render(
      <TestProviders kit={fakeKit}>
        <DashboardPage />
      </TestProviders>,
    )
    await waitFor(() => expect(screen.getByTestId('availability-state').textContent).toBe('Online — status not confirmed'))
    expect(screen.getByTestId('not-receiving-reason').textContent).toContain('Your stake could not be read')
  })

  it('shows no load-failure message while the first identity read is still pending', async () => {
    vi.mocked(apiClient.getLpMe).mockResolvedValue(provider({ online: true, identityAccepted: false }))
    vi.mocked(apiClient.getCustomer).mockReturnValue(new Promise(() => {}))
    render(
      <TestProviders kit={fakeKit}>
        <DashboardPage />
      </TestProviders>,
    )
    await waitFor(() => expect(screen.getByTestId('prereq-identity')).toBeTruthy())
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByText(/could not be loaded/)).toBeNull()
  })

  it('keeps polling the provider read while the tab is in the background', async () => {
    vi.mocked(apiClient.getLpMe).mockResolvedValue(provider({ online: true, identityAccepted: false }))
    dashboard()
    await waitFor(() => expect(screen.getByTestId('availability-state')).toBeTruthy())
    const observers = queryClient.getQueryCache().find({ queryKey: ['lpMe'] })?.observers ?? []
    expect(observers.length).toBeGreaterThan(0)
    expect(observers.every((o) => o.options.refetchIntervalInBackground === true)).toBe(true)
  })

  it('an offline provider sees no reason line', async () => {
    vi.mocked(apiClient.getLpMe).mockResolvedValue(provider({ online: false, identityAccepted: false }))
    render(
      <TestProviders kit={fakeKit}>
        <DashboardPage />
      </TestProviders>,
    )
    await waitFor(() => expect(screen.getByTestId('availability-state').textContent).toBe('Offline'))
    await waitFor(() => expect(screen.getByTestId('identity-badge').textContent).toBe('To do'))
    expect(screen.queryByTestId('not-receiving-reason')).toBeNull()
  })

  const BANK = { id: 'pm-1', lpId: 'lp-1', rail: 'BANK' as const, label: 'BCA', details: '1234567890', currency: 'IDR', active: true }
  const READY = { staked: '500000000', unbonding: '0', unbond_available_at: 0, min_stake: '100000000', eligible: true }
  const LOW = { staked: '0', unbonding: '0', unbond_available_at: 0, min_stake: '5000000000', eligible: false }

  function dashboard() {
    return render(
      <TestProviders kit={fakeKit}>
        <DashboardPage />
      </TestProviders>,
    )
  }

  it('shows the stake reason on the dashboard when the stake is under the minimum', async () => {
    vi.mocked(apiClient.getLpMe).mockResolvedValue(
      provider({ online: true, identityAccepted: true, paymentMethods: [BANK], lastHeartbeatAt: new Date().toISOString() }),
    )
    vi.mocked(apiClient.getLpEligibility).mockResolvedValue(LOW)
    dashboard()
    await waitFor(() =>
      expect(screen.getByTestId('not-receiving-reason').textContent).toBe(
        'Orders are not sent to you while less than 500.00 USDC is staked. Stake more on the Stake tab.',
      ),
    )
  })

  it('shows the bank reason on the dashboard when no active bank method exists', async () => {
    vi.mocked(apiClient.getLpMe).mockResolvedValue(
      provider({ online: true, identityAccepted: true, paymentMethods: [], lastHeartbeatAt: new Date().toISOString() }),
    )
    vi.mocked(apiClient.getLpEligibility).mockResolvedValue(READY)
    dashboard()
    await waitFor(() => expect(screen.getByTestId('not-receiving-reason').textContent).toContain('no active bank payment method'))
  })

  it('shows the cannot-tell line on the dashboard when the stake read failed', async () => {
    vi.mocked(apiClient.getLpMe).mockResolvedValue(
      provider({ online: true, identityAccepted: true, paymentMethods: [BANK], lastHeartbeatAt: new Date().toISOString() }),
    )
    vi.mocked(apiClient.getLpEligibility).mockRejectedValue(new Error('down'))
    dashboard()
    await waitFor(() => expect(screen.getByTestId('not-receiving-reason').textContent).toContain('Your stake could not be read'))
  })
})

describe('the identity row turns to Done on the dashboard without waiting for the 30 second poll', () => {
  beforeEach(() => {
    queryClient.clear()
    vi.clearAllMocks()
    sessionStorage.setItem('lp_jwt', 'jwt')
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('/customer goes from open at Didit to accepted, the lpMe read is refreshed, and the badge reads Done', async () => {
    let confirmed = false
    let customerReads = 0
    vi.mocked(apiClient.getCustomer).mockImplementation(async () => {
      customerReads += 1
      if (customerReads > 1) {
        confirmed = true
        return ACCEPTED as never
      }
      return AT_DIDIT as never
    })
    vi.mocked(apiClient.getLpMe).mockImplementation(async () => provider({ online: true, identityAccepted: confirmed }))
    vi.mocked(apiClient.getLpEligibility).mockResolvedValue({ staked: '0', unbonding: '0', unbond_available_at: 0, min_stake: '1', eligible: false })
    render(
      <TestProviders kit={fakeKit}>
        <DashboardPage />
      </TestProviders>,
    )
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(screen.getByTestId('identity-badge').textContent).toBe('Not finished')
    await act(async () => { await vi.advanceTimersByTimeAsync(10_500) })
    expect(screen.getByTestId('identity-badge').textContent).toBe('Done')
  })
})
