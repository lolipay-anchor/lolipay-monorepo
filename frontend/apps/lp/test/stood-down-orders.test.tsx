import * as React from 'react'
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react'
import { onlineManager } from '@tanstack/react-query'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TestProviders, fakeKit } from './helpers'
import type { Order } from '@lolipay/api-client'

vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))
vi.mock('next/navigation', () => ({
  usePathname: vi.fn(() => '/'),
  useRouter: vi.fn(() => ({ back: vi.fn(), push: vi.fn() })),
}))
vi.mock('@lolipay/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lolipay/api-client')>()
  return {
    ...actual,
    getLpMe: vi.fn(),
    getAssignments: vi.fn(),
    heartbeat: vi.fn().mockResolvedValue({ ok: true }),
    getCreateTradeTx: vi.fn(),
    uploadProof: vi.fn(),
  }
})

const { AppGate } = await import('@/components/AppGate')
const { queryClient } = await import('@/app/providers')
const apiClient = await import('@lolipay/api-client')

const nowSecs = () => Math.floor(Date.now() / 1000)

function me(status: 'SUSPENDED' | 'REVOKED') {
  return {
    id: 'lp-1',
    stellarAddress: 'GDCPLKM7CKTQSH7VM4BV3XXTYJB9SC6X',
    status,
    contact: 'a@b.c',
    liquidityProof: 'p',
    approvalNote: null,
    online: true,
    matchable: false,
    lastHeartbeatAt: null,
    createdAt: new Date().toISOString(),
    approvedAt: null,
    paymentMethods: [],
    reachable: true,
  }
}

function order(overrides: Partial<Order> = {}): Order {
  return {
    id: 'o-1',
    trade_id: 't-1',
    user_address: 'GDCPLKM7CKTQSH7VM4BV3XXTYJB9SC6XTEST',
    lp_wallet: 'GBCTQ3PJVHQR7XKHSMXJHCWXBZBKLJZTEST',
    flow: 'TOP_UP',
    rail: 'BANK',
    usdc_amount: '1000000000',
    fiat_amount: '1500000',
    fiat_currency: 'IDR',
    rate_snapshot: '15000',
    platform_fee_bps: 50,
    lp_fee_bps: 50,
    status: 'FIAT_PAID',
    pay_deadline: 0,
    confirm_deadline: 0,
    refund_opens_at: nowSecs() + 3600,
    dispute_deadline: 0,
    expires_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
    ...overrides,
  }
}

const SUSPENDED =
  'Your provider account is suspended, so you get no new orders. Orders that were not confirmed as locked yet are cancelled. Your other open orders are below, and you can still finish them here. Do not send rupiah for any order now. An order in a dispute is not listed. If an order is missing, or USDC left your wallet for a cancelled one, write to support@lolipay.app.'
const REVOKED =
  'Your provider account was revoked and cannot be reopened from this app, so you get no new orders. Orders that were not confirmed as locked yet are cancelled. Your other open orders are below, and you can still finish them here. Do not send rupiah for any order now. An order in a dispute is not listed. If an order is missing, or USDC left your wallet for a cancelled one, write to support@lolipay.app.'
const EMPTY = 'You have no open orders to finish. An order in a dispute is not listed here.'

function mount(status: 'SUSPENDED' | 'REVOKED') {
  vi.mocked(apiClient.getLpMe).mockResolvedValue(me(status))
  return render(
    <TestProviders kit={fakeKit}>
      <AppGate>
        <div data-testid="lp-shell">LP SHELL</div>
      </AppGate>
    </TestProviders>,
  )
}

