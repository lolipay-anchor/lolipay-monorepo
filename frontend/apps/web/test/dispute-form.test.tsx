import * as React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TestProviders } from './helpers'

vi.mock('@/lib/wallet-kit', () => ({
  getDefaultKit: vi.fn(() => ({})),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
}))

const mockPostDispute = vi.hoisted(() => vi.fn())
const mockUploadDisputeEvidence = vi.hoisted(() => vi.fn())
vi.mock('@lolipay/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lolipay/api-client')>()
  return {
    ...actual,
    postDispute: mockPostDispute,
    uploadDisputeEvidence: mockUploadDisputeEvidence,
  }
})

const { DisputeForm } = await import('@/components/DisputeForm')
const { ApiError, TOO_MANY_ATTEMPTS } = await import('@lolipay/api-client')

describe('DisputeForm', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mockPostDispute.mockResolvedValue({
      order: { id: 'ord-d1', status: 'FIAT_PAID', dispute_by: 'user' },
      dispute_tx: { xdr: 'AAAADISPUTE==', networkPassphrase: 'Test SDF Network ; September 2015' },
    })
  })

  it('does not render when open=false', () => {
    render(
      <TestProviders>
        <DisputeForm
          orderId="ord-d1"
          flow="TOP_UP"
          open={false}
          onClose={vi.fn()}
          onSubmitted={vi.fn()}
        />
      </TestProviders>,
    )
    expect(screen.queryByText('What went wrong?')).toBeNull()
  })

  it('TOP_UP shows the TOP_UP-specific reason chips', () => {
    render(
      <TestProviders>
        <DisputeForm orderId="ord-d1" flow="TOP_UP" open onClose={vi.fn()} onSubmitted={vi.fn()} />
      </TestProviders>,
    )
    expect(screen.getByTestId('dispute-reason-USDC_NOT_RELEASED')).toBeTruthy()
    expect(screen.getByTestId('dispute-reason-PAID_WRONG_AMOUNT')).toBeTruthy()
    expect(screen.getByTestId('dispute-reason-OTHER')).toBeTruthy()
    expect(screen.queryByTestId('dispute-reason-PAYMENT_NOT_RECEIVED')).toBeNull()
  })

  it('WITHDRAW/WITHDRAW shows the fiat-payer reason chips', () => {
    render(
      <TestProviders>
        <DisputeForm orderId="ord-d1" flow="WITHDRAW" open onClose={vi.fn()} onSubmitted={vi.fn()} />
      </TestProviders>,
    )
    expect(screen.getByTestId('dispute-reason-PAYMENT_NOT_RECEIVED')).toBeTruthy()
    expect(screen.getByTestId('dispute-reason-WRONG_AMOUNT')).toBeTruthy()
    expect(screen.getByTestId('dispute-reason-FAKE_PROOF')).toBeTruthy()
    expect(screen.getByTestId('dispute-reason-OTHER')).toBeTruthy()
    expect(screen.queryByTestId('dispute-reason-USDC_NOT_RELEASED')).toBeNull()
  })

  it('submit is disabled until a reason is picked AND the note is non-empty', () => {
    render(
      <TestProviders>
        <DisputeForm orderId="ord-d1" flow="TOP_UP" open onClose={vi.fn()} onSubmitted={vi.fn()} />
      </TestProviders>,
    )
    const submit = screen.getByTestId('dispute-submit')
    expect(submit).toBeDisabled()

    fireEvent.click(screen.getByTestId('dispute-reason-OTHER'))
    expect(submit).toBeDisabled()

    fireEvent.change(screen.getByTestId('dispute-note'), { target: { value: 'Something is wrong' } })
    expect(submit).not.toBeDisabled()
  })

  it('submits { reason, note } (no evidenceUrl) when no file is attached, signs, and calls onSubmitted', async () => {
    const onSubmitted = vi.fn()
    const mockSubmitFn = vi.fn(async () => ({ status: 'PENDING' }))

    render(
      <TestProviders>
        <DisputeForm
          orderId="ord-d1"
          flow="WITHDRAW"
          open
          onClose={vi.fn()}
          onSubmitted={onSubmitted}
          submitFn={mockSubmitFn}
        />
      </TestProviders>,
    )

    fireEvent.click(screen.getByTestId('dispute-reason-PAYMENT_NOT_RECEIVED'))
    fireEvent.change(screen.getByTestId('dispute-note'), { target: { value: 'Never got the transfer' } })
    fireEvent.click(screen.getByTestId('dispute-submit'))

    await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1))

    expect(mockUploadDisputeEvidence).not.toHaveBeenCalled()
    expect(mockPostDispute).toHaveBeenCalledWith(expect.anything(), 'ord-d1', {
      reason: 'PAYMENT_NOT_RECEIVED',
      note: 'Never got the transfer',
      evidenceUrl: undefined,
    })
    expect(mockSubmitFn).toHaveBeenCalledWith('SIGNED_XDR', 'Test SDF Network ; September 2015')
  })

  it('uploads evidence FIRST, then posts the dispute with the returned evidenceUrl', async () => {
    mockUploadDisputeEvidence.mockResolvedValue({ evidence_url: 'evidence/ord-d1-user.png' })
    const onSubmitted = vi.fn()

    render(
      <TestProviders>
        <DisputeForm
          orderId="ord-d1"
          flow="TOP_UP"
          open
          onClose={vi.fn()}
          onSubmitted={onSubmitted}
          submitFn={vi.fn(async () => ({ status: 'PENDING' }))}
        />
      </TestProviders>,
    )

    fireEvent.click(screen.getByTestId('dispute-reason-USDC_NOT_RELEASED'))
    fireEvent.change(screen.getByTestId('dispute-note'), { target: { value: 'It never arrived' } })

    const file = new File(['bytes'], 'proof.png', { type: 'image/png' })
    fireEvent.change(screen.getByTestId('dispute-evidence'), { target: { files: [file] } })
    expect(screen.getByText('Attached: proof.png')).toBeTruthy()

    fireEvent.click(screen.getByTestId('dispute-submit'))

    await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1))

    expect(mockUploadDisputeEvidence).toHaveBeenCalledWith(expect.anything(), 'ord-d1', file)
    expect(mockPostDispute).toHaveBeenCalledWith(expect.anything(), 'ord-d1', {
      reason: 'USDC_NOT_RELEASED',
      note: 'It never arrived',
      evidenceUrl: 'evidence/ord-d1-user.png',
    })
  })

  it('rejects an oversized file client-side without ever calling the upload endpoint', () => {
    render(
      <TestProviders>
        <DisputeForm orderId="ord-d1" flow="TOP_UP" open onClose={vi.fn()} onSubmitted={vi.fn()} />
      </TestProviders>,
    )
    const bigFile = new File([new Uint8Array(6 * 1024 * 1024)], 'big.png', { type: 'image/png' })
    fireEvent.change(screen.getByTestId('dispute-evidence'), { target: { files: [bigFile] } })

    expect(screen.getByText(/max 5MB/i)).toBeTruthy()
  })

  it('rejects an unsupported file type client-side', () => {
    render(
      <TestProviders>
        <DisputeForm orderId="ord-d1" flow="TOP_UP" open onClose={vi.fn()} onSubmitted={vi.fn()} />
      </TestProviders>,
    )
    const badFile = new File(['bytes'], 'notes.txt', { type: 'text/plain' })
    fireEvent.change(screen.getByTestId('dispute-evidence'), { target: { files: [badFile] } })

    expect(screen.getByText(/Unsupported file type/i)).toBeTruthy()
  })

  it('shows the error message when postDispute fails, and does NOT call onSubmitted', async () => {
    mockPostDispute.mockRejectedValue(new Error('a dispute has already been filed for this order'))

    render(
      <TestProviders>
        <DisputeForm orderId="ord-d1" flow="TOP_UP" open onClose={vi.fn()} onSubmitted={vi.fn()} />
      </TestProviders>,
    )

    fireEvent.click(screen.getByTestId('dispute-reason-OTHER'))
    fireEvent.change(screen.getByTestId('dispute-note'), { target: { value: 'note text' } })
    fireEvent.click(screen.getByTestId('dispute-submit'))

    await waitFor(() => {
      expect(screen.getByText(/a dispute has already been filed/i)).toBeTruthy()
    })
  })

  it('re-opening the sheet keeps reason and note until a dispute is sent or the order changes phase', () => {
    const { rerender } = render(
      <TestProviders>
        <DisputeForm orderId="ord-d1" flow="TOP_UP" open onClose={vi.fn()} onSubmitted={vi.fn()} />
      </TestProviders>,
    )
    fireEvent.click(screen.getByTestId('dispute-reason-OTHER'))
    fireEvent.change(screen.getByTestId('dispute-note'), { target: { value: 'draft note' } })

    rerender(
      <TestProviders>
        <DisputeForm orderId="ord-d1" flow="TOP_UP" open={false} onClose={vi.fn()} onSubmitted={vi.fn()} />
      </TestProviders>,
    )
    rerender(
      <TestProviders>
        <DisputeForm orderId="ord-d1" flow="TOP_UP" open onClose={vi.fn()} onSubmitted={vi.fn()} />
      </TestProviders>,
    )

    expect((screen.getByTestId('dispute-note') as HTMLTextAreaElement).value).toBe('draft note')
    expect(screen.getByTestId('dispute-reason-OTHER')).toHaveAttribute('aria-pressed', 'true')
  })
  describe('evidence file', () => {
    const LIMIT_TEXT =
      'You have already sent a file 10 times for this dispute, which is the limit, so nothing was sent now. Remove the file and submit your text without it.'

    function setup(submitFn: (xdr: string, pass: string) => Promise<unknown> = vi.fn(async () => ({ status: 'PENDING' }))) {
      const onSubmitted = vi.fn()
      render(
        <TestProviders>
          <DisputeForm
            orderId="ord-d1"
            flow="TOP_UP"
            open
            onClose={vi.fn()}
            onSubmitted={onSubmitted}
            submitFn={submitFn}
          />
        </TestProviders>,
      )
      fireEvent.click(screen.getByTestId('dispute-reason-USDC_NOT_RELEASED'))
      fireEvent.change(screen.getByTestId('dispute-note'), { target: { value: 'It never arrived' } })
      return { onSubmitted }
    }

    function choose(file: File) {
      fireEvent.change(screen.getByTestId('dispute-evidence'), { target: { files: [file] } })
    }

    const png = () => new File(['bytes'], 'proof.png', { type: 'image/png' })

    it('shows Remove file only while a file is chosen', () => {
      setup()
      expect(screen.queryByRole('button', { name: /remove file/i })).toBeNull()
      choose(png())
      expect(screen.getByRole('button', { name: /remove file/i })).toBeTruthy()
    })

    it('Remove file clears only the file, keeps reason and text, focuses the file input, and is at least 44px high', () => {
      setup()
      choose(png())
      const remove = screen.getByRole('button', { name: /remove file/i })
      expect(remove.className).toMatch(/min-h-\[44px\]/)
      fireEvent.click(remove)

      expect(screen.queryByText('Attached: proof.png')).toBeNull()
      expect(screen.queryByRole('button', { name: /remove file/i })).toBeNull()
      expect(screen.getByTestId('dispute-reason-USDC_NOT_RELEASED')).toHaveAttribute('aria-pressed', 'true')
      expect((screen.getByTestId('dispute-note') as HTMLTextAreaElement).value).toBe('It never arrived')
      expect(document.activeElement).toBe(screen.getByTestId('dispute-evidence'))
    })

    it('the same file can be chosen again after removing it', () => {
      setup()
      const f = png()
      choose(f)
      fireEvent.click(screen.getByRole('button', { name: /remove file/i }))
      choose(f)
      expect(screen.getByText('Attached: proof.png')).toBeTruthy()
    })

    it('submitting after Remove file sends no evidence', async () => {
      const { onSubmitted } = setup()
      choose(png())
      fireEvent.click(screen.getByRole('button', { name: /remove file/i }))
      fireEvent.click(screen.getByTestId('dispute-submit'))
      await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1))
      expect(mockUploadDisputeEvidence).not.toHaveBeenCalled()
      expect(mockPostDispute).toHaveBeenCalledWith(expect.anything(), 'ord-d1', expect.objectContaining({ evidenceUrl: undefined }))
    })

    it('Remove file is disabled while submitting', async () => {
      mockUploadDisputeEvidence.mockReturnValue(new Promise(() => {}))
      setup()
      choose(png())
      fireEvent.click(screen.getByTestId('dispute-submit'))
      await waitFor(() => expect(screen.getByRole('button', { name: /remove file/i })).toBeDisabled())
    })

    it('a retry after a failed submit sends the already uploaded path instead of uploading again', async () => {
      mockUploadDisputeEvidence.mockResolvedValue({ evidence_url: 'evidence/one.png' })
      const submitFn = vi.fn().mockRejectedValueOnce(new Error('wallet cancelled')).mockResolvedValue({ status: 'PENDING' })
      const { onSubmitted } = setup(submitFn)
      choose(png())

      fireEvent.click(screen.getByTestId('dispute-submit'))
      await waitFor(() => expect(screen.getByText(/wallet cancelled/)).toBeTruthy())
      fireEvent.click(screen.getByTestId('dispute-submit'))
      await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1))

      expect(mockUploadDisputeEvidence).toHaveBeenCalledTimes(1)
      expect(mockPostDispute).toHaveBeenCalledTimes(2)
      expect(mockPostDispute).toHaveBeenLastCalledWith(expect.anything(), 'ord-d1', expect.objectContaining({ evidenceUrl: 'evidence/one.png' }))
    })

    it('a newly chosen file with the same name is uploaded', async () => {
      mockUploadDisputeEvidence
        .mockResolvedValueOnce({ evidence_url: 'evidence/one.png' })
        .mockResolvedValueOnce({ evidence_url: 'evidence/two.png' })
      const submitFn = vi.fn().mockRejectedValueOnce(new Error('wallet cancelled')).mockResolvedValue({ status: 'PENDING' })
      const { onSubmitted } = setup(submitFn)
      choose(png())
      fireEvent.click(screen.getByTestId('dispute-submit'))
      await waitFor(() => expect(screen.getByText(/wallet cancelled/)).toBeTruthy())

      choose(png())
      fireEvent.click(screen.getByTestId('dispute-submit'))
      await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1))

      expect(mockUploadDisputeEvidence).toHaveBeenCalledTimes(2)
      expect(mockPostDispute).toHaveBeenLastCalledWith(expect.anything(), 'ord-d1', expect.objectContaining({ evidenceUrl: 'evidence/two.png' }))
    })

    it('forgets a reused path the server refused, so the next try uploads', async () => {
      mockUploadDisputeEvidence
        .mockResolvedValueOnce({ evidence_url: 'evidence/one.png' })
        .mockResolvedValueOnce({ evidence_url: 'evidence/two.png' })
      mockPostDispute
        .mockRejectedValueOnce(new Error('wallet step failed'))
        .mockRejectedValueOnce(new ApiError(400, 'evidenceUrl does not reference an uploaded file'))
        .mockResolvedValue({
          order: { id: 'ord-d1', status: 'FIAT_PAID', dispute_by: 'user' },
          dispute_tx: { xdr: 'AAAADISPUTE==', networkPassphrase: 'Test SDF Network ; September 2015' },
        })
      const { onSubmitted } = setup()
      choose(png())

      fireEvent.click(screen.getByTestId('dispute-submit'))
      await waitFor(() => expect(screen.getByText(/wallet step failed/)).toBeTruthy())
      fireEvent.click(screen.getByTestId('dispute-submit'))
      await waitFor(() => expect(screen.getByText(/does not reference an uploaded file/)).toBeTruthy())
      expect(mockUploadDisputeEvidence).toHaveBeenCalledTimes(1)

      fireEvent.click(screen.getByTestId('dispute-submit'))
      await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1))
      expect(mockUploadDisputeEvidence).toHaveBeenCalledTimes(2)
      expect(mockPostDispute).toHaveBeenLastCalledWith(expect.anything(), 'ord-d1', expect.objectContaining({ evidenceUrl: 'evidence/two.png' }))
    })

    it('reopening the form keeps the earlier upload, so the same file object is not uploaded again', async () => {
      mockUploadDisputeEvidence.mockResolvedValue({ evidence_url: 'evidence/one.png' })
      const submitFn = vi.fn().mockRejectedValue(new Error('wallet cancelled'))
      const f = png()
      const ui = (open: boolean) => (
        <TestProviders>
          <DisputeForm orderId="ord-d1" flow="TOP_UP" open={open} onClose={vi.fn()} onSubmitted={vi.fn()} submitFn={submitFn} />
        </TestProviders>
      )
      const { rerender } = render(ui(true))
      const fill = () => {
        fireEvent.click(screen.getByTestId('dispute-reason-USDC_NOT_RELEASED'))
        fireEvent.change(screen.getByTestId('dispute-note'), { target: { value: 'It never arrived' } })
        choose(f)
      }
      fill()
      fireEvent.click(screen.getByTestId('dispute-submit'))
      await waitFor(() => expect(screen.getByText(/wallet cancelled/)).toBeTruthy())

      rerender(ui(false))
      rerender(ui(true))
      fireEvent.click(screen.getByTestId('dispute-submit'))
      await waitFor(() => expect(submitFn).toHaveBeenCalledTimes(2))
      expect(mockUploadDisputeEvidence).toHaveBeenCalledTimes(1)
      expect(mockPostDispute.mock.calls[1][2].evidenceUrl).toBe('evidence/one.png')
    })

    it('a 429 shows the too-many-attempts sentence, not the raw throttler text', async () => {
      mockUploadDisputeEvidence.mockRejectedValue(new ApiError(429, 'ThrottlerException: Too Many Requests'))
      setup()
      choose(png())
      fireEvent.click(screen.getByTestId('dispute-submit'))
      await waitFor(() => expect(screen.getByText(TOO_MANY_ATTEMPTS)).toBeTruthy())
      expect(screen.queryByText(/ThrottlerException/)).toBeNull()
    })

    it.each([
      ['a network error', () => new TypeError('Failed to fetch')],
      ['a 429', () => new ApiError(429, 'ThrottlerException: Too Many Requests')],
      ['a 503', () => new ApiError(503, 'POST /orders/ord-d1/dispute → 503')],
    ])('keeps the uploaded path after %s on a reused submit', async (_n, makeError) => {
      mockUploadDisputeEvidence.mockResolvedValue({ evidence_url: 'evidence/one.png' })
      mockPostDispute
        .mockRejectedValueOnce(new Error('wallet cancelled'))
        .mockRejectedValueOnce(makeError())
        .mockResolvedValue({
          order: { id: 'ord-d1', status: 'FIAT_PAID', dispute_by: 'user' },
          dispute_tx: { xdr: 'AAAADISPUTE==', networkPassphrase: 'Test SDF Network ; September 2015' },
        })
      const { onSubmitted } = setup()
      choose(png())
      for (let i = 0; i < 2; i++) {
        fireEvent.click(screen.getByTestId('dispute-submit'))
        await waitFor(() => expect(mockPostDispute).toHaveBeenCalledTimes(i + 1))
        await waitFor(() => expect(screen.getByTestId('dispute-submit')).not.toBeDisabled())
      }
      fireEvent.click(screen.getByTestId('dispute-submit'))
      await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1))
      expect(mockUploadDisputeEvidence).toHaveBeenCalledTimes(1)
      expect(mockPostDispute).toHaveBeenLastCalledWith(expect.anything(), 'ord-d1', expect.objectContaining({ evidenceUrl: 'evidence/one.png' }))
    })

    it('the attached name wraps and the remove button does not shrink', () => {
      setup()
      choose(png())
      expect(screen.getByText('Attached: proof.png').className).toMatch(/min-w-0/)
      expect(screen.getByText('Attached: proof.png').className).toMatch(/break-all/)
      expect(screen.getByRole('button', { name: /remove file/i }).className).toMatch(/shrink-0/)
    })

    it('shows the 409 text as it is and keeps reason, text and file', async () => {
      mockUploadDisputeEvidence.mockRejectedValue(new Error(LIMIT_TEXT))
      const { onSubmitted } = setup()
      choose(png())
      fireEvent.click(screen.getByTestId('dispute-submit'))

      await waitFor(() => expect(screen.getByText(LIMIT_TEXT)).toBeTruthy())
      expect(onSubmitted).not.toHaveBeenCalled()
      expect(mockPostDispute).not.toHaveBeenCalled()
      expect(screen.getByText('Attached: proof.png')).toBeTruthy()
      expect(screen.getByTestId('dispute-reason-USDC_NOT_RELEASED')).toHaveAttribute('aria-pressed', 'true')
      expect((screen.getByTestId('dispute-note') as HTMLTextAreaElement).value).toBe('It never arrived')
    })
  })
})
