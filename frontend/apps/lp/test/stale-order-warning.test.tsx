import * as React from 'react'
import { render, screen, waitFor, act } from '@testing-library/react'
import { onlineManager } from '@tanstack/react-query'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { TestProviders, fakeKit } from './helpers'
import { queryClient } from '@/app/providers'
import type { Order } from '@lolipay/api-client'

vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))
vi.mock('next/navigation', () => ({
  usePathname: vi.fn(() => '/assignments'),
  useRouter: vi.fn(() => ({ back: vi.fn(), push: vi.fn() })),
}))
vi.mock('@lolipay/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lolipay/api-client')>()
  return { ...actual, getAssignments: vi.fn(), getLpMe: vi.fn(), heartbeat: vi.fn().mockResolvedValue({ ok: true }) }
})

const AssignmentsPage = (await import('@/app/assignments/page')).default
const apiClient = await import('@lolipay/api-client')

const WARNING =
  'Do not send the rupiah yet. We could not refresh this order, so it may have changed. This page tries again by itself while it is open. Send only after this message is gone. Already sent it? Do not send it again, and keep your receipt.'

function order(overrides: Partial<Order> = {}): Order {
  return {
    id: 'o-1',
    trade_id: 't-1',
    user_address: 'GDCPLKM7CKTQSH7VM4BV3XXTYJB9SC6XTEST',
    lp_wallet: 'GBCTQ3PJVHQR7XKHSMXJHCWXBZBKLJZTEST',
    flow: 'WITHDRAW',
    rail: 'BANK',
    usdc_amount: '1000000000',
    fiat_amount: '1500000',
    fiat_currency: 'IDR',
    rate_snapshot: '15000',
    platform_fee_bps: 50,
    lp_fee_bps: 50,
    status: 'FUNDED',
    pay_deadline: 0,
    confirm_deadline: 0,
    refund_opens_at: Math.floor(Date.now() / 1000) + 3600,
    dispute_deadline: 0,
    expires_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
    payment_instructions: 'BCA 999 a/n Seller',
    ...overrides,
  }
}

function page() {
  return render(
    <TestProviders kit={fakeKit}>
      <AssignmentsPage />
    </TestProviders>,
  )
}

const shown = () => screen.queryByTestId('stale-order-warning')?.textContent ?? null
const refresh = () => queryClient.refetchQueries({ queryKey: ['assignments'] })