describe('a stood-down provider (suspended or revoked) finishes the orders it already has', () => {
  beforeEach(() => {
    sessionStorage.clear()
    sessionStorage.setItem('lp_jwt', 'jwt')
    vi.clearAllMocks()
    queryClient.clear()
    onlineManager.setOnline(true)
    vi.mocked(apiClient.getAssignments).mockResolvedValue([])
  })

  it.each([
    ['SUSPENDED', SUSPENDED],
    ['REVOKED', REVOKED],
  ] as const)('%s: shows the notice, exactly', async (status, text) => {
    mount(status)
    const notice = await screen.findByTestId('stood-down-notice')
    expect(notice.textContent).toBe(text)
  })

  it('with nothing open it says so', async () => {
    mount('SUSPENDED')
    expect((await screen.findByTestId('stood-down-empty')).textContent).toBe(EMPTY)
  })

  it.each(['SUSPENDED', 'REVOKED'] as const)(
    '%s: a FIAT_PAID top-up is listed with the release button, and nothing else of the app is there',
    async (status) => {
      vi.mocked(apiClient.getAssignments).mockResolvedValue([{ order: order() }])
      mount(status)
      expect(await screen.findByRole('button', { name: 'Confirm receipt & release' })).toBeTruthy()
      expect(screen.queryByTestId('stood-down-empty')).toBeNull()
      expect(screen.queryByTestId('lp-shell')).toBeNull()
      expect(screen.queryByText('Assign')).toBeNull()
      expect(screen.queryByText('Stake')).toBeNull()
      expect(screen.queryByText('Dashboard')).toBeNull()
      expect(screen.queryByRole('button', { name: /Lock USDC/i })).toBeNull()
    },
  )

  it('orders before the chain are not listed, and offer no Lock', async () => {
    vi.mocked(apiClient.getAssignments).mockResolvedValue([
      { order: order({ id: 'm', status: 'MATCHED', usdc_amount: '1100000000' }) },
      { order: order({ id: 'a', status: 'AWAITING_ONCHAIN', usdc_amount: '1200000000' }) },
      { order: order({ id: 'f', status: 'FIAT_PAID' }) },
    ])
    mount('SUSPENDED')
    await screen.findByRole('button', { name: 'Confirm receipt & release' })
    expect(screen.queryByText(/Provide 110\.00 USDC/)).toBeNull()
    expect(screen.queryByText(/Provide 120\.00 USDC/)).toBeNull()
    expect(screen.getByText(/Provide 100\.00 USDC/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Lock USDC/i })).toBeNull()
  })

  it('only pre-chain orders: it shows the empty sentence', async () => {
    vi.mocked(apiClient.getAssignments).mockResolvedValue([{ order: order({ status: 'MATCHED' }) }])
    mount('SUSPENDED')
    expect(await screen.findByTestId('stood-down-empty')).toBeTruthy()
  })

  it('a withdrawal with no account shows "Do not pay this order", never an account to pay', async () => {
    vi.mocked(apiClient.getAssignments).mockResolvedValue([
      { order: order({ flow: 'WITHDRAW', status: 'FUNDED' }) },
    ])
    mount('SUSPENDED')
    expect(await screen.findByTestId('closed-heading')).toBeTruthy()
    expect(screen.queryByText(/account above/)).toBeNull()
  })

  it('never heartbeats, however long it stays open', async () => {
    vi.useFakeTimers()
    try {
      mount('SUSPENDED')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000)
      })
      expect(apiClient.heartbeat).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('asks for the list again every seven seconds', async () => {
    vi.useFakeTimers()
    try {
      mount('SUSPENDED')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
      const first = vi.mocked(apiClient.getAssignments).mock.calls.length
      expect(first).toBeGreaterThanOrEqual(1)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(7_000)
      })
      expect(vi.mocked(apiClient.getAssignments).mock.calls.length).toBe(first + 1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a failed read says so and does not claim there is nothing open', async () => {
    vi.mocked(apiClient.getAssignments).mockRejectedValue(new apiClient.ApiError(503, 'down'))
    mount('SUSPENDED')
    expect(await screen.findByText('Assignments could not be loaded. This page tries again by itself.')).toBeTruthy()
    expect(screen.queryByTestId('stood-down-empty')).toBeNull()
  })

  it('does not show an account that an earlier, approved screen left in the Assign page cache', async () => {
    queryClient.setQueryData(['assignments'], [{ order: order({ flow: 'WITHDRAW', status: 'FUNDED', payment_instructions: 'BCA 999 a/n Seller' }) }])
    vi.mocked(apiClient.getAssignments).mockReturnValue(new Promise(() => {}))
    mount('SUSPENDED')
    await screen.findByTestId('stood-down-notice')
    expect(screen.queryByText(/BCA 999/)).toBeNull()
    expect(screen.queryByTestId('closed-heading')).toBeNull()
  })

  it('a withdrawal card flips to its closing text when the window ends, with no re-render by the test', async () => {
    vi.useFakeTimers()
    try {
      const end = nowSecs() + 10
      vi.mocked(apiClient.getAssignments).mockResolvedValue([
        { order: order({ flow: 'WITHDRAW', status: 'FUNDED', refund_opens_at: end }) },
      ])
      mount('SUSPENDED')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
      expect(screen.getByRole('button', { name: 'Mark fiat paid — sign' })).toBeTruthy()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(14_000)
      })
      expect(screen.getByText(/The time to mark this order as paid ended at/)).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Mark fiat paid — sign' })).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['SUSPENDED', 'REVOKED'] as const)('%s: asks for the provider again every twenty seconds and leaves the screen once approved', async (status) => {
    vi.useFakeTimers()
    try {
      vi.mocked(apiClient.getLpMe).mockResolvedValueOnce(me(status)).mockResolvedValue({ ...me('SUSPENDED'), status: 'APPROVED' })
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
      expect(screen.getByTestId('stood-down-notice')).toBeTruthy()
      expect(screen.queryByTestId('lp-shell')).toBeNull()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_100)
      })
      expect(screen.getByTestId('lp-shell')).toBeTruthy()
      expect(screen.queryByTestId('stood-down-notice')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('after a failed first read it asks again every thirty seconds, keeps the error screen while it reads, and opens once there is an answer', async () => {
    vi.useFakeTimers()
    try {
      let answer!: (v: unknown) => void
      vi.mocked(apiClient.getLpMe)
        .mockRejectedValueOnce(new apiClient.ApiError(429, 'slow down'))
        .mockReturnValueOnce(new Promise((r) => (answer = r)) as never)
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
      expect(screen.getByText(/Couldn't load your LP profile/)).toBeTruthy()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_100)
      })
      expect(vi.mocked(apiClient.getLpMe)).toHaveBeenCalledTimes(2)
      expect(screen.getByText(/Couldn't load your LP profile/)).toBeTruthy()
      await act(async () => {
        answer({ ...me('SUSPENDED'), status: 'APPROVED' })
        await vi.advanceTimersByTimeAsync(100)
      })
      expect(screen.getByTestId('lp-shell')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  const WARNING_START = 'Do not send the rupiah yet.'
  const withAccount = () => order({ flow: 'WITHDRAW', status: 'FUNDED', payment_instructions: 'BCA 999 a/n Seller' })

  it('warns when the list cannot refresh after a reinstatement left an account on a card', async () => {
    vi.mocked(apiClient.getAssignments).mockResolvedValueOnce([{ order: withAccount() }])
    mount('SUSPENDED')
    await screen.findByText('BCA 999 a/n Seller')
    vi.mocked(apiClient.getAssignments).mockRejectedValue(new Error('down'))
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ['stoodDownAssignments'] })
    })
    const warning = await screen.findByTestId('stale-order-warning')
    expect(warning.textContent?.startsWith(WARNING_START)).toBe(true)
  })

  it('warns while offline', async () => {
    vi.mocked(apiClient.getAssignments).mockResolvedValueOnce([{ order: withAccount() }])
    mount('SUSPENDED')
    await screen.findByText('BCA 999 a/n Seller')
    act(() => onlineManager.setOnline(false))
    vi.mocked(apiClient.getAssignments).mockReturnValue(new Promise(() => {}))
    void queryClient.refetchQueries({ queryKey: ['stoodDownAssignments'] })
    await screen.findByTestId('stale-order-warning')
    act(() => onlineManager.setOnline(true))
  })

  it('warns when the list is old', async () => {
    vi.useFakeTimers()
    try {
      queryClient.setQueryData(['stoodDownAssignments'], [{ order: withAccount() }], { updatedAt: Date.now() - 60_000 })
      vi.mocked(apiClient.getAssignments).mockReturnValue(new Promise(() => {}))
      mount('SUSPENDED')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
      expect(screen.getByTestId('stale-order-warning')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a failed read after data says it could not load and does not say there is nothing open', async () => {
    vi.mocked(apiClient.getAssignments).mockResolvedValueOnce([])
    mount('SUSPENDED')
    await screen.findByTestId('stood-down-empty')
    vi.mocked(apiClient.getAssignments).mockRejectedValue(new Error('down'))
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ['stoodDownAssignments'] })
    })
    await screen.findByText('Assignments could not be loaded. This page tries again by itself.')
    expect(screen.queryByTestId('stood-down-empty')).toBeNull()
  })

  it('an action on a card refreshes the stood-down list, under its own key', async () => {
    const o = order({ flow: 'WITHDRAW', status: 'FUNDED', payment_instructions: 'BCA 999 a/n Seller' })
    vi.mocked(apiClient.getAssignments).mockResolvedValue([{ order: o }])
    vi.mocked(apiClient.uploadProof).mockResolvedValue(o)
    mount('SUSPENDED')
    await screen.findByText('BCA 999 a/n Seller')
    const before = vi.mocked(apiClient.getAssignments).mock.calls.length
    const file = new File(['bytes'], 'receipt.png', { type: 'image/png' })
    await act(async () => {
      fireEvent.change(screen.getByTestId('proof-upload-input'), { target: { files: [file] } })
    })
    await waitFor(() => expect(vi.mocked(apiClient.getAssignments).mock.calls.length).toBe(before + 1))
  })

  it('announces the notice and "Do not pay this order" through one polite region each', async () => {
    vi.mocked(apiClient.getAssignments).mockResolvedValue([
      { order: order({ flow: 'WITHDRAW', status: 'FUNDED', payment_instructions: undefined }) },
    ])
    mount('SUSPENDED')
    await screen.findByTestId('closed-heading')
    expect(screen.getByTestId('stood-down-announce').textContent).toBe(SUSPENDED)
    expect(screen.getByTestId('stood-down-announce').getAttribute('aria-live')).toBe('polite')
    expect(screen.getByTestId('stood-down-orders-announce').textContent).toBe('Do not pay this order')
  })

  it('still offers Disconnect', async () => {
    mount('REVOKED')
    await waitFor(() => expect(screen.getByText('Disconnect')).toBeTruthy())
    fireEvent.click(screen.getByText('Disconnect'))
  })
})
