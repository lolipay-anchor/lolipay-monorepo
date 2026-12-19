import * as React from 'react'
import { render, screen, waitFor, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TestProviders, fakeKit } from './helpers'

vi.mock('@/lib/wallet-kit', () => ({
  getDefaultKit: vi.fn(() => ({})),
}))

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...props
  }: {
    href: string
    children: React.ReactNode
    [key: string]: unknown
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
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
    authenticate: vi.fn(async (_client: unknown, _addr: string) => {
      sessionStorage.setItem('lp_jwt', 'fake-jwt')
    }),

    getLpMe: vi.fn(),
    getAssignments: vi.fn().mockResolvedValue([]),
    applyLp: vi.fn(),
    heartbeat: vi.fn().mockResolvedValue({ ok: true }),
  }
})

const { AppGate } = await import('@/components/AppGate')
const { queryClient } = await import('@/app/providers')
const apiClient = await import('@lolipay/api-client')

function makeLpMe(status: 'PENDING' | 'APPROVED' | 'SUSPENDED' | 'REVOKED', extra = {}) {
  return {
    id: 'lp-1',
    stellarAddress: 'GDCPLKM7CKTQSH7VM4BV3XXTYJB9SC6X',
    status,
    contact: 'test@example.com',
    liquidityProof: 'https://example.com/proof',
    approvalNote: null,
    online: false,
    matchable: false,
    lastHeartbeatAt: null,
    createdAt: new Date().toISOString(),
    approvedAt: null,
    paymentMethods: [],
    reachable: true,
    ...extra,
  }
}

