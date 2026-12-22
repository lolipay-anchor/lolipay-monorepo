import * as React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TestProviders } from './helpers'
import { rpcState, withFakeRpc, fastTiming } from './fake-rpc'

vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))
vi.mock('@stellar/stellar-sdk', async (importOriginal) => withFakeRpc(await importOriginal<typeof import('@stellar/stellar-sdk')>()))

const mockGetMarkPaidTx = vi.hoisted(() => vi.fn())
vi.mock('@lolipay/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lolipay/api-client')>()
  return { ...actual, getMarkPaidTx: mockGetMarkPaidTx }
})

const { IvePaidSheet } = await import('@/components/IvePaidSheet')

const CLAIMED_UNCONFIRMED = 'Your record on Stellar has not been confirmed yet. It may already have gone through: if so, this page changes by itself. What you told us earlier still stands. Do not send the rupiah again, and keep your receipt. The time to press "I\'ve paid" can run out, so do not wait: press "Yes, record it — sign" again. The order cannot be marked as paid twice. If this form closes by itself, follow what the page says.'
const UNCLAIMED_UNCONFIRMED = 'Your "I\'ve paid" has not been confirmed yet. It may already have gone through: if so, this page changes by itself. Do not send the rupiah again, and keep your receipt. The payment window can run out, so do not wait: press "Yes, I\'ve paid — sign" again. The order cannot be marked as paid twice. If this form closes by itself, follow what the page says.'

function press(onConfirmed: () => void) {
  render(
    <TestProviders>
      <IvePaidSheet order={{ id: 'o1', fiat_amount: '1600000', payment_instructions: 'BCA 123' }} open onClose={vi.fn()} onConfirmed={onConfirmed} />
    </TestProviders>,
  )
  fireEvent.click(screen.getByRole('checkbox'))
  fireEvent.click(screen.getByText("Yes, I've paid — sign"))
}

describe('IvePaidSheet: the chain decides', () => {
  beforeEach(async () => {
    await fastTiming()
    rpcState.send.mockReset()
    rpcState.poll.mockReset()
    rpcState.send.mockResolvedValue({ status: 'PENDING', hash: 'h1' })
    mockGetMarkPaidTx.mockResolvedValue({ xdr: 'AAAA', networkPassphrase: 'Test SDF Network ; September 2015' })
  })

  it('a final FAILED keeps the sheet and shows an error', async () => {
    rpcState.poll.mockResolvedValue({ status: 'FAILED' })
    const onConfirmed = vi.fn()
    press(onConfirmed)
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/^The network refused this, so this try did not mark the order as paid\./))
    expect(onConfirmed).not.toHaveBeenCalled()
  })

  it('no answer is still confirming and the button stays on', async () => {
    rpcState.poll.mockRejectedValue(new Error('down'))
    const onConfirmed = vi.fn()
    press(onConfirmed)
    expect(await screen.findByTestId('mark-paid-unconfirmed')).toHaveTextContent(/has not been confirmed yet/)
    expect(onConfirmed).not.toHaveBeenCalled()
    expect(screen.getByText("Yes, I've paid — sign").closest('button')).not.toBeDisabled()
  })

  it('a claimed sheet with no answer names the button it shows', async () => {
    rpcState.poll.mockRejectedValue(new Error('down'))
    render(
      <TestProviders>
        <IvePaidSheet order={{ id: 'o1', fiat_amount: '1600000', payment_instructions: 'BCA 123', user_claimed_paid_at: '2026-12-22T10:00:00.000Z' }} open onClose={vi.fn()} onConfirmed={vi.fn()} />
      </TestProviders>,
    )
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByText('Yes, record it — sign'))
    const text = (await screen.findByTestId('mark-paid-unconfirmed')).textContent ?? ''
    expect(text).toBe(CLAIMED_UNCONFIRMED)
    expect(text).not.toContain("Yes, I've paid — sign")
  })

  it('an unclaimed sheet with no answer names the I have paid button', async () => {
    rpcState.poll.mockRejectedValue(new Error('down'))
    press(vi.fn())
    const text = (await screen.findByTestId('mark-paid-unconfirmed')).textContent ?? ''
    expect(text).toBe(UNCLAIMED_UNCONFIRMED)
    expect(text).not.toContain('Yes, record it')
  })

  it('a claim landing mid-signature keeps the spinner and go back disabled, and signs once even after a re-tick and press', async () => {
    mockGetMarkPaidTx.mockReset()
    mockGetMarkPaidTx.mockReturnValue(new Promise(() => {}))
    const el = (claimed?: string) => (
      <TestProviders>
        <IvePaidSheet order={{ id: 'o1', fiat_amount: '1600000', payment_instructions: 'BCA 123', user_claimed_paid_at: claimed }} open onClose={vi.fn()} onConfirmed={vi.fn()} />
      </TestProviders>
    )
    const { rerender } = render(el())
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByText("Yes, I've paid — sign"))
    expect(await screen.findByLabelText('loading')).toBeTruthy()
    rerender(el('2026-12-22T10:00:00.000Z'))
    const [sign, back] = Array.from(screen.getByRole('dialog').querySelectorAll('button')) as HTMLButtonElement[]
    expect(screen.getByLabelText('loading')).toBeTruthy()
    expect(sign.disabled).toBe(true)
    expect(back.textContent).toBe('Not now — go back')
    expect(back.disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(sign)
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.getByLabelText('loading')).toBeTruthy()
    expect(back.disabled).toBe(true)
    expect(mockGetMarkPaidTx).toHaveBeenCalledTimes(1)
  })

  it('SUCCESS confirms', async () => {
    rpcState.poll.mockResolvedValue({ status: 'SUCCESS' })
    const onConfirmed = vi.fn()
    press(onConfirmed)
    await waitFor(() => expect(onConfirmed).toHaveBeenCalledTimes(1))
  })
})
