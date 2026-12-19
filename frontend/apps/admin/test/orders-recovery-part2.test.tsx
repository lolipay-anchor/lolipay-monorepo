import * as React from 'react'
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react'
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
  useSearchParams: vi.fn(() => ({ get: (k: string) => (k === 'status' ? 'DISPUTED' : null) })),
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

import { waitForTx, defaultSubmit } from '@/app/orders/page'
const rpcMock = vi.hoisted(() => ({ send: vi.fn(), get: vi.fn() }))
vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-sdk')>()
  class Server { sendTransaction = rpcMock.send; getTransaction = rpcMock.get }
  return { ...actual, rpc: { ...actual.rpc, Server }, TransactionBuilder: { ...actual.TransactionBuilder, fromXDR: () => ({}) } }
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


describe('recovery panel and list, part two', () => {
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
    vi.mocked(apiClient.getSlashState).mockResolvedValue({ trade_amount: '50000000', recovered: '0', remaining: '50000000', slash_deadline: Math.floor(Date.now() / 1000) + 7200, liability_established: true } as never)
  })
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 50)) })
  const refresh = async () => { await act(async () => { await queryClient.invalidateQueries({ queryKey: ['adminOrders'] }) }); await settle() }
  const mount = () => render(<TestProviders kit={fakeKit}><OrdersPage /></TestProviders>)
  const amt = () => screen.getByTestId('slash-amount') as HTMLInputElement
  const OPEN = { ...DISPUTED, settled_at: SETTLED_AT, settled_status: 'REFUNDED', resolution: 'released' }
  const TWO = { ...OPEN, id: 'order-2', trade_id: 'trade-two' }

  it('keeps the list on screen and says so when a background refresh fails', async () => {
    vi.mocked(apiClient.getAdminOrders).mockResolvedValueOnce([OPEN] as never).mockResolvedValueOnce([OPEN] as never)
    mount()
    await screen.findByTestId('slash-amount'); await settle()
    fireEvent.change(amt(), { target: { value: '10000000' } })
    vi.mocked(apiClient.getAdminOrders).mockRejectedValue(new Error('boom'))
    await refresh()
    expect(amt().value).toBe('10000000')
    expect(screen.getByTestId('orders-stale').textContent).toBe('Could not refresh the list. Showing the last list that loaded.')
    expect(screen.queryByText('Failed to load orders. Please try again.')).toBeNull()
  })

  it('still shows the plain failure message when nothing has loaded yet', async () => {
    vi.mocked(apiClient.getAdminOrders).mockRejectedValue(new Error('boom'))
    mount()
    expect(await screen.findByText('Failed to load orders. Please try again.')).toBeTruthy()
    expect(screen.queryByTestId('orders-stale')).toBeNull()
  })

  it('also asks for DISPUTED orders by status, so an old open dispute is not lost behind the newest 50', async () => {
    vi.mocked(apiClient.getAdminOrders).mockImplementation((async (_c: unknown, status?: string) => (status === 'DISPUTED' ? [OPEN, TWO] : [OPEN])) as never)
    mount()
    await waitFor(() => expect(screen.getAllByTestId('slash-amount')).toHaveLength(2))
    expect(vi.mocked(apiClient.getAdminOrders).mock.calls.some((c) => c[1] === 'DISPUTED')).toBe(true)
    expect(screen.getAllByTestId('slash-amount')).toHaveLength(2)
  })

  it('puts nothing in the field when the panel comes back after the order left the list', async () => {
    vi.mocked(apiClient.getAdminOrders).mockResolvedValue([OPEN] as never)
    mount()
    await screen.findByTestId('slash-amount'); await settle()
    fireEvent.change(amt(), { target: { value: '10000000' } })
    vi.mocked(apiClient.getAdminOrders).mockResolvedValue([] as never)
    await refresh()
    expect(screen.queryByTestId('slash-amount')).toBeNull()
    vi.mocked(apiClient.getAdminOrders).mockResolvedValue([OPEN] as never)
    await refresh()
    expect(amt().value).toBe('')
    expect((screen.getByTestId('slash-submit') as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows the amount on the button and a visible unit next to the field', async () => {
    vi.mocked(apiClient.getAdminOrders).mockResolvedValue([OPEN] as never)
    mount()
    await screen.findByTestId('slash-amount'); await settle()
    expect(screen.getByTestId('slash-submit').textContent).toBe('Recover')
    fireEvent.change(amt(), { target: { value: '12345678' } })
    expect(screen.getByTestId('slash-submit').textContent).toBe('Recover 1.2345678 USDC')
    expect(screen.getByTestId('slash-submit').getAttribute('aria-label')).toBe('Recover 1.2345678 USDC from bond')
    expect(screen.getByTestId('slash-unit').textContent).toBe('base units of USDC, 10000000 = 1 USDC')
  })

  it('marks the field invalid and described by the notice when the amount is over what is left', async () => {
    vi.mocked(apiClient.getAdminOrders).mockResolvedValue([OPEN] as never)
    mount()
    await screen.findByTestId('slash-amount'); await settle()
    expect(amt().getAttribute('aria-invalid')).toBe('false')
    expect(document.getElementById(amt().getAttribute('aria-describedby') ?? '')?.getAttribute('data-testid')).toBe('slash-unit')
    fireEvent.change(amt(), { target: { value: '99999999' } })
    expect(amt().getAttribute('aria-invalid')).toBe('true')
    expect(document.getElementById(amt().getAttribute('aria-describedby') ?? '')?.getAttribute('data-testid')).toBe('slash-over')
  })
})

describe('waitForTx', () => {
  const noSleep = async () => {}
  it('waits while the network answers NOT_FOUND and returns on SUCCESS', async () => {
    const getTransaction = vi.fn().mockResolvedValueOnce({ status: 'NOT_FOUND' }).mockResolvedValueOnce({ status: 'NOT_FOUND' }).mockResolvedValue({ status: 'SUCCESS' })
    expect(await waitForTx({ getTransaction }, 'h', noSleep)).toBe('SUCCESS')
    expect(getTransaction).toHaveBeenCalledTimes(3)
  })
  it('throws when the network reports FAILED', async () => {
    const getTransaction = vi.fn().mockResolvedValue({ status: 'FAILED' })
    await expect(waitForTx({ getTransaction }, 'h', noSleep)).rejects.toThrow('The transaction failed on the network.')
  })
  it('gives up with UNCONFIRMED after the last try, without throwing', async () => {
    const getTransaction = vi.fn().mockResolvedValue({ status: 'NOT_FOUND' })
    expect(await waitForTx({ getTransaction }, 'h', noSleep)).toBe('UNCONFIRMED')
    expect(getTransaction).toHaveBeenCalledTimes(20)
  })
})

describe('defaultSubmit', () => {
  it('does not return until the network has the transaction', async () => {
    rpcMock.send.mockResolvedValue({ status: 'PENDING', hash: 'abc' })
    rpcMock.get.mockResolvedValue({ status: 'SUCCESS' })
    await defaultSubmit('xdr', 'pass')
    expect(rpcMock.get).toHaveBeenCalledWith('abc')
  })
})
