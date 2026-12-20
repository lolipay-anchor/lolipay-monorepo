import * as React from 'react'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TestProviders } from './helpers'
import { queryClient } from '@/app/providers'
import { act } from '@testing-library/react'

vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), back: vi.fn() }) }))

const mockGetOrder = vi.hoisted(() => vi.fn())
const mockGetCreateTradeTx = vi.hoisted(() => vi.fn())
const mockGetConfirmReleaseTx = vi.hoisted(() => vi.fn())
const mockPostDispute = vi.hoisted(() => vi.fn())

vi.mock('@lolipay/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lolipay/api-client')>()
  return { ...actual, getOrder: mockGetOrder, getCreateTradeTx: mockGetCreateTradeTx, getConfirmReleaseTx: mockGetConfirmReleaseTx, postDispute: mockPostDispute }
})

const { OrderStatus, disputePhase } = await import('@/components/OrderStatus')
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

const unknown = () => vi.fn().mockRejectedValue(new OutcomeUnknown(undefined))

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
    expect(await screen.findByTestId('lock-unconfirmed')).toHaveTextContent(/has not been confirmed yet/)
    expect(screen.getByTestId('lock-usdc')).toBeDisabled()
    expect(screen.queryByRole('alert')).toBeNull()
    await waitFor(() => expect(mockGetOrder.mock.calls.length).toBeGreaterThan(1))
  })

  it('release: says so and disables the hold button', async () => {
    mockGetOrder.mockResolvedValue({ ...ORDER, status: 'FIAT_PAID' })
    mount(unknown())
    const btn = within(await screen.findByTestId('confirm-release')).getByRole('button')
    fireEvent.pointerDown(btn)
    expect(await screen.findByTestId('release-unconfirmed', undefined, { timeout: 3000 })).toHaveTextContent(/has not been confirmed yet/)
    expect(btn).toBeDisabled()
  })

  it('release: a refused try reads the order again', async () => {
    mockGetOrder.mockResolvedValue({ ...ORDER, status: 'FIAT_PAID' })
    mount(vi.fn().mockRejectedValue(new Error('refused')))
    const btn = within(await screen.findByTestId('confirm-release')).getByRole('button')
    fireEvent.pointerDown(btn)
    await screen.findByText('refused', undefined, { timeout: 3000 })
    await waitFor(() => expect(mockGetOrder.mock.calls.length).toBeGreaterThan(1))
  })

  it('a dispute that is not confirmed closes by itself when the order turns DISPUTED', async () => {
    mockGetOrder.mockResolvedValueOnce({ ...ORDER, status: 'FIAT_PAID' }).mockResolvedValue({ ...ORDER, status: 'DISPUTED' })
    mockPostDispute.mockResolvedValue({ order: ORDER, dispute_tx: { xdr: 'X', networkPassphrase: 'np' } })
    mount(unknown())
    fireEvent.click(await screen.findByTestId('open-dispute'))
    fireEvent.click(await screen.findByTestId('dispute-reason-PAYMENT_NOT_RECEIVED'))
    fireEvent.change(screen.getByTestId('dispute-note'), { target: { value: 'never arrived' } })
    fireEvent.click(screen.getByTestId('dispute-submit'))
    await waitFor(() => expect(screen.queryByTestId('dispute-note')).toBeNull())
    expect(screen.queryByTestId('dispute-unconfirmed')).toBeNull()
  })

  describe('the dispute form follows the phase of the order', () => {
    let status = 'FIAT_PAID'
    let disputeAt: string | null = null
    const settled = { post_settle_dispute_until: new Date(Date.now() + 3600_000).toISOString() }
    const move = async (to: string) => {
      status = to
      const before = mockGetOrder.mock.calls.length
      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: ['order', 'ord-w'] })
      })
      await waitFor(() => expect(mockGetOrder.mock.calls.length).toBeGreaterThan(before))
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20))
      })
    }
    const typeAndSend = async (submit: boolean) => {
      fireEvent.click(await screen.findByTestId('open-dispute'))
      fireEvent.click(await screen.findByTestId('dispute-reason-PAYMENT_NOT_RECEIVED'))
      fireEvent.change(screen.getByTestId('dispute-note'), { target: { value: 'never arrived' } })
      if (submit) fireEvent.click(screen.getByTestId('dispute-submit'))
    }
    const reopenEmpty = async () => {
      fireEvent.click(await screen.findByTestId('open-dispute'))
      expect(await screen.findByTestId('dispute-note')).toHaveValue('')
      expect(screen.queryByTestId('dispute-unconfirmed')).toBeNull()
    }

    beforeEach(() => {
      status = 'FIAT_PAID'
      disputeAt = null
      queryClient.clear()
      mockGetOrder.mockImplementation(async () => ({ ...ORDER, status, ...(status === 'RELEASED' ? settled : {}), dispute_at: disputeAt }))
      mockPostDispute.mockImplementation(async () => ({ order: { ...ORDER, status, dispute_at: disputeAt }, dispute_tx: { xdr: 'X', networkPassphrase: 'np' } }))
    })

    it('FIAT_PAID, not confirmed, DISPUTED, RELEASED: stays closed and opens empty by hand', async () => {
      mount(unknown())
      await typeAndSend(true)
      await screen.findByTestId('dispute-unconfirmed')
      await move('DISPUTED')
      await waitFor(() => expect(screen.queryByTestId('dispute-note')).toBeNull())
      await move('RELEASED')
      expect(screen.queryByTestId('dispute-note')).toBeNull()
      await reopenEmpty()
    })

    it('closed by hand while not confirmed, then DISPUTED, then settled: opens empty', async () => {
      mount(unknown())
      await typeAndSend(true)
      await screen.findByTestId('dispute-unconfirmed')
      fireEvent.click(screen.getByText('Cancel'))
      await waitFor(() => expect(screen.queryByTestId('dispute-note')).toBeNull())
      await move('DISPUTED')
      await move('RELEASED')
      await reopenEmpty()
    })

    it('settled, not confirmed, the page asleep, settled again after a verdict that was never seen: opens empty', async () => {
      status = 'RELEASED'
      mount(unknown())
      await typeAndSend(true)
      await screen.findByTestId('dispute-unconfirmed')
      fireEvent.click(screen.getByText('Cancel'))
      await waitFor(() => expect(screen.queryByTestId('dispute-note')).toBeNull())
      disputeAt = new Date().toISOString()
      await move('RELEASED')
      await reopenEmpty()
    })

    it('the same without DISPUTED (a background tab)', async () => {
      mount(unknown())
      await typeAndSend(true)
      await screen.findByTestId('dispute-unconfirmed')
      await move('RELEASED')
      expect(screen.queryByTestId('dispute-note')).toBeNull()
      await reopenEmpty()
    })

    it('RELEASED, not confirmed, DISPUTED, RELEASED', async () => {
      status = 'RELEASED'
      mount(unknown())
      await typeAndSend(true)
      await screen.findByTestId('dispute-unconfirmed')
      await move('DISPUTED')
      await waitFor(() => expect(screen.queryByTestId('dispute-note')).toBeNull())
      await move('RELEASED')
      expect(screen.queryByTestId('dispute-note')).toBeNull()
      await reopenEmpty()
    })

    it('the provider disputes while the customer types: the form closes and stays closed', async () => {
      mount(unknown())
      await typeAndSend(false)
      await move('DISPUTED')
      await waitFor(() => expect(screen.queryByTestId('dispute-note')).toBeNull())
      await move('RELEASED')
      expect(screen.queryByTestId('dispute-note')).toBeNull()
    })

    it('a refresh that leaves the order in the same phase keeps the form and its text', async () => {
      mount(unknown())
      fireEvent.click(await screen.findByTestId('open-dispute'))
      fireEvent.change(await screen.findByTestId('dispute-note'), { target: { value: 'writing' } })
      await move('FIAT_PAID')
      expect(screen.getByTestId('dispute-note')).toHaveValue('writing')
    })
  })

  it('the dispute phases: before settlement, disputed, settled', () => {
    expect(disputePhase('FUNDED')).toBe(disputePhase('FIAT_PAID'))
    expect(disputePhase('FIAT_PAID')).toBe('open')
    expect(disputePhase('DISPUTED')).toBe('disputed')
    expect(disputePhase('RELEASED')).toBe('settled')
    expect(disputePhase('REFUNDED')).toBe('settled')
  })
})
