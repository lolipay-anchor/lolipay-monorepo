import * as React from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { TestProviders, fakeKit } from './helpers'
import { queryClient } from '@/app/providers'
import { noteServerTime, resetClock } from '@/lib/clock'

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
  useRouter: vi.fn(() => ({ back: vi.fn(), push: vi.fn(), replace: vi.fn() })),
  usePathname: vi.fn(() => '/notifications'),
}))

const mockGetNotifications = vi.hoisted(() => vi.fn())
const mockMarkNotificationsRead = vi.hoisted(() => vi.fn(async () => ({})))

vi.mock('@lolipay/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lolipay/api-client')>()
  return {
    ...actual,
    getNotifications: mockGetNotifications,
    markNotificationsRead: mockMarkNotificationsRead,
  }
})

const { default: NotificationsPage } = await import('@/app/notifications/page')

const ADDR = 'GDCPLKM7CKTQSH7VM4BV3XXTYJB9SC6X'

function authed() {
  sessionStorage.setItem('lp_jwt', 'fake-jwt-token')
  sessionStorage.setItem('lp_addr', ADDR)
}

function makeNotif(overrides: Record<string, unknown> = {}) {
  return {
    id: 'n1',
    address: ADDR,
    orderId: 'o1',
    event: 'order.funded',
    title: 'Order funded',
    body: 'Your USDC has been locked in escrow.',
    read: false,
    createdAt: new Date().toISOString(),
    ...overrides,
  }
}

describe('NotificationsPage (LP)', () => {
  beforeEach(() => {
    sessionStorage.clear()
    queryClient.clear()
    mockGetNotifications.mockReset()
    mockGetNotifications.mockResolvedValue({ items: [], unread: 0 })
    mockMarkNotificationsRead.mockClear()
  })

  it('shows the exact empty-state copy', async () => {
    authed()
    render(
      <TestProviders kit={fakeKit}>
        <NotificationsPage />
      </TestProviders>,
    )
    expect(
      await screen.findByText(
        'No notifications yet. Order events from providers and operators land here.',
      ),
    ).toBeTruthy()
  })

  it('renders a fetched notification title and body, not an empty list', async () => {
    authed()
    mockGetNotifications.mockResolvedValue({
      items: [makeNotif({ title: 'Order funded', body: 'Your USDC is locked.' })],
      unread: 1,
    })

    render(
      <TestProviders kit={fakeKit}>
        <NotificationsPage />
      </TestProviders>,
    )

    expect(await screen.findByText('Order funded')).toBeTruthy()
    expect(screen.getByText('Your USDC is locked.')).toBeTruthy()
  })

  it('does not mark notifications read until the fetched list has been shown', async () => {
    authed()
    const pendingResolves: Array<(v: { items: unknown[]; unread: number }) => void> = []
    mockGetNotifications.mockImplementation(
      () =>
        new Promise((resolve) => {
          pendingResolves.push(resolve)
        }),
    )

    render(
      <TestProviders kit={fakeKit}>
        <NotificationsPage />
      </TestProviders>,
    )

    await waitFor(() => expect(mockGetNotifications).toHaveBeenCalled())
    expect(mockMarkNotificationsRead).not.toHaveBeenCalled()

    for (const resolve of pendingResolves) resolve({ items: [makeNotif()], unread: 1 })

    expect(await screen.findByText('Order funded')).toBeTruthy()
    await waitFor(() => expect(mockMarkNotificationsRead).toHaveBeenCalledTimes(1))
  })

  it('never marks notifications read when the list could not be fetched', async () => {
    authed()
    mockGetNotifications.mockRejectedValue(new Error('boom'))

    render(
      <TestProviders kit={fakeKit}>
        <NotificationsPage />
      </TestProviders>,
    )

    expect(await screen.findByText('Failed to load notifications.')).toBeTruthy()
    expect(mockMarkNotificationsRead).not.toHaveBeenCalled()
  })
})

const serverIs = (deltaMs: number) => {
  const sent = Date.now()
  noteServerTime(new Date(sent + deltaMs).toUTCString(), sent, sent)
}

describe('NotificationsPage (LP) ages', () => {
  beforeEach(() => {
    sessionStorage.clear()
    queryClient.clear()
    mockGetNotifications.mockReset()
  })
  afterEach(() => resetClock())

  it('a device 10 minutes fast prints just now for a notice the server stamped 30 seconds ago', async () => {
    serverIs(-600_000)
    sessionStorage.setItem('lp_addr', ADDR)
    mockGetNotifications.mockResolvedValue({ items: [makeNotif({ createdAt: new Date(Date.now() - 630_000).toISOString() })], unread: 0 })
    render(
      <TestProviders kit={fakeKit}>
        <NotificationsPage />
      </TestProviders>,
    )
    expect(await screen.findByText('just now')).toBeTruthy()
  })
})
