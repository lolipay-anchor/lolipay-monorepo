import * as React from 'react'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TestProviders } from './helpers'

vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), back: vi.fn() }) }))

const mockGetOrder = vi.hoisted(() => vi.fn())
const mockGetCreateTradeTx = vi.hoisted(() => vi.fn())
const mockGetConfirmReleaseTx = vi.hoisted(() => vi.fn())

vi.mock('@lolipay/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lolipay/api-client')>()
  return { ...actual, getOrder: mockGetOrder, getCreateTradeTx: mockGetCreateTradeTx, getConfirmReleaseTx: mockGetConfirmReleaseTx }
})

const { OrderStatus } = await import('@/components/OrderStatus')
const { OutcomeUnknown } = await import('@/hooks/useSignOrderTx')
type SubmitFn = import('@/hooks/useSignOrderTx').SubmitFn

const ORDER = {
  id: 'ord-w', trade_id: 'tr-w', user_address: 'GDXXX', lp_wallet: 'GDYYY',
  flow: 'WITHDRAW' as const, rail: 'BANK' as const,
  usdc_amount: '200000000', fiat_amount: '3652000', fiat_currency: 'IDR',
  rate_snapshot: '18260', platform_fee_bps: 30, lp_fee_bps: 120,
  status: 'MATCHED' as const,
  pay_deadline: 0, confirm_deadline: 0, dispute_deadline: 0,
  expires_at: new Date(Date.now() + 3600000).toISOString(),
  created_at: new Date().toISOString(),
}

const unknown = () => vi.fn().mockRejectedValue(new OutcomeUnknown('This has not been confirmed yet, and it may already have gone through.'))

function mount(submit: SubmitFn) {
  render(
    <TestProviders>
      <OrderStatus id="ord-w" submitFn={submit} />
    </TestProviders>,
  )
}

describe('OrderStatus: a signature that is not confirmed yet', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetCreateTradeTx.mockResolvedValue({ xdr: 'X', networkPassphrase: 'np' })
    mockGetConfirmReleaseTx.mockResolvedValue({ xdr: 'X', networkPassphrase: 'np' })
  })

  it('lock: says so, disables the button, and reads the order again', async () => {
    mockGetOrder.mockResolvedValue({ ...ORDER, status: 'MATCHED' })
    mount(unknown())
    fireEvent.click(await screen.findByTestId('lock-usdc'))
    expect(await screen.findByTestId('lock-unconfirmed')).toHaveTextContent(/not been confirmed yet/)
    expect(screen.getByTestId('lock-usdc')).toBeDisabled()
    expect(screen.queryByRole('alert')).toBeNull()
    await waitFor(() => expect(mockGetOrder.mock.calls.length).toBeGreaterThan(1))
  })

  it('release: says so and disables the hold button', async () => {
    mockGetOrder.mockResolvedValue({ ...ORDER, status: 'FIAT_PAID' })
    mount(unknown())
    const btn = within(await screen.findByTestId('confirm-release')).getByRole('button')
    fireEvent.pointerDown(btn)
    expect(await screen.findByTestId('release-unconfirmed', undefined, { timeout: 3000 })).toHaveTextContent(/not been confirmed yet/)
    expect(btn).toBeDisabled()
  })
})
