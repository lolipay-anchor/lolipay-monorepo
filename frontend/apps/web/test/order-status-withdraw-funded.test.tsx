import * as React from 'react'
import { render, screen } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TestProviders, fakeKit } from './helpers'
import { makeFakeSocket } from './realtime-helpers'
import { formatIDR } from '@/lib/money'
import type { Order } from '@lolipay/api-client'

vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))
vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...props}>{children}</a>
  ),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), back: vi.fn() }) }))

const mockIo = vi.hoisted(() => vi.fn())
vi.mock('socket.io-client', () => ({ io: mockIo }))
const mockGetOrder = vi.hoisted(() => vi.fn())

vi.mock('@lolipay/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lolipay/api-client')>()
  return { ...actual, getOrder: mockGetOrder }
})

const { OrderStatus } = await import('@/components/OrderStatus')

const NOW = Math.floor(Date.now() / 1000)
const REFUND_OPENS_AT = NOW + 7200

const ORDER = {
  id: 'ord-wf-1',
  trade_id: 'tr-1',
  user_address: 'GDXXX',
  lp_wallet: 'GDYYY',
  flow: 'WITHDRAW',
  rail: 'BANK',
  usdc_amount: '1000000000',
  fiat_amount: '1600000',
  fiat_currency: 'IDR',
  rate_snapshot: '16000',
  platform_fee_bps: 30,
  lp_fee_bps: 120,
  status: 'FUNDED',
  pay_deadline: NOW + 3600,
  confirm_deadline: REFUND_OPENS_AT,
  refund_opens_at: REFUND_OPENS_AT,
  dispute_deadline: NOW + 86400,
  expires_at: new Date(Date.now() + 3600000).toISOString(),
  created_at: new Date().toISOString(),
} as Order

let lastSocket: ReturnType<typeof makeFakeSocket>

function when(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  })
}

function mount(order: Order) {
  mockGetOrder.mockResolvedValue(order)
  render(
    <TestProviders kit={fakeKit}>
      <OrderStatus id="ord-wf-1" />
    </TestProviders>,
  )
}

describe('OrderStatus: withdrawal FUNDED', () => {
  beforeEach(() => {
    sessionStorage.clear()
    sessionStorage.setItem('lp_jwt', 'fake-jwt-token')
    sessionStorage.setItem('lp_addr', 'GDXXX')
    mockIo.mockReset()
    mockGetOrder.mockReset()
    lastSocket = makeFakeSocket()
    mockIo.mockImplementation(() => lastSocket)
  })

  it('says the USDC is locked, the amount not yet marked as sent, and until when the refund can happen', async () => {
    mount(ORDER)
    const amount = formatIDR(1600000)
    expect(
      await screen.findByText(
        `Your USDC is locked. The provider has not marked ${amount} as sent to your bank yet. If that does not happen by ${when(REFUND_OPENS_AT + 1)}, your USDC can go back to your wallet.`,
      ),
    ).toBeTruthy()
    expect(screen.queryByText(/Waiting for the merchant to pay/)).toBeNull()
  })

  it('drops the time clause when the API serves no refund time', async () => {
    mount({ ...ORDER, refund_opens_at: undefined } as unknown as Order)
    const amount = formatIDR(1600000)
    expect(
      await screen.findByText(
        `Your USDC is locked. The provider has not marked ${amount} as sent to your bank yet. If that does not happen in time, your USDC can go back to your wallet.`,
      ),
    ).toBeTruthy()
    expect(screen.queryByText(/Invalid Date|undefined|NaN/)).toBeNull()
    expect(screen.queryByText('Refund open')).toBeNull()
  })

  it('does not call the merchant late thirty seconds before the deadline', async () => {
    mount({ ...ORDER, refund_opens_at: NOW + 30, confirm_deadline: NOW + 30 } as Order)
    await screen.findByText(/Your USDC is locked\. The provider has not marked/)
    expect(screen.queryByText('The merchant did not confirm your payout in time.')).toBeNull()
  })

  it('a top-up after the payment deadline shows no step list that says to pay', async () => {
    mount({
      ...ORDER,
      flow: 'TOP_UP',
      pay_deadline: NOW - 120,
      payment_instructions: '1234567890',
    } as Order)
    await screen.findByText(/Payment window closed/)
    expect(screen.queryByText('Pay the merchant')).toBeNull()
  })

  it('a top-up before the payment deadline still shows the step list', async () => {
    mount({ ...ORDER, flow: 'TOP_UP', payment_instructions: '1234567890' } as Order)
    expect(await screen.findByText('Pay the merchant')).toBeTruthy()
  })

  it('a withdrawal keeps its step list after the pay deadline', async () => {
    mount({ ...ORDER, pay_deadline: NOW - 120 } as Order)
    expect(await screen.findByText('Merchant pays your bank')).toBeTruthy()
  })

  it('the step list comes back by itself when the order turns FIAT_PAID', async () => {
    const lateTopUp = { ...ORDER, flow: 'TOP_UP', pay_deadline: NOW - 120, payment_instructions: '1234567890' } as Order
    mockGetOrder.mockResolvedValueOnce(lateTopUp)
    render(
      <TestProviders kit={fakeKit}>
        <OrderStatus id="ord-wf-1" />
      </TestProviders>,
    )
    await screen.findByText(/Payment window closed/)
    expect(screen.queryByText('Pay the merchant')).toBeNull()
    mockGetOrder.mockResolvedValue({ ...lateTopUp, status: 'FIAT_PAID' } as Order)
    lastSocket.__trigger('order:update', { id: 'ord-wf-1', status: 'FIAT_PAID', flow: 'TOP_UP', updated_at: new Date().toISOString() })
    expect(await screen.findByText('Pay the merchant')).toBeTruthy()
  })

  it('a top-up that cannot refresh shows no step list that says to pay, even before the deadline', async () => {
    mockGetOrder.mockResolvedValueOnce({ ...ORDER, flow: 'TOP_UP', payment_instructions: '1234567890' } as Order)
    render(
      <TestProviders kit={fakeKit}>
        <OrderStatus id="ord-wf-1" />
      </TestProviders>,
    )
    await screen.findByText('Pay the merchant')
    mockGetOrder.mockRejectedValueOnce(new Error('network down'))
    lastSocket.__trigger('order:update', { id: 'ord-wf-1', status: 'FUNDED', flow: 'TOP_UP', updated_at: new Date().toISOString() })
    await screen.findByTestId('stale-do-not-send')
    expect(screen.queryByText('Pay the merchant')).toBeNull()
  })
})
