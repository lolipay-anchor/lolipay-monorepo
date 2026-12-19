import * as React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TestProviders } from './helpers'
import { rpcState, withFakeRpc } from './fake-rpc'

vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), back: vi.fn() }) }))
vi.mock('@stellar/stellar-sdk', async (importOriginal) => withFakeRpc(await importOriginal<typeof import('@stellar/stellar-sdk')>()))

const mockPostDispute = vi.hoisted(() => vi.fn())
vi.mock('@lolipay/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lolipay/api-client')>()
  return { ...actual, postDispute: mockPostDispute }
})

const { DisputeForm } = await import('@/components/DisputeForm')

const NOTE = 'The transfer never arrived'

function fill(onSubmitted: () => void) {
  render(
    <TestProviders>
      <DisputeForm orderId="ord-d1" flow="WITHDRAW" open onClose={vi.fn()} onSubmitted={onSubmitted} />
    </TestProviders>,
  )
  fireEvent.click(screen.getByTestId('dispute-reason-PAYMENT_NOT_RECEIVED'))
  fireEvent.change(screen.getByTestId('dispute-note'), { target: { value: NOTE } })
  fireEvent.click(screen.getByTestId('dispute-submit'))
}

describe('DisputeForm: the chain decides, not the network taking the transaction', () => {
  beforeEach(() => {
    rpcState.send.mockReset()
    rpcState.poll.mockReset()
    mockPostDispute.mockReset()
    rpcState.send.mockResolvedValue({ status: 'PENDING', hash: 'h1' })
    mockPostDispute.mockResolvedValue({
      order: { id: 'ord-d1' },
      dispute_tx: { xdr: 'AAAADISPUTE==', networkPassphrase: 'Test SDF Network ; September 2015' },
    })
  })

  it('PENDING then a contract refusal: the form stays, with the text and an error, and can be tried again', async () => {
    rpcState.poll.mockResolvedValue({ status: 'FAILED', resultXdr: undefined })
    const onSubmitted = vi.fn()
    fill(onSubmitted)
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/Submission failed \(FAILED/))
    expect(onSubmitted).not.toHaveBeenCalled()
    expect(screen.getByTestId('dispute-note')).toHaveValue(NOTE)
    expect(screen.getByTestId('dispute-submit')).not.toBeDisabled()
  })

  it('PENDING then SUCCESS: only now is it submitted', async () => {
    rpcState.poll.mockResolvedValue({ status: 'SUCCESS' })
    const onSubmitted = vi.fn()
    fill(onSubmitted)
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1))
  })

  it('PENDING then no answer: still confirming, form stays, and the second signature is not invited', async () => {
    rpcState.poll.mockRejectedValue(new Error('network down'))
    const onSubmitted = vi.fn()
    fill(onSubmitted)
    const note = await screen.findByTestId('dispute-unconfirmed')
    expect(note).toHaveTextContent(/not been confirmed yet/)
    expect(onSubmitted).not.toHaveBeenCalled()
    expect(screen.getByTestId('dispute-note')).toHaveValue(NOTE)
    expect(screen.getByTestId('dispute-submit')).toBeDisabled()
    expect(mockPostDispute).toHaveBeenCalledTimes(1)
  })

  it('closing and opening the form again clears the still-confirming state and the typed text', async () => {
    rpcState.poll.mockRejectedValue(new Error('network down'))
    const onSubmitted = vi.fn()
    const view = render(
      <TestProviders>
        <DisputeForm orderId="ord-d1" flow="WITHDRAW" open onClose={vi.fn()} onSubmitted={onSubmitted} />
      </TestProviders>,
    )
    fireEvent.click(screen.getByTestId('dispute-reason-PAYMENT_NOT_RECEIVED'))
    fireEvent.change(screen.getByTestId('dispute-note'), { target: { value: NOTE } })
    fireEvent.click(screen.getByTestId('dispute-submit'))
    await screen.findByTestId('dispute-unconfirmed')
    const again = (open: boolean) => (
      <TestProviders>
        <DisputeForm orderId="ord-d1" flow="WITHDRAW" open={open} onClose={vi.fn()} onSubmitted={onSubmitted} />
      </TestProviders>
    )
    view.rerender(again(false))
    view.rerender(again(true))
    expect(screen.queryByTestId('dispute-unconfirmed')).toBeNull()
    expect(screen.getByTestId('dispute-note')).toHaveValue('')
  })
})
