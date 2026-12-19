import * as React from 'react'
import { render, screen, waitFor, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { TestProviders, fakeKit } from './helpers'
import { onlineManager } from '@tanstack/react-query'
import { queryClient } from '@/app/providers'
import { provider } from './identity-fixtures'

vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))
vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...props}>{children}</a>
  ),
}))
vi.mock('next/navigation', () => ({
  usePathname: vi.fn(() => '/assignments'),
  useRouter: vi.fn(() => ({ back: vi.fn() })),
}))
vi.mock('@lolipay/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lolipay/api-client')>()
  return {
    ...actual,
    getAssignments: vi.fn(),
    getLpMe: vi.fn(),
    getNotifications: vi.fn().mockResolvedValue({ items: [], unread: 0 }),
  }
})

const AssignmentsPage = (await import('@/app/assignments/page')).default
const apiClient = await import('@lolipay/api-client')

const A =
  'No assignments right now. New ones appear here by themselves. The Dashboard shows whether anything is still missing.'
const B =
  'No assignments right now, and orders are not being sent to you. See "Ready to receive orders" on the Dashboard.'
const C = 'No assignments right now. This page could not check whether orders can be sent to you.'
const D = 'Assignments could not be loaded. This page tries again by itself.'
const LOADING = 'No assignments right now.'

function mount() {
  return render(
    <TestProviders kit={fakeKit}>
      <AssignmentsPage />
    </TestProviders>,
  )
}

const empty = () => screen.getByTestId('assignments-empty').textContent

describe('the empty assignments list says whether orders are being sent', () => {
  beforeEach(() => {
    queryClient.clear()
    vi.clearAllMocks()
    vi.mocked(apiClient.getAssignments).mockResolvedValue([])
  })

  it('A: matchable and fresh', async () => {
    vi.mocked(apiClient.getLpMe).mockResolvedValue(provider({ matchable: true }))
    mount()
    await waitFor(() => expect(empty()).toBe(A))
  })

  it('B: not matchable', async () => {
    vi.mocked(apiClient.getLpMe).mockResolvedValue(provider({ matchable: false }))
    mount()
    await waitFor(() => expect(empty()).toBe(B))
  })

  it('C: the provider read failed', async () => {
    vi.mocked(apiClient.getLpMe).mockRejectedValue(new Error('down'))
    mount()
    await waitFor(() => expect(empty()).toBe(C))
  })

  it('while the provider read is loading: only the short sentence', async () => {
    vi.mocked(apiClient.getLpMe).mockReturnValue(new Promise(() => {}))
    mount()
    await waitFor(() => expect(empty()).toBe(LOADING))
  })

  it('D: the assignments request failed, with the alert and no empty-state sentence', async () => {
    vi.mocked(apiClient.getAssignments).mockRejectedValue(new Error('down'))
    vi.mocked(apiClient.getLpMe).mockResolvedValue(provider({ matchable: true }))
    mount()
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(D))
    expect(screen.queryByTestId('assignments-empty')).toBeNull()
  })
})

describe('an old matchable true counts as could not check', () => {
  beforeEach(() => {
    queryClient.clear()
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.mocked(apiClient.getAssignments).mockResolvedValue([])
  })
  afterEach(() => {
    onlineManager.setOnline(true)
    vi.useRealTimers()
  })

  it('A turns into the short sentence once the provider read is older than 120 seconds and no read has failed', async () => {
    vi.mocked(apiClient.getLpMe).mockResolvedValueOnce(provider({ matchable: true }))
    vi.mocked(apiClient.getLpMe).mockReturnValue(new Promise(() => {}))
    mount()
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(empty()).toBe(A)
    for (let i = 0; i < 13; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(empty()).toBe(LOADING)
  })

  it('an old answer that said not matchable never repeats itself as B once it is old', async () => {
    vi.mocked(apiClient.getLpMe).mockResolvedValueOnce(provider({ matchable: false }))
    vi.mocked(apiClient.getLpMe).mockReturnValue(new Promise(() => {}))
    mount()
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(empty()).toBe(B)
    for (let i = 0; i < 13; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(empty()).toBe(LOADING)
  })

  it('C once the provider read has failed', async () => {
    vi.mocked(apiClient.getLpMe).mockResolvedValueOnce(provider({ matchable: true }))
    vi.mocked(apiClient.getLpMe).mockRejectedValue(new Error('down'))
    mount()
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(empty()).toBe(A)
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000) })
    expect(empty()).toBe(C)
  })

  it('D replaces the empty sentence while the browser is offline and polling is paused, and the page recovers by itself', async () => {
    vi.mocked(apiClient.getLpMe).mockResolvedValue(provider({ matchable: true }))
    mount()
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(empty()).toBe(A)
    onlineManager.setOnline(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000) })
    expect(screen.getByRole('alert').textContent).toBe(D)
    expect(screen.queryByTestId('assignments-empty')).toBeNull()
    onlineManager.setOnline(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000) })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(empty()).toBe(A)
  })
})

describe('the load-failure message does not blink while a retry is in flight', () => {
  beforeEach(() => {
    queryClient.clear()
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.mocked(apiClient.getLpMe).mockResolvedValue(provider({ matchable: true }))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('D stays on screen when the first read failed and the next one is still pending', async () => {
    vi.mocked(apiClient.getAssignments).mockRejectedValueOnce(new Error('down'))
    vi.mocked(apiClient.getAssignments).mockReturnValue(new Promise(() => {}))
    mount()
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(screen.getByRole('alert').textContent).toBe(D)
    await act(async () => { await vi.advanceTimersByTimeAsync(7_500) })
    expect(vi.mocked(apiClient.getAssignments)).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('alert').textContent).toBe(D)
    expect(screen.queryByText(/Loading assignments/)).toBeNull()
  })

  it('an empty list that loads, then fails, then recovers: A, then D without the empty sentence, then A again', async () => {
    const reads = vi.mocked(apiClient.getAssignments)
    reads.mockReset()
    reads.mockResolvedValueOnce([])
    reads.mockRejectedValueOnce(new Error('down'))
    reads.mockResolvedValue([])
    mount()
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(empty()).toBe(A)
    await act(async () => { await vi.advanceTimersByTimeAsync(7_500) })
    expect(screen.getByRole('alert').textContent).toBe(D)
    expect(screen.queryByTestId('assignments-empty')).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(7_000) })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(empty()).toBe(A)
  })

  it('keeps polling the provider read while the tab is in the background', async () => {
    vi.mocked(apiClient.getAssignments).mockResolvedValue([])
    mount()
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    const observers = queryClient.getQueryCache().find({ queryKey: ['lpMe'] })?.observers ?? []
    expect(observers.length).toBeGreaterThan(0)
    expect(observers.every((o) => o.options.refetchIntervalInBackground === true)).toBe(true)
  })
})