describe('a FUNDED withdrawal, where the provider pays the rupiah, when the list cannot refresh', () => {
  beforeEach(() => {
    queryClient.clear()
    vi.clearAllMocks()
    vi.mocked(apiClient.getLpMe).mockResolvedValue(null)
    onlineManager.setOnline(true)
  })
  afterEach(() => onlineManager.setOnline(true))

  it('shows no warning while the list is fresh', async () => {
    vi.mocked(apiClient.getAssignments).mockResolvedValue([{ order: order() }])
    page()
    await screen.findByText('BCA 999 a/n Seller')
    expect(shown()).toBeNull()
  })

  it('a failed refresh puts the warning in the card, above the amount and the account, and it goes when a refresh works', async () => {
    vi.mocked(apiClient.getAssignments).mockResolvedValueOnce([{ order: order() }])
    page()
    await screen.findByText('BCA 999 a/n Seller')

    vi.mocked(apiClient.getAssignments).mockRejectedValue(new Error('down'))
    await act(async () => {
      await refresh()
    })
    await waitFor(() => expect(shown()).toBe(WARNING))
    const warning = screen.getByTestId('stale-order-warning')
    expect(screen.getByText('BCA 999 a/n Seller')).toBeTruthy()
    const account = screen.getByText('BCA 999 a/n Seller')
    const amount = screen.getByText(/You pay/)
    expect(warning.compareDocumentPosition(amount) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(warning.compareDocumentPosition(account) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    vi.mocked(apiClient.getAssignments).mockResolvedValue([{ order: order() }])
    await act(async () => {
      await refresh()
    })
    await waitFor(() => expect(shown()).toBeNull())
  })

  it('offline: the paused refresh shows the warning, and coming back online clears it', async () => {
    vi.mocked(apiClient.getAssignments).mockResolvedValue([{ order: order() }])
    page()
    await screen.findByText('BCA 999 a/n Seller')

    act(() => onlineManager.setOnline(false))
    void refresh()
    await waitFor(() => expect(shown()).toBe(WARNING))

    act(() => onlineManager.setOnline(true))
    await waitFor(() => expect(shown()).toBeNull())
  })

  it('a top-up is not warned: the user pays the rupiah there, not the provider', async () => {
    vi.mocked(apiClient.getAssignments).mockResolvedValueOnce([{ order: order({ flow: 'TOP_UP' }) }])
    page()
    await screen.findByText(/Provide/)
    vi.mocked(apiClient.getAssignments).mockRejectedValue(new Error('down'))
    await act(async () => {
      await refresh()
    })
    await screen.findByText(/Assignments could not be loaded/)
    expect(shown()).toBeNull()
  })

  it('a withdrawal already marked as paid is not warned: no rupiah is left to send', async () => {
    vi.mocked(apiClient.getAssignments).mockResolvedValueOnce([{ order: order({ status: 'FIAT_PAID' }) }])
    page()
    await screen.findByText(/Waiting for seller to confirm/)
    vi.mocked(apiClient.getAssignments).mockRejectedValue(new Error('down'))
    await act(async () => {
      await refresh()
    })
    await screen.findByText(/Assignments could not be loaded/)
    expect(shown()).toBeNull()
  })

  it('a withdrawal with no account keeps its own do-not-pay card and is not given a second warning', async () => {
    vi.mocked(apiClient.getAssignments).mockResolvedValueOnce([{ order: order({ payment_instructions: undefined }) }])
    page()
    await screen.findByTestId('closed-heading')
    vi.mocked(apiClient.getAssignments).mockRejectedValue(new Error('down'))
    await act(async () => {
      await refresh()
    })
    await screen.findByText(/Assignments could not be loaded/)
    expect(shown()).toBeNull()
  })

  it('retries by itself every seven seconds with nobody pressing anything, and the warning goes', async () => {
    vi.useFakeTimers()
    try {
      vi.mocked(apiClient.getAssignments).mockResolvedValueOnce([{ order: order() }])
      page()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
      expect(screen.getByText('BCA 999 a/n Seller')).toBeTruthy()
      vi.mocked(apiClient.getAssignments).mockRejectedValueOnce(new Error('down'))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(7_000)
      })
      expect(shown()).toBe(WARNING)
      const calls = vi.mocked(apiClient.getAssignments).mock.calls.length
      vi.mocked(apiClient.getAssignments).mockResolvedValue([{ order: order() }])
      await act(async () => {
        await vi.advanceTimersByTimeAsync(7_000)
      })
      expect(vi.mocked(apiClient.getAssignments).mock.calls.length).toBe(calls + 1)
      expect(shown()).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('the Assign page card flips from the before text to the after text when the window ends, with no re-render by the test', async () => {
    vi.useFakeTimers()
    try {
      const end = Math.floor(Date.now() / 1000) + 10
      vi.mocked(apiClient.getAssignments).mockResolvedValue([
        { order: order({ payment_instructions: undefined, refund_opens_at: end }) },
      ])
      page()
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

  it('a list that is old when the page opens is warned about at once, and the warning goes when the answer arrives', async () => {
    vi.useFakeTimers()
    try {
      queryClient.setQueryData(['assignments'], [{ order: order() }], { updatedAt: Date.now() - 60_000 })
      let answer!: (v: unknown) => void
      vi.mocked(apiClient.getAssignments).mockReturnValue(new Promise((r) => (answer = r)) as never)
      page()
      expect(screen.getByText('BCA 999 a/n Seller')).toBeTruthy()
      expect(shown()).toBe(WARNING)
      await act(async () => {
        answer([{ order: order() }])
        await vi.advanceTimersByTimeAsync(50)
      })
      expect(shown()).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a fresh list becomes stale when no answer comes for about twenty seconds', async () => {
    vi.useFakeTimers()
    try {
      queryClient.setQueryData(['assignments'], [{ order: order() }], { updatedAt: Date.now() - 2_000 })
      vi.mocked(apiClient.getAssignments).mockReturnValue(new Promise(() => {}))
      page()
      expect(shown()).toBeNull()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(35_000)
      })
      expect(shown()).toBe(WARNING)
    } finally {
      vi.useRealTimers()
    }
  })

  it('no flash during ordinary seven second polling', async () => {
    vi.useFakeTimers()
    try {
      vi.mocked(apiClient.getAssignments).mockImplementation(async () => [{ order: order() }])
      page()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
      for (let t = 0; t < 120; t++) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1_000)
        })
        expect(shown(), `at ${t + 1}s`).toBeNull()
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('a warning raised while offline stays when the connection returns and the new request has not answered', async () => {
    vi.mocked(apiClient.getAssignments).mockResolvedValueOnce([{ order: order() }])
    page()
    await screen.findByText('BCA 999 a/n Seller')
    act(() => onlineManager.setOnline(false))
    vi.mocked(apiClient.getAssignments).mockReturnValue(new Promise(() => {}))
    void refresh()
    await waitFor(() => expect(shown()).toBe(WARNING))
    const calls = vi.mocked(apiClient.getAssignments).mock.calls.length
    act(() => onlineManager.setOnline(true))
    await waitFor(() => expect(vi.mocked(apiClient.getAssignments).mock.calls.length).toBe(calls + 1))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(screen.getByText('BCA 999 a/n Seller')).toBeTruthy()
    expect(shown()).toBe(WARNING)
  })

  it('compares the age with the clock at render, so a render after a frozen tab warns before the next tick', async () => {
    vi.useFakeTimers()
    try {
      queryClient.setQueryData(['assignments'], [{ order: order() }], { updatedAt: Date.now() - 2_000 })
      vi.mocked(apiClient.getAssignments).mockReturnValue(new Promise(() => {}))
      page()
      expect(shown()).toBeNull()
      vi.setSystemTime(Date.now() + 300_000)
      await act(async () => {
        queryClient.setQueryData(['assignments'], [{ order: order() }], { updatedAt: Date.now() - 25_000 })
        await vi.advanceTimersByTimeAsync(1)
      })
      expect(shown()).toBe(WARNING)
    } finally {
      vi.useRealTimers()
    }
  })
})