describe('AppGate (LP)', () => {
  beforeEach(() => {
    sessionStorage.clear()
    vi.clearAllMocks()
    vi.mocked(apiClient.getLpMe).mockReset()

    queryClient.clear()
  })

  it('shows the LP LoginScreen (Connect Wallet) when no token', async () => {
    render(
      <TestProviders kit={fakeKit}>
        <AppGate>
          <div data-testid="lp-shell">LP SHELL</div>
        </AppGate>
      </TestProviders>,
    )

    await waitFor(() => {
      expect(screen.getByText('Connect Wallet')).toBeTruthy()
    })

    expect(screen.getByText('lolipay LP')).toBeTruthy()
    expect(screen.getByText('Provide liquidity. Earn on every trade.')).toBeTruthy()

    expect(screen.queryByTestId('lp-shell')).toBeNull()
    expect(screen.queryByText('Dashboard')).toBeNull()
    expect(screen.queryByText('Assign')).toBeNull()
  })

  it('shows the Apply form when token exists and getLpMe returns null', async () => {
    sessionStorage.setItem('lp_jwt', 'some-jwt')

    vi.mocked(apiClient.getLpMe).mockResolvedValueOnce(null)

    render(
      <TestProviders kit={fakeKit}>
        <AppGate>
          <div data-testid="lp-shell">LP SHELL</div>
        </AppGate>
      </TestProviders>,
    )

    await waitFor(() => {
      expect(screen.getByText('Submit Application')).toBeTruthy()
    })

    expect(screen.getByTestId('apply-contact')).toBeTruthy()
    expect(screen.getByTestId('apply-liquidity-proof')).toBeTruthy()

    expect(screen.queryByTestId('lp-shell')).toBeNull()
    expect(screen.queryByText('Dashboard')).toBeNull()
  })

  it('shows the pending review screen when getLpMe returns status PENDING', async () => {
    sessionStorage.setItem('lp_jwt', 'pending-jwt')

    vi.mocked(apiClient.getLpMe).mockResolvedValue(makeLpMe('PENDING'))

    render(
      <TestProviders kit={fakeKit}>
        <AppGate>
          <div data-testid="lp-shell">LP SHELL</div>
        </AppGate>
      </TestProviders>,
    )

    await waitFor(() => {
      expect(screen.getByText(/Application under review/i)).toBeTruthy()
    })

    expect(screen.getByText(/test@example.com/)).toBeTruthy()
    expect(screen.getByText(/Liquidity Proof:/)).toBeTruthy()
    expect(screen.getByText('https://example.com/proof')).toBeTruthy()
    expect(screen.getByText(/Refresh/i)).toBeTruthy()
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      '1. Pass the identity check.',
      '2. The lolipay team reviews your application.',
      '3. Once approved, stake at least the minimum USDC on the Stake tab.',
      '4. Add a bank payment method on the Rails tab.',
      '5. Go online on the Dashboard and keep this app open in a browser tab.',
    ])

    expect(screen.queryByTestId('lp-shell')).toBeNull()
    expect(screen.queryByText('Dashboard')).toBeNull()
  })

  it('shows notice screen when getLpMe returns status SUSPENDED', async () => {
    sessionStorage.setItem('lp_jwt', 'suspended-jwt')

    vi.mocked(apiClient.getLpMe).mockResolvedValueOnce(
      makeLpMe('SUSPENDED', { approvalNote: 'Insufficient stake' }),
    )

    render(
      <TestProviders kit={fakeKit}>
        <AppGate>
          <div data-testid="lp-shell">LP SHELL</div>
        </AppGate>
      </TestProviders>,
    )

    await waitFor(() => {
      expect(screen.getByTestId('stood-down-notice').textContent).toMatch(/Your provider account is suspended/)
    })
    expect(screen.getByTestId('stood-down-notice').textContent).toMatch(/so you get no new orders\./)

    expect(screen.queryByText(/Insufficient stake/)).toBeNull()
    expect(screen.getByText(/Contact support/i)).toBeTruthy()
    expect(screen.getByText('Disconnect')).toBeTruthy()

    expect(screen.queryByTestId('lp-shell')).toBeNull()
    expect(screen.queryByText('Dashboard')).toBeNull()
  })

  it('tells a revoked account it cannot be reopened from this app', async () => {
    sessionStorage.setItem('lp_jwt', 'revoked-jwt')
    vi.mocked(apiClient.getLpMe).mockResolvedValueOnce(makeLpMe('REVOKED', { approvalNote: 'fraud' }))
    render(
      <TestProviders kit={fakeKit}>
        <AppGate>
          <div data-testid="lp-shell">LP SHELL</div>
        </AppGate>
      </TestProviders>,
    )
    await waitFor(() => {
      expect(screen.getByTestId('stood-down-notice').textContent).toMatch(/Your provider account was revoked and cannot be reopened from this app, so you get no new orders\./)
    })
    expect(screen.queryByText(/fraud/)).toBeNull()
    expect(screen.queryByTestId('lp-shell')).toBeNull()
  })

  it('shows a Retry recovery screen (NOT blank) when getLpMe fails with a server error', async () => {
    sessionStorage.setItem('lp_jwt', 'valid-jwt')
    vi.mocked(apiClient.getLpMe).mockRejectedValue(new apiClient.ApiError(503, 'Service Unavailable'))

    render(
      <TestProviders kit={fakeKit}>
        <AppGate>
          <div data-testid="lp-shell">LP SHELL</div>
        </AppGate>
      </TestProviders>,
    )

    await waitFor(() => expect(screen.getByText(/Couldn't load your LP profile/i)).toBeTruthy())
    expect(screen.getByText('Retry')).toBeTruthy()
    expect(screen.queryByTestId('lp-shell')).toBeNull()
  })

  it('keeps sending the heartbeat while the first profile read is refused with 429, so the provider does not drop out of matching', async () => {
    sessionStorage.setItem('lp_jwt', 'valid-jwt')
    vi.mocked(apiClient.getLpMe).mockRejectedValue(new apiClient.ApiError(429, 'Too many attempts'))

    render(
      <TestProviders kit={fakeKit}>
        <AppGate>
          <div data-testid="lp-shell">LP SHELL</div>
        </AppGate>
      </TestProviders>,
    )

    await waitFor(() => expect(screen.getByText(/Couldn't load your LP profile/i)).toBeTruthy())
    await waitFor(() => expect(apiClient.heartbeat).toHaveBeenCalledTimes(1))
  })

  it('sends no heartbeat when there is no session', async () => {

    render(
      <TestProviders kit={fakeKit}>
        <AppGate>
          <div data-testid="lp-shell">LP SHELL</div>
        </AppGate>
      </TestProviders>,
    )

    await waitFor(() => expect(screen.getByText('Connect Wallet')).toBeTruthy())
    await new Promise((r) => setTimeout(r, 50))
    expect(apiClient.heartbeat).not.toHaveBeenCalled()
  })

  it('sends no heartbeat for a wallet that is not a provider', async () => {
    sessionStorage.setItem('lp_jwt', 'some-jwt')
    vi.mocked(apiClient.getLpMe).mockResolvedValueOnce(null)

    render(
      <TestProviders kit={fakeKit}>
        <AppGate>
          <div data-testid="lp-shell">LP SHELL</div>
        </AppGate>
      </TestProviders>,
    )

    await waitFor(() => expect(screen.getByTestId('apply-contact')).toBeTruthy())
    expect(apiClient.heartbeat).not.toHaveBeenCalled()
  })

  it('keeps the dashboard (NOT the recovery screen) when a refetch errors but a profile is cached', async () => {
    sessionStorage.setItem('lp_jwt', 'approved-jwt')
    queryClient.setQueryData(['lpMe'], makeLpMe('APPROVED'))
    vi.mocked(apiClient.getLpMe).mockRejectedValue(new apiClient.ApiError(503, 'transient blip'))

    render(
      <TestProviders kit={fakeKit}>
        <AppGate>
          <div data-testid="lp-shell">LP SHELL</div>
        </AppGate>
      </TestProviders>,
    )

    await waitFor(() => expect(screen.getByTestId('lp-shell')).toBeTruthy())

    expect(screen.queryByText(/Couldn't load your LP profile/i)).toBeNull()
    expect(screen.queryByText(/session expired/i)).toBeNull()
  })

  it('shows the LP dashboard shell and nav when getLpMe returns status APPROVED', async () => {
    sessionStorage.setItem('lp_jwt', 'approved-jwt')

    vi.mocked(apiClient.getLpMe).mockResolvedValueOnce(makeLpMe('APPROVED'))

    render(
      <TestProviders kit={fakeKit}>
        <AppGate>
          <div data-testid="lp-shell">LP SHELL</div>
        </AppGate>
      </TestProviders>,
    )

    await waitFor(() => {
      expect(screen.getByTestId('lp-shell')).toBeTruthy()
    })

    expect(screen.getByText('Dashboard')).toBeTruthy()
    expect(screen.getByText('Rails')).toBeTruthy()
    expect(screen.getByText('Assign')).toBeTruthy()
    expect(screen.getByText('Stake')).toBeTruthy()

    expect(screen.queryByText('Connect Wallet')).toBeNull()
    expect(screen.queryByText(/Application under review/i)).toBeNull()
  })

  it('keeps an approved online provider heartbeating from inside the gate, on whatever page', async () => {
    sessionStorage.setItem('lp_jwt', 'approved-jwt')
    vi.mocked(apiClient.getLpMe).mockResolvedValue(makeLpMe('APPROVED', { online: true, matchable: true }))
    vi.useFakeTimers()
    try {
      render(
        <TestProviders kit={fakeKit}>
          <AppGate>
            <div data-testid="lp-shell">LP SHELL</div>
          </AppGate>
        </TestProviders>,
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
      expect(apiClient.heartbeat).toHaveBeenCalledTimes(1)
      expect(apiClient.getLpMe).toHaveBeenCalledTimes(1)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000)
      })
      expect(apiClient.heartbeat).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('never heartbeats for a provider the gate does not admit', async () => {
    sessionStorage.setItem('lp_jwt', 'suspended-jwt')
    vi.mocked(apiClient.getLpMe).mockResolvedValue(makeLpMe('SUSPENDED', { online: true }))
    vi.useFakeTimers()
    try {
      render(
        <TestProviders kit={fakeKit}>
          <AppGate>
            <div data-testid="lp-shell">LP SHELL</div>
          </AppGate>
        </TestProviders>,
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000)
      })
      expect(apiClient.heartbeat).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows the applicant the decision without a refresh: it asks again after twenty seconds, then stops once decided', async () => {
    sessionStorage.setItem('lp_jwt', 'pending-jwt')
    vi.mocked(apiClient.getLpMe).mockResolvedValueOnce(makeLpMe('PENDING')).mockResolvedValue(makeLpMe('APPROVED'))
    vi.useFakeTimers()
    try {
      render(
        <TestProviders kit={fakeKit}>
          <AppGate>
            <div data-testid="lp-shell">LP SHELL</div>
          </AppGate>
        </TestProviders>,
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
      expect(screen.getByText(/Application under review/i)).toBeTruthy()
      expect(apiClient.getLpMe).toHaveBeenCalledTimes(1)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000)
      })
      expect(screen.getByTestId('lp-shell')).toBeTruthy()
      expect(apiClient.getLpMe).toHaveBeenCalledTimes(2)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000)
      })
      expect(apiClient.getLpMe).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})
