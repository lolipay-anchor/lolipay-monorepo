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

  it('SUCCESS confirms', async () => {
    rpcState.poll.mockResolvedValue({ status: 'SUCCESS' })
    const onConfirmed = vi.fn()
    press(onConfirmed)
    await waitFor(() => expect(onConfirmed).toHaveBeenCalledTimes(1))
  })
})
