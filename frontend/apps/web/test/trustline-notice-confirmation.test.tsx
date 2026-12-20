import * as React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { rpcState, withFakeRpc, fastTiming } from './fake-rpc'

const toast = vi.hoisted(() => vi.fn())
vi.mock('@/components/Toast', () => ({ useToast: () => toast }))
vi.mock('@stellar/stellar-sdk', async (importOriginal) => withFakeRpc(await importOriginal<typeof import('@stellar/stellar-sdk')>()))
vi.mock('@lolipay/wallet', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@lolipay/wallet')>()),
  useWallet: () => ({
    address: 'GDCPLKM7CKTQSH7VM4BV3XXTYJB9SC6X',
    signTransaction: vi.fn(async () => 'SIGNED_XDR'),
  }),
}))
vi.mock('@/lib/trustline', () => ({
  checkUsdcTrustline: vi.fn(async () => 'missing'),
  buildChangeTrustXdr: vi.fn(async () => 'UNSIGNED_XDR'),
  networkPassphrase: 'Test SDF Network ; September 2015',
}))

const { TrustlineNotice } = await import('@/components/TrustlineNotice')

async function press() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TrustlineNotice />
    </QueryClientProvider>,
  )
  fireEvent.click(await screen.findByTestId('add-trustline'))
}

describe('TrustlineNotice: enabled only after the chain says so', () => {
  beforeEach(async () => {
    await fastTiming()
    toast.mockReset()
    rpcState.send.mockReset()
    rpcState.poll.mockReset()
    rpcState.send.mockResolvedValue({ status: 'PENDING', hash: 'h1' })
  })

  it('SUCCESS says USDC is enabled', async () => {
    rpcState.poll.mockResolvedValue({ status: 'SUCCESS' })
    await press()
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringMatching(/enabled/), 'success'))
    await waitFor(() => expect(screen.queryByTestId('add-trustline')).toBeNull())
  })

  it('a final failure is an error and never says enabled', async () => {
    rpcState.poll.mockResolvedValue({ status: 'FAILED' })
    await press()
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/^The network refused this, so USDC was not enabled by this try\./))
    expect(toast).not.toHaveBeenCalledWith(expect.stringMatching(/enabled/), 'success')
  })

  it('no answer says it is not confirmed yet and never says enabled', async () => {
    rpcState.poll.mockRejectedValue(new Error('down'))
    await press()
    expect(await screen.findByTestId('trustline-unconfirmed')).toHaveTextContent(/not been confirmed yet/)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(toast).not.toHaveBeenCalled()
  })
})
