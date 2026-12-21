import * as React from 'react'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TestProviders, fakeKit } from './helpers'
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

const PLAIN = 'Your last try did not open a dispute. Nothing from it was sent to the network, even if you signed. If an earlier try was not confirmed, it may have opened one, so reload this page first. If you still need a dispute and this page offers one, open it again.'
const DECIDED = 'Your try to open a dispute was stopped. It was not sent to the network, even if you signed. A dispute was opened on this order before, by an earlier try of yours or by someone else, and it has been decided. After an order is settled, you can open one dispute on it only if the USDC did not go to your wallet. If you have already opened yours, you cannot open another. Check the order below.'
const OPEN = 'One of your tries to open a dispute was stopped. It was not sent to the network, even if you signed. A dispute is open on this order now, and no other one can be opened while it is open.'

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

    it('the order read hangs and the reply says settled: no signature, text in the form, line on the page', async () => {
      mockGetOrder.mockImplementationOnce(async () => ({ ...ORDER, status: 'FIAT_PAID' }))
      mockGetOrder.mockImplementation(() => new Promise(() => {}))
      mockPostDispute.mockImplementation(async () => ({
        order: { ...ORDER, status: 'RELEASED', dispute_at: '2026-12-20T00:00:00Z' },
        dispute_tx: { xdr: 'X', networkPassphrase: 'np' },
      }))
      const submit = vi.fn()
      fakeKit.signTransaction.mockClear()
      mount(submit as unknown as SubmitFn)
      await typeAndSend(true)
      expect(await screen.findByText(/^This order has changed since the page last refreshed\./)).toBeTruthy()
      expect(fakeKit.signTransaction).not.toHaveBeenCalled()
      expect(submit).not.toHaveBeenCalled()
      expect(screen.getByTestId('dispute-note')).toHaveValue('never arrived')
      expect(screen.getByTestId('dispute-gone')).toHaveTextContent(DECIDED)
    })

    it('the signature arrives after the form closed: nothing is sent, the line is on the page, and opening the form again removes it', async () => {
      let release: (v: { signedTxXdr: string }) => void = () => {}
      fakeKit.signTransaction.mockImplementationOnce(() => new Promise((r) => (release = r)))
      const submit = vi.fn()
      mount(submit as unknown as SubmitFn)
      await typeAndSend(true)
      await waitFor(() => expect(fakeKit.signTransaction).toHaveBeenCalled())
      await move('DISPUTED')
      await waitFor(() => expect(screen.queryByTestId('dispute-note')).toBeNull())
      await act(async () => {
        release({ signedTxXdr: 'SIGNED_XDR' })
        await new Promise((r) => setTimeout(r, 30))
      })
      expect(submit).not.toHaveBeenCalled()
      expect(screen.getByTestId('dispute-gone')).toHaveTextContent(OPEN)
      await move('RELEASED')
      expect(screen.getByTestId('dispute-gone')).toBeTruthy()
      fireEvent.click(await screen.findByTestId('open-dispute'))
      await waitFor(() => expect(screen.queryByTestId('dispute-gone')).toBeNull())
    })

    it('first try not confirmed, decided against the customer while the page sleeps, second press stopped: the page names the earlier dispute', async () => {
      mount(unknown())
      await typeAndSend(true)
      await screen.findByTestId('dispute-unconfirmed')
      mockGetOrder.mockImplementation(() => new Promise(() => {}))
      mockPostDispute.mockImplementation(async () => ({
        order: { ...ORDER, status: 'RELEASED', dispute_at: '2026-12-20T00:00:00Z' },
        dispute_tx: { xdr: 'X', networkPassphrase: 'np' },
      }))
      fakeKit.signTransaction.mockClear()
      fireEvent.click(screen.getByTestId('dispute-submit'))
      expect(await screen.findByTestId('dispute-gone')).toHaveTextContent(DECIDED)
      expect(fakeKit.signTransaction).not.toHaveBeenCalled()
    })

    it('stopped with no dispute on the order: the plain line', async () => {
      mockGetOrder.mockImplementationOnce(async () => ({ ...ORDER, status: 'FIAT_PAID' }))
      mockGetOrder.mockImplementation(() => new Promise(() => {}))
      mockPostDispute.mockImplementation(async () => ({
        order: { ...ORDER, status: 'RELEASED', dispute_at: null },
        dispute_tx: { xdr: 'X', networkPassphrase: 'np' },
      }))
      mount(vi.fn() as unknown as SubmitFn)
      await typeAndSend(true)
      expect(await screen.findByTestId('dispute-gone')).toHaveTextContent(PLAIN)
    })

    it('an old prompt answered after a new dispute was sent never puts the line over it', async () => {
      let release: (v: { signedTxXdr: string }) => void = () => {}
      fakeKit.signTransaction.mockImplementationOnce(() => new Promise((r) => (release = r)))
      const submit = vi.fn(async () => ({ status: 'SUCCESS' })) as unknown as SubmitFn
      mount(submit)
      await typeAndSend(true)
      await waitFor(() => expect(fakeKit.signTransaction).toHaveBeenCalled())
      await move('RELEASED')
      fireEvent.click(await screen.findByTestId('open-dispute'))
      fireEvent.click(await screen.findByTestId('dispute-reason-PAYMENT_NOT_RECEIVED'))
      fireEvent.change(screen.getByTestId('dispute-note'), { target: { value: 'second' } })
      fireEvent.click(screen.getByTestId('dispute-submit'))
      await waitFor(() => expect(screen.queryByTestId('dispute-note')).toBeNull())
      await act(async () => {
        release({ signedTxXdr: 'SIGNED_XDR' })
        await new Promise((r) => setTimeout(r, 30))
      })
      expect(screen.queryByTestId('dispute-gone')).toBeNull()
    })

    it('the form text is the second version when the reply is settled with a dispute_at', async () => {
      mockGetOrder.mockImplementationOnce(async () => ({ ...ORDER, status: 'FIAT_PAID' }))
      mockGetOrder.mockImplementation(() => new Promise(() => {}))
      mockPostDispute.mockImplementation(async () => ({
        order: { ...ORDER, status: 'RELEASED', dispute_at: '2026-12-20T00:00:00Z' },
        dispute_tx: { xdr: 'X', networkPassphrase: 'np' },
      }))
      mount(vi.fn() as unknown as SubmitFn)
      await typeAndSend(true)
      expect(await screen.findByText(/^This order has changed since the page last refreshed\. A dispute was opened on it, by an earlier try of yours or by someone else, and it has been decided\./)).toBeTruthy()
    })

    it('settled with only a resolution on the page: the decided line', async () => {
      status = 'RELEASED'
      mockGetOrder.mockImplementation(async () => ({ ...ORDER, status: 'RELEASED', ...settled, dispute_at: null, resolution: 'RELEASE' }))
      mockPostDispute.mockImplementation(async () => ({
        order: { ...ORDER, status: 'FIAT_PAID', dispute_at: null },
        dispute_tx: { xdr: 'X', networkPassphrase: 'np' },
      }))
      mount(vi.fn() as unknown as SubmitFn)
      await typeAndSend(true)
      expect(await screen.findByTestId('dispute-gone')).toHaveTextContent(DECIDED)
    })

    const twoPrompts = async (newFirst: boolean) => {
      const releases: Array<(v: { signedTxXdr: string }) => void> = []
      fakeKit.signTransaction.mockImplementationOnce(() => new Promise((r) => releases.push(r)))
      fakeKit.signTransaction.mockImplementationOnce(() => new Promise((r) => releases.push(r)))
      const submit = vi.fn(async () => ({ status: 'SUCCESS' })) as unknown as SubmitFn
      mount(submit)
      await typeAndSend(true)
      await waitFor(() => expect(releases.length).toBe(1))
      await move('RELEASED')
      fireEvent.click(await screen.findByTestId('open-dispute'))
      fireEvent.click(await screen.findByTestId('dispute-reason-PAYMENT_NOT_RECEIVED'))
      fireEvent.change(screen.getByTestId('dispute-note'), { target: { value: 'second' } })
      fireEvent.click(screen.getByTestId('dispute-submit'))
      await waitFor(() => expect(releases.length).toBe(2))
      const answer = async (i: number) => {
        await act(async () => {
          releases[i]({ signedTxXdr: 'SIGNED_XDR' })
          await new Promise((r) => setTimeout(r, 30))
        })
      }
      if (newFirst) {
        await answer(1)
        await answer(0)
      } else {
        await answer(0)
        expect(screen.queryByTestId('dispute-gone')).toBeNull()
        expect(screen.getByTestId('dispute-note')).toHaveValue('second')
        await answer(1)
      }
      expect(submit).toHaveBeenCalledTimes(1)
      expect(screen.queryByTestId('dispute-gone')).toBeNull()
      await move('DISPUTED')
      expect(screen.queryByTestId('dispute-gone')).toBeNull()
    }

    it('two wallet requests, the new one answered first: no line, at any time', async () => {
      await twoPrompts(true)
    })

    it('two wallet requests, the old one answered first: no line over the new form', async () => {
      await twoPrompts(false)
    })

    it('a late success from the old form reads the order again', async () => {
      let finish: (v: unknown) => void = () => {}
      const submit = vi.fn(() => new Promise((r) => (finish = r))) as unknown as SubmitFn
      mount(submit)
      await typeAndSend(true)
      await waitFor(() => expect(submit).toHaveBeenCalled())
      await move('RELEASED')
      const before = mockGetOrder.mock.calls.length
      await act(async () => {
        finish({ status: 'SUCCESS' })
        await new Promise((r) => setTimeout(r, 30))
      })
      await waitFor(() => expect(mockGetOrder.mock.calls.length).toBeGreaterThan(before))
    })

    it('a normal dispute and a not confirmed one never show the line', async () => {
      mount(unknown())
      await typeAndSend(true)
      await screen.findByTestId('dispute-unconfirmed')
      expect(screen.queryByTestId('dispute-gone')).toBeNull()
    })

    it('a normal successful dispute never shows the line', async () => {
      mount(vi.fn().mockResolvedValue({ status: 'SUCCESS' }))
      await typeAndSend(true)
      await waitFor(() => expect(screen.queryByTestId('dispute-note')).toBeNull())
      expect(screen.queryByTestId('dispute-gone')).toBeNull()
    })

    it('a late success from the old form does not close the new one', async () => {
      let finish: (v: unknown) => void = () => {}
      const submit = vi.fn(() => new Promise((r) => (finish = r))) as unknown as SubmitFn
      mount(submit)
      await typeAndSend(true)
      await waitFor(() => expect(submit).toHaveBeenCalled())
      await move('RELEASED')
      fireEvent.click(await screen.findByTestId('open-dispute'))
      fireEvent.change(await screen.findByTestId('dispute-note'), { target: { value: 'second' } })
      await act(async () => {
        finish({ status: 'SUCCESS' })
        await new Promise((r) => setTimeout(r, 30))
      })
      expect(screen.getByTestId('dispute-note')).toHaveValue('second')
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
