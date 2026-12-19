import * as React from 'react'
import { render, screen, waitFor, act, fireEvent, cleanup } from '@testing-library/react'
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
    getSlashTx: vi.fn(),
    getResolveTx: vi.fn(),
  }
})

import { defaultSubmit, OutcomeUnknown } from '@/app/orders/page'
const rpcMock = vi.hoisted(() => ({ send: vi.fn(), poll: vi.fn(), servers: [] as { httpClient: { defaults: Record<string, unknown> } }[] }))
vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-sdk')>()
  class Server { httpClient = { defaults: {} as Record<string, unknown> }; constructor() { rpcMock.servers.push(this) } sendTransaction = rpcMock.send; pollTransaction = rpcMock.poll }
  return { ...actual, rpc: { ...actual.rpc, Server }, TransactionBuilder: { ...actual.TransactionBuilder, fromXDR: () => ({ hash: () => ({ toString: () => 'abc' }), timeBounds: { maxTime: '1700000300' } }) } }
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
    expect(screen.getByTestId('orders-stale').textContent).toBe('Could not refresh the list. This is the last list that loaded, so it may be out of date. Reload the page to try again.')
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
    expect(screen.getByTestId('slash-unit').textContent).toBe('Type 10000000 for 1 USDC (a 1 and seven zeros), with no decimal point. Check the amount in USDC on the Recover button before you press it.')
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

describe('the list, part three', () => {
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
    vi.mocked(apiClient.getSlashTx).mockResolvedValue({ xdr: 'X', networkPassphrase: 'N' } as never)
    rpcMock.send.mockReset()
  })
  const OPEN = { ...DISPUTED, settled_at: SETTLED_AT, settled_status: 'REFUNDED', resolution: 'released' }
  const mount = () => render(<TestProviders kit={fakeKit}><OrdersPage /></TestProviders>)
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 60)) })
  const later = <T,>(v: T, ms: number) => new Promise<T>((r) => setTimeout(() => r(v), ms))

  it('never says no orders were found while the older-disputes query failed, and says so instead', async () => {
    vi.mocked(apiClient.getAdminOrders).mockImplementation((async (_c: unknown, status?: string) => {
      if (status === 'DISPUTED') throw new Error('boom')
      return []
    }) as never)
    mount()
    expect((await screen.findByTestId('orders-older-failed')).textContent).toBe('Could not load the full list of disputes. Reload the page to try again.')
    expect(screen.queryByText(/No orders found|No open disputes found/)).toBeNull()
    expect(screen.queryByTestId('orders-stale')).toBeNull()
  })

  it('shows the newest-50 note above a list that has orders', async () => {
    vi.mocked(apiClient.getAdminOrders).mockResolvedValue([OPEN] as never)
    mount()
    expect((await screen.findByTestId('orders-newest-50')).textContent).toBe('Decided disputes do not show here. Look for them under RELEASED or REFUNDED, which each show only the newest 50 orders. Unconfirmed disputes show here only if the order is among the newest 50 of all orders.')
  })

  it('shows no empty message beside the stale notice when a refresh of an empty list failed', async () => {
    vi.mocked(apiClient.getAdminOrders).mockResolvedValue([] as never)
    mount()
    await screen.findByText(/No open disputes found/)
    vi.mocked(apiClient.getAdminOrders).mockImplementation((async (_c: unknown, status?: string) => {
      if (status === 'DISPUTED') return []
      throw new Error('boom')
    }) as never)
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ['adminOrders'] }) }); await settle()
    expect(screen.getByTestId('orders-stale')).toBeTruthy()
    expect(screen.queryByText(/No orders found|No open disputes found/)).toBeNull()
  })

  it('shows no empty message while the older-disputes query is still loading', async () => {
    vi.mocked(apiClient.getAdminOrders).mockImplementation((async (_c: unknown, status?: string) => (status === 'DISPUTED' ? new Promise(() => {}) : [])) as never)
    mount()
    await settle()
    expect(screen.queryByText(/No orders found|No open disputes found/)).toBeNull()
    expect(screen.getByText('Loading…')).toBeTruthy()
  })

  it('uses the DISPUTED wording, with the newest-50 limit, when nothing is open', async () => {
    vi.mocked(apiClient.getAdminOrders).mockResolvedValue([] as never)
    mount()
    expect((await screen.findByText(/No open disputes found/)).textContent).toBe('No open disputes found. Decided disputes do not show here. Look for them under RELEASED or REFUNDED, which each show only the newest 50 orders. Unconfirmed disputes show here only if the order is among the newest 50 of all orders.')
  })

  it('says a failed refresh of either list in the stale notice, and keeps older disputes on screen', async () => {
    vi.mocked(apiClient.getAdminOrders).mockResolvedValue([OPEN] as never)
    mount()
    await screen.findByTestId('slash-amount')
    vi.mocked(apiClient.getAdminOrders).mockImplementation((async (_c: unknown, status?: string) => {
      if (status === 'DISPUTED') throw new Error('boom')
      return [OPEN]
    }) as never)
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ['adminOrders'] }) }); await settle()
    expect(screen.getByTestId('orders-stale')).toBeTruthy()
    expect(screen.queryByTestId('orders-older-failed')).toBeNull()
    expect(screen.getByTestId('slash-amount')).toBeTruthy()
  })

  it('the more recently fetched copy of an order wins, whichever list it came from', async () => {
    const a = { ...OPEN, dispute_reason: 'PAID_WRONG_AMOUNT' }
    const b = { ...OPEN, dispute_reason: 'WRONG_AMOUNT' }
    vi.mocked(apiClient.getAdminOrders).mockImplementation((async (_c: unknown, status?: string) => (status === 'DISPUTED' ? later([b], 80) : [a])) as never)
    mount()
    await waitFor(() => expect(screen.getByText(/Wrong amount/)).toBeTruthy())
    expect(screen.queryByText(/Paid the wrong amount/)).toBeNull()
    queryClient.clear()
    cleanup()
    vi.mocked(apiClient.getAdminOrders).mockImplementation((async (_c: unknown, status?: string) => (status === 'DISPUTED' ? [b] : later([a], 80))) as never)
    mount()
    await waitFor(() => expect(screen.getByText(/Paid the wrong amount/)).toBeTruthy())
    expect(screen.queryByText(/Wrong amount/)).toBeNull()
  })
})

