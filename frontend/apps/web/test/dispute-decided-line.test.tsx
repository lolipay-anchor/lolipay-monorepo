import * as React from 'react'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TestProviders, fakeKit } from './helpers'
import { queryClient } from '@/app/providers'

vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), back: vi.fn() }) }))

const mockGetOrder = vi.hoisted(() => vi.fn())
const mockPostDispute = vi.hoisted(() => vi.fn())

vi.mock('@lolipay/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lolipay/api-client')>()
  return { ...actual, getOrder: mockGetOrder, postDispute: mockPostDispute }
})

const { OrderStatus } = await import('@/components/OrderStatus')
type SubmitFn = import('@/hooks/useSignOrderTx').SubmitFn

const ORDER = {
  id: 'ord-w', trade_id: 'tr-w', user_address: 'GDXXX', lp_wallet: 'GDYYY',
  flow: 'WITHDRAW' as const, rail: 'BANK' as const,
  usdc_amount: '200000000', fiat_amount: '3652000', fiat_currency: 'IDR',
  rate_snapshot: '18260', platform_fee_bps: 30, lp_fee_bps: 120,
  status: 'RELEASED' as const,
  pay_deadline: 0, confirm_deadline: 0, dispute_deadline: 0,
  expires_at: new Date(Date.now() + 3600000).toISOString(),
  created_at: new Date().toISOString(),
}

const FIRST = 'A dispute was opened on this order before, by you or by someone else, and it has been decided.'
const WITH_BUTTON = `${FIRST} After an order is settled, you can open one dispute on it only if the USDC did not go to your wallet. If you have already opened yours, you cannot open another.`
const AT = '2026-12-20T00:00:00Z'
const AT2 = '2026-12-20T00:10:00Z'
const open = () => ({ post_settle_dispute_until: new Date(Date.now() + 3600_000).toISOString() })

function mount(submit: SubmitFn = vi.fn() as unknown as SubmitFn) {
  render(
    <TestProviders>
      <OrderStatus id="ord-w" submitFn={submit} />
    </TestProviders>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  queryClient.clear()
})

describe('the permanent line on a settled order that had a dispute', () => {
  it.each([
    ['RELEASED', { dispute_at: AT }],
    ['REFUNDED', { dispute_at: AT, flow: 'TOP_UP' }],
    ['RELEASED', { resolution: 'RELEASE' }],
  ])('%s with %o, button shown: the full line, beside the button', async (status, extra) => {
    mockGetOrder.mockResolvedValue({ ...ORDER, status, ...open(), ...extra })
    mount()
    expect(await screen.findByTestId('dispute-decided-line')).toHaveTextContent(WITH_BUTTON)
    expect(screen.getByTestId('open-dispute')).toBeTruthy()
  })

  it('no button: only the first sentence', async () => {
    mockGetOrder.mockResolvedValue({ ...ORDER, dispute_at: AT })
    mount()
    expect((await screen.findByTestId('dispute-decided-line')).textContent).toBe(FIRST)
    expect(screen.queryByTestId('open-dispute')).toBeNull()
  })

  it('no dispute on record: no line', async () => {
    mockGetOrder.mockResolvedValue({ ...ORDER, ...open() })
    mount()
    await screen.findByTestId('open-dispute')
    expect(screen.queryByTestId('dispute-decided-line')).toBeNull()
  })

  it('not settled: no line', async () => {
    mockGetOrder.mockResolvedValue({ ...ORDER, status: 'FIAT_PAID', dispute_at: AT })
    mount()
    await screen.findByTestId('open-dispute')
    expect(screen.queryByTestId('dispute-decided-line')).toBeNull()
  })
})

describe('settled, then the reply is settled with a new dispute_at', () => {
  it('the wallet is not asked, and the permanent line gives way to the stopped line', async () => {
    mockGetOrder.mockResolvedValue({ ...ORDER, dispute_at: AT, ...open() })
    mockPostDispute.mockImplementation(async () => ({
      order: { ...ORDER, dispute_at: AT2, ...open() },
      dispute_tx: { xdr: 'X', networkPassphrase: 'np' },
    }))
    const submit = vi.fn() as unknown as SubmitFn
    mount(submit)
    fireEvent.click(await screen.findByTestId('open-dispute'))
    fireEvent.click(await screen.findByTestId('dispute-reason-PAYMENT_NOT_RECEIVED'))
    fireEvent.change(screen.getByTestId('dispute-note'), { target: { value: 'never arrived' } })
    fireEvent.click(screen.getByTestId('dispute-submit'))
    await waitFor(() => expect(screen.getByTestId('dispute-gone')).toBeTruthy())
    expect(screen.queryByTestId('dispute-decided-line')).toBeNull()
    expect(fakeKit.signTransaction).not.toHaveBeenCalled()
    expect(submit).not.toHaveBeenCalled()
  })
})

describe('the support line on a settled order with no dispute button', () => {
  it.each([['RELEASED'], ['REFUNDED']])('%s: names the case and the address', async (status) => {
    mockGetOrder.mockResolvedValue({ ...ORDER, status })
    mount()
    expect(await screen.findByTestId('support-line')).toHaveTextContent(
      'If something is wrong with this order, write to support@lolipay.app and name case #ORD-W.',
    )
    expect(screen.queryByTestId('open-dispute')).toBeNull()
  })

  it.each([
    ['CANCELLED', 'Order cancelled'],
    ['EXPIRED', 'Order expired'],
    ['DISPUTED', 'Dispute open — under review'],
  ])('%s: no support line', async (status, anchor) => {
    mockGetOrder.mockResolvedValue({ ...ORDER, status })
    mount()
    expect(await screen.findByText(anchor)).toBeTruthy()
    expect(screen.queryByTestId('support-line')).toBeNull()
  })

  it('non-holder whose window has closed: support line, no button', async () => {
    mockGetOrder.mockResolvedValue({
      ...ORDER,
      post_settle_dispute_until: new Date(Date.now() - 3600_000).toISOString(),
    })
    mount()
    expect(await screen.findByTestId('support-line')).toHaveTextContent(
      'If something is wrong with this order, write to support@lolipay.app and name case #ORD-W.',
    )
    expect(screen.queryByTestId('open-dispute')).toBeNull()
  })

  it('not shown beside the Open dispute button', async () => {
    mockGetOrder.mockResolvedValue({ ...ORDER, ...open() })
    mount()
    await screen.findByTestId('open-dispute')
    expect(screen.queryByTestId('support-line')).toBeNull()
  })
})
