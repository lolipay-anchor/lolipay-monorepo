import * as React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TestProviders } from './helpers'
import { rpcState, withFakeRpc, fastTiming } from './fake-rpc'

vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), back: vi.fn() }) }))
vi.mock('@stellar/stellar-sdk', async (importOriginal) => withFakeRpc(await importOriginal<typeof import('@stellar/stellar-sdk')>()))

const mockPostDispute = vi.hoisted(() => vi.fn())
const mockUpload = vi.hoisted(() => vi.fn())
vi.mock('@lolipay/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lolipay/api-client')>()
  return { ...actual, postDispute: mockPostDispute, uploadDisputeEvidence: mockUpload }
})

const { DisputeForm } = await import('@/components/DisputeForm')
const { ApiError } = await import('@lolipay/api-client')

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
  beforeEach(async () => {
    await fastTiming()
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
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/^The network refused this, so this try did not open a dispute\./))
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

  it('PENDING then no answer: still confirming, form stays, and the button stays on', async () => {
    rpcState.poll.mockRejectedValue(new Error('network down'))
    const onSubmitted = vi.fn()
    fill(onSubmitted)
    const note = await screen.findByTestId('dispute-unconfirmed')
    expect(note).toHaveTextContent(/not been confirmed yet/)
    expect(onSubmitted).not.toHaveBeenCalled()
    expect(screen.getByTestId('dispute-note')).toHaveValue(NOTE)
    expect(screen.getByTestId('dispute-submit')).not.toBeDisabled()
    expect(mockPostDispute).toHaveBeenCalledTimes(1)
  })

  it('closing and opening the form again while not confirmed keeps reason, text, file and the uploaded address', async () => {
    mockUpload.mockReset()
    mockUpload.mockResolvedValue({ evidence_url: 'evidence/ord-d1-user-1.png' })
    rpcState.poll.mockRejectedValue(new Error('network down'))
    const onSubmitted = vi.fn()
    const view = render(
      <TestProviders>
        <DisputeForm orderId="ord-d1" flow="WITHDRAW" open onClose={vi.fn()} onSubmitted={onSubmitted} />
      </TestProviders>,
    )
    fireEvent.click(screen.getByTestId('dispute-reason-PAYMENT_NOT_RECEIVED'))
    fireEvent.change(screen.getByTestId('dispute-note'), { target: { value: NOTE } })
    fireEvent.change(screen.getByTestId('dispute-evidence'), {
      target: { files: [new File(['x'], 'p.png', { type: 'image/png' })] },
    })
    fireEvent.click(screen.getByTestId('dispute-submit'))
    await screen.findByTestId('dispute-unconfirmed')
    const again = (open: boolean) => (
      <TestProviders>
        <DisputeForm orderId="ord-d1" flow="WITHDRAW" open={open} onClose={vi.fn()} onSubmitted={onSubmitted} />
      </TestProviders>
    )
    view.rerender(again(false))
    view.rerender(again(true))
    expect(screen.getByTestId('dispute-unconfirmed')).toBeTruthy()
    expect(screen.getByTestId('dispute-note')).toHaveValue(NOTE)
    expect(screen.getByTestId('dispute-reason-PAYMENT_NOT_RECEIVED')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText(/Attached: p.png/)).toBeTruthy()
    fireEvent.click(screen.getByTestId('dispute-submit'))
    await waitFor(() => expect(mockPostDispute).toHaveBeenCalledTimes(2))
    expect(mockUpload).toHaveBeenCalledTimes(1)
  })

  it('tells the page when a dispute ends not confirmed, so it can read the order again', async () => {
    rpcState.poll.mockRejectedValue(new Error('network down'))
    const onUnconfirmed = vi.fn()
    render(
      <TestProviders>
        <DisputeForm orderId="ord-d1" flow="WITHDRAW" open onClose={vi.fn()} onSubmitted={vi.fn()} onUnconfirmed={onUnconfirmed} />
      </TestProviders>,
    )
    fireEvent.click(screen.getByTestId('dispute-reason-PAYMENT_NOT_RECEIVED'))
    fireEvent.change(screen.getByTestId('dispute-note'), { target: { value: NOTE } })
    fireEvent.click(screen.getByTestId('dispute-submit'))
    await screen.findByTestId('dispute-unconfirmed')
    expect(onUnconfirmed).toHaveBeenCalledTimes(1)
  })

  it('a second press does not upload the same file again, and signs a fresh transaction', async () => {
    mockUpload.mockReset()
    mockUpload.mockResolvedValue({ evidence_url: 'evidence/ord-d1-user-1.png' })
    rpcState.poll.mockRejectedValue(new Error('down'))
    const onSubmitted = vi.fn()
    render(
      <TestProviders>
        <DisputeForm orderId="ord-d1" flow="WITHDRAW" open onClose={vi.fn()} onSubmitted={onSubmitted} />
      </TestProviders>,
    )
    fireEvent.click(screen.getByTestId('dispute-reason-PAYMENT_NOT_RECEIVED'))
    fireEvent.change(screen.getByTestId('dispute-note'), { target: { value: NOTE } })
    fireEvent.change(screen.getByTestId('dispute-evidence'), {
      target: { files: [new File(['x'], 'p.png', { type: 'image/png' })] },
    })
    fireEvent.click(screen.getByTestId('dispute-submit'))
    await screen.findByTestId('dispute-unconfirmed')
    rpcState.poll.mockReset()
    rpcState.poll.mockResolvedValue({ status: 'SUCCESS' })
    fireEvent.click(screen.getByTestId('dispute-submit'))
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1))
    expect(mockUpload).toHaveBeenCalledTimes(1)
    expect(mockPostDispute).toHaveBeenCalledTimes(2)
    expect(mockPostDispute.mock.calls[1][2].evidenceUrl).toBe('evidence/ord-d1-user-1.png')
  })

  it.each([
    ['the window to raise a dispute on this trade has closed', 'The time to open a dispute on this order has ended.'],
    [
      'the trade is not in a state that allows this call',
      'A dispute cannot be sent on this order now. One may already be open. Reload this page after a minute.',
    ],
    [
      'this dispute has already been resolved',
      'Each party can open only one dispute after an order is settled. You already opened yours on this order, and it has been decided, so you cannot open another. Nothing was sent to the network.',
    ],
  ])('shows the app text for the server text "%s"', async (raw, shown) => {
    mockPostDispute.mockRejectedValue(new ApiError(409, raw))
    fill(vi.fn())
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(shown))
  })

  it('keeps reason, text and file after a refusal until it succeeds', async () => {
    rpcState.send.mockResolvedValue({ status: 'TRY_AGAIN_LATER' })
    const onSubmitted = vi.fn()
    const view = render(
      <TestProviders>
        <DisputeForm orderId="ord-d1" flow="WITHDRAW" open onClose={vi.fn()} onSubmitted={onSubmitted} />
      </TestProviders>,
    )
    mockUpload.mockReset()
    mockUpload.mockResolvedValue({ evidence_url: 'evidence/ord-d1-user-1.png' })
    fireEvent.click(screen.getByTestId('dispute-reason-PAYMENT_NOT_RECEIVED'))
    fireEvent.change(screen.getByTestId('dispute-note'), { target: { value: NOTE } })
    fireEvent.change(screen.getByTestId('dispute-evidence'), {
      target: { files: [new File(['x'], 'p.png', { type: 'image/png' })] },
    })
    fireEvent.click(screen.getByTestId('dispute-submit'))
    await screen.findByRole('alert')
    const again = (open: boolean) => (
      <TestProviders>
        <DisputeForm orderId="ord-d1" flow="WITHDRAW" open={open} onClose={vi.fn()} onSubmitted={onSubmitted} />
      </TestProviders>
    )
    view.rerender(again(false))
    view.rerender(again(true))
    expect(screen.getByTestId('dispute-note')).toHaveValue(NOTE)
    expect(screen.getByText(/Attached: p.png/)).toBeTruthy()
    rpcState.send.mockResolvedValue({ status: 'PENDING', hash: 'h1' })
    rpcState.poll.mockResolvedValue({ status: 'SUCCESS' })
    fireEvent.click(screen.getByTestId('dispute-submit'))
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1))
    expect(screen.getByTestId('dispute-note')).toHaveValue('')
    expect(screen.queryByText(/Attached:/)).toBeNull()
  })
})