describe('the verdict panel reads the same network answers', () => {
  const NOT_YET = 'The network did not take this transaction yet. This can happen while an earlier one from this wallet is still being processed. Wait 5 minutes, reload this page and check what has changed before you try again.'
  const REJECTED = 'The network rejected this transaction, so it moved no USDC and changed nothing on this trade. Reload this page and check what has changed before you try once more. If it is rejected again, do not press again until you have checked two things: your wallet signs with the address you signed in with, and that address has enough XLM for the fee. If both are right, report this message.'
  it.each([['TRY_AGAIN_LATER', NOT_YET], ['ERROR', REJECTED]])('%s shows its sentence', async (status, message) => {
    vi.clearAllMocks()
    vi.mocked(apiClient.getResolveTx).mockResolvedValue({ xdr: 'X', networkPassphrase: 'N' } as never)
    rpcMock.send.mockResolvedValue({ status, hash: 'abc' })
    const { ResolveActions } = await import('@/app/orders/page')
    render(<TestProviders kit={fakeKit}><ResolveActions order={{ ...DISPUTED, settled_at: null } as never} onResolved={vi.fn()} /></TestProviders>)
    fireEvent.click(screen.getByTestId('resolve-release'))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(message))
  })
})

describe('defaultSubmit', () => {
  const HASH = 'abc'
  beforeEach(() => {
    rpcMock.send.mockReset()
    rpcMock.poll.mockReset()
    rpcMock.send.mockResolvedValue({ status: 'PENDING', hash: HASH })
  })

  it('polls the hash computed from the signed transaction and returns SUCCESS', async () => {
    rpcMock.poll.mockResolvedValue({ status: 'SUCCESS' })
    const out = await defaultSubmit('xdr', 'pass')
    expect(out.status).toBe('SUCCESS')
    expect(rpcMock.poll).toHaveBeenCalledWith(HASH, expect.anything())
  })

  it('treats a different hash from the RPC as an unknown outcome and never polls it', async () => {
    rpcMock.send.mockResolvedValue({ status: 'PENDING', hash: 'other' })
    await expect(defaultSubmit('xdr', 'pass')).rejects.toBeInstanceOf(OutcomeUnknown)
    expect(rpcMock.poll).not.toHaveBeenCalled()
  })

  it('returns UNCONFIRMED, when the network still has no answer', async () => {
    rpcMock.send.mockResolvedValue({ status: 'PENDING', hash: 'abc' })
    rpcMock.poll.mockResolvedValue({ status: 'NOT_FOUND' })
    expect(await defaultSubmit('xdr', 'pass')).toEqual({ status: 'UNCONFIRMED' })
  })

  it('polls the hash for 20 attempts', async () => {
    rpcMock.send.mockResolvedValue({ status: 'PENDING', hash: 'abc' })
    rpcMock.poll.mockResolvedValue({ status: 'SUCCESS' })
    await defaultSubmit('xdr', 'pass')
    expect(rpcMock.poll).toHaveBeenCalledWith('abc', { attempts: 20 })
  })

  it.each([[503, true], [500, true], [400, false], [404, false]])('a send refused with HTTP %i is unknown: %s', async (status, unknown) => {
    rpcMock.send.mockRejectedValue(Object.assign(new Error('http'), { response: { status } }))
    const err = await defaultSubmit('xdr', 'pass').catch((e: unknown) => e)
    expect(err instanceof OutcomeUnknown).toBe(unknown)
  })

  it('sets the 15 second timeout on the server it sends with', async () => {
    rpcMock.send.mockResolvedValue({ status: 'PENDING', hash: 'abc' })
    rpcMock.poll.mockResolvedValue({ status: 'SUCCESS' })
    await defaultSubmit('xdr', 'pass')
    expect(rpcMock.servers.at(-1)?.httpClient.defaults.timeout).toBe(15000)
  })

  it('names the result code of any other refusal, and the closed window', async () => {
    rpcMock.send.mockResolvedValue({ status: 'ERROR', hash: 'abc', errorResult: { result: { type: 'txBadSeq' } } })
    expect(((await defaultSubmit('xdr', 'pass').catch((e: unknown) => e)) as Error).message).toBe('The network rejected this transaction, so it moved no USDC and changed nothing on this trade. Reload this page and check what has changed before you try once more. If it is rejected again, do not press again until you have checked two things: your wallet signs with the address you signed in with, and that address has enough XLM for the fee. If both are right, report this message. Code: txBadSeq.')
    rpcMock.send.mockResolvedValue({ status: 'ERROR', hash: 'abc' })
    expect(((await defaultSubmit('xdr', 'pass').catch((e: unknown) => e)) as Error).message).toBe('The network rejected this transaction, so it moved no USDC and changed nothing on this trade. Reload this page and check what has changed before you try once more. If it is rejected again, do not press again until you have checked two things: your wallet signs with the address you signed in with, and that address has enough XLM for the fee. If both are right, report this message.')
    rpcMock.send.mockResolvedValue({ status: 'SOMETHING', hash: 'abc' })
    expect(((await defaultSubmit('xdr', 'pass').catch((e: unknown) => e)) as Error).message).toBe('Submission failed (SOMETHING)')
    rpcMock.send.mockResolvedValue({ status: 'ERROR', hash: 'abc', errorResult: { result: { type: 'txTooLate' } } })
    expect(((await defaultSubmit('xdr', 'pass').catch((e: unknown) => e)) as Error).message).toBe('This transaction expired before it reached the network. Try again to get a fresh one.')
  })

  it('treats a failed status read after PENDING as an unknown outcome, never as a failure', async () => {
    rpcMock.poll.mockRejectedValue(new Error('Network Error'))
    await expect(defaultSubmit('xdr', 'pass')).rejects.toBeInstanceOf(OutcomeUnknown)
  })

  it('treats DUPLICATE as an unknown outcome', async () => {
    rpcMock.send.mockResolvedValue({ status: 'DUPLICATE', hash: HASH })
    await expect(defaultSubmit('xdr', 'pass')).rejects.toBeInstanceOf(OutcomeUnknown)
  })

  it('treats a lost reply to the send as an unknown outcome', async () => {
    rpcMock.send.mockRejectedValue(new Error('timeout of 15000ms exceeded'))
    await expect(defaultSubmit('xdr', 'pass')).rejects.toBeInstanceOf(OutcomeUnknown)
  })

  it.each([
    ['TRY_AGAIN_LATER', 'The network did not take this transaction yet. This can happen while an earlier one from this wallet is still being processed. Wait 5 minutes, reload this page and check what has changed before you try again.'],
    ['ERROR', 'The network rejected this transaction, so it moved no USDC and changed nothing on this trade. Reload this page and check what has changed before you try once more. If it is rejected again, do not press again until you have checked two things: your wallet signs with the address you signed in with, and that address has enough XLM for the fee. If both are right, report this message.'],
  ])('answers %s with its own sentence and a plain error, never an unknown outcome', async (status, message) => {
    rpcMock.send.mockResolvedValue({ status, hash: HASH })
    const err = await defaultSubmit('xdr', 'pass').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect(err).not.toBeInstanceOf(OutcomeUnknown)
    expect((err as Error).message).toBe(message)
  })


  it('says FAILED in the exact sentence, and only for the FAILED status', async () => {
    rpcMock.poll.mockResolvedValue({ status: 'FAILED' })
    await expect(defaultSubmit('xdr', 'pass')).rejects.toThrow('The transaction failed on the network. It moved no USDC and changed nothing on this trade.')
  })
})
