import * as React from 'react'
import { render, screen, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { TestProviders, fakeKit } from './helpers'
import { queryClient } from '@/app/providers'
import { provider } from './identity-fixtures'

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
const mockRequest = vi.hoisted(() => vi.fn())
vi.mock('@/lib/client', () => ({ client: { request: mockRequest } }))

const DashboardPage = (await import('@/app/page')).default

const bank = { id: 'pm-1', lpId: 'lp-1', rail: 'BANK' as const, label: 'BCA', details: '1234567890', currency: 'IDR', active: true }
const READY = { staked: '500000000', unbonding: '0', unbond_available_at: 0, min_stake: '100000000', eligible: true }
const STALE =
  'Orders are paused because this app has not checked in recently. Keep it open in a browser tab with a working connection.'

const state = () => screen.getByTestId('availability-state').textContent
const step = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

describe('the dashboard stops saying "accepting orders" when it can no longer hear the server', () => {
  beforeEach(() => {
    queryClient.clear()
    vi.clearAllMocks()
    sessionStorage.setItem('lp_jwt', 'jwt')
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('/lp/me answers once, then fails: still accepting at 60 s, not receiving once the answer is older than 120 s, with the check-in sentence and a false heartbeat row', async () => {
    let lpMeReads = 0
    mockRequest.mockImplementation(async (_m: string, path: string) => {
      if (path === '/lp/me') {
        lpMeReads += 1
        if (lpMeReads > 1) throw new Error('network down')
        return provider({
          online: true,
          matchable: true,
          identityAccepted: true,
          paymentMethods: [bank],
          lastHeartbeatAt: new Date().toISOString(),
        })
      }
      if (path === '/lp/eligibility') return READY
      if (path === '/customer') return { status: 'ACCEPTED' }
      if (path === '/lp/earnings') return { today_trades: 0, today_earned_usdc: 0, today_volume_usdc: 0, week_bars: [], all_time_trades: 0, all_time_earned_usdc: 0 }
      if (path === '/lp/assignments') return []
      return { items: [], unread: 0 }
    })
    render(
      <TestProviders kit={fakeKit}>
        <DashboardPage />
      </TestProviders>,
    )
    await step(0)
    expect(state()).toBe('Online — accepting orders')
    await step(60_000)
    expect(state()).toBe('Online — accepting orders')
    await step(70_000)
    expect(state()).toBe('Online — not receiving orders')
    expect(screen.getByTestId('prereq-heartbeat').getAttribute('data-ok')).toBe('false')
    expect(screen.getByTestId('not-receiving-reason').textContent).toBe(STALE)
    await step(600_000)
    expect(state()).toBe('Online — not receiving orders')
  })

  function routes(lpMe: () => unknown) {
    mockRequest.mockImplementation(async (_m: string, path: string) => {
      if (path === '/lp/me') return lpMe()
      if (path === '/lp/eligibility') return READY
      if (path === '/customer') return { status: 'ACCEPTED' }
      if (path === '/lp/earnings') return { today_trades: 0, today_earned_usdc: 0, today_volume_usdc: 0, week_bars: [], all_time_trades: 0, all_time_earned_usdc: 0 }
      if (path === '/lp/assignments') return []
      return { items: [], unread: 0 }
    })
  }
  const healthy = () =>
    provider({ online: true, matchable: true, identityAccepted: true, paymentMethods: [bank], lastHeartbeatAt: new Date().toISOString() })
  const mountDashboard = () =>
    render(
      <TestProviders kit={fakeKit}>
        <DashboardPage />
      </TestProviders>,
    )

  it('a healthy provider never sees "status not confirmed" over five minutes of successful reads', async () => {
    routes(healthy)
    mountDashboard()
    await step(0)
    for (let t = 0; t < 300_000; t += 5_000) {
      await step(5_000)
      expect(state()).toBe('Online — accepting orders')
    }
  })

  it('/lp/me keeps failing while own check-ins land: "status not confirmed" with the sentence once the read is 2 minutes old', async () => {
    let reads = 0
    routes(() => {
      reads += 1
      if (reads > 1) throw new Error('network down')
      return healthy()
    })
    mountDashboard()
    await step(0)
    for (let t = 0; t < 180_000; t += 10_000) {
      queryClient.setQueryData(['lpLastBeat'], Date.now())
      await step(10_000)
    }
    expect(state()).toBe('Online — status not confirmed')
    expect(screen.getByTestId('not-receiving-reason').textContent).toBe(
      'This page could not check whether orders can be sent to you. New orders may still arrive, so look at the Assign tab. This page tries again by itself.',
    )
    reads = -1000
    routes(healthy)
    await step(31_000)
    expect(state()).toBe('Online — accepting orders')
  })

  it('a tab that comes back with an old, non-failed status shows "status not confirmed" only until the one refetch lands', async () => {
    routes(healthy)
    queryClient.setQueryData(['lpMe'], healthy(), { updatedAt: Date.now() - 300_000 })
    mountDashboard()
    expect(state()).toBe('Online — status not confirmed')
    await step(0)
    expect(state()).toBe('Online — accepting orders')
  })
})
