import * as React from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TestProviders, fakeKit } from './helpers'
import { queryClient } from '@/app/providers'
import { NOT_STARTED, provider } from './identity-fixtures'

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
})
