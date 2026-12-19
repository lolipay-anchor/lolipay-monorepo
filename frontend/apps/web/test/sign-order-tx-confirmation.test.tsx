import * as React from 'react'
import { renderHook, act, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TestProviders } from './helpers'
import { rpcState, withFakeRpc } from './fake-rpc'

vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))
vi.mock('@stellar/stellar-sdk', async (importOriginal) => withFakeRpc(await importOriginal<typeof import('@stellar/stellar-sdk')>()))

const { useSignOrderTx } = await import('@/hooks/useSignOrderTx')

const getTx = async () => ({ xdr: 'AAAA', networkPassphrase: 'Test SDF Network ; September 2015' })

function mount() {
  return renderHook(() => useSignOrderTx(getTx), {
    wrapper: ({ children }: { children: React.ReactNode }) => <TestProviders>{children}</TestProviders>,
  })
}

describe('useSignOrderTx with the real submit', () => {
  beforeEach(() => {
    rpcState.send.mockReset()
    rpcState.poll.mockReset()
    rpcState.send.mockResolvedValue({ status: 'PENDING', hash: 'h1' })
  })

  it('is not a success while the network has only taken the transaction', async () => {
    let finish: (v: unknown) => void = () => {}
    rpcState.poll.mockReturnValue(new Promise((r) => (finish = r)))
    const { result } = mount()
    let done = false
    act(() => {
      result.current.submit('o1').then(() => (done = true))
    })
    await waitFor(() => expect(rpcState.poll).toHaveBeenCalled())
    expect(done).toBe(false)
    expect(result.current.isSuccess).toBe(false)
    await act(async () => finish({ status: 'SUCCESS' }))
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
  })

  it('a final FAILED is an error, not still-confirming', async () => {
    rpcState.poll.mockResolvedValue({ status: 'FAILED', resultXdr: undefined })
    const { result } = mount()
    await act(async () => {
      await result.current.submit('o1').catch(() => {})
    })
    await waitFor(() => expect(result.current.error?.message).toMatch(/Submission failed \(FAILED/))
    expect(result.current.isSuccess).toBe(false)
    expect(result.current.isUnconfirmed).toBe(false)
  })

  it('a poll that fails is still-confirming, neither failure nor success', async () => {
    rpcState.poll.mockRejectedValue(new Error('network down'))
    const { result } = mount()
    await act(async () => {
      await result.current.submit('o1').catch(() => {})
    })
    await waitFor(() => expect(result.current.isUnconfirmed).toBe(true))
    expect(result.current.isSuccess).toBe(false)
    expect(result.current.error?.message).toMatch(/not been confirmed yet/)
  })

  it('a poll that runs out (NOT_FOUND) is still-confirming', async () => {
    rpcState.poll.mockResolvedValue({ status: 'NOT_FOUND' })
    const { result } = mount()
    await act(async () => {
      await result.current.submit('o1').catch(() => {})
    })
    await waitFor(() => expect(result.current.isUnconfirmed).toBe(true))
    expect(result.current.isSuccess).toBe(false)
  })

  it('a send that gets no answer is still-confirming', async () => {
    rpcState.send.mockRejectedValue(new Error('timeout'))
    const { result } = mount()
    await act(async () => {
      await result.current.submit('o1').catch(() => {})
    })
    await waitFor(() => expect(result.current.isUnconfirmed).toBe(true))
  })

  it('a send the network refuses is an error, and is not polled', async () => {
    rpcState.send.mockResolvedValue({ status: 'ERROR', errorResult: undefined })
    const { result } = mount()
    await act(async () => {
      await result.current.submit('o1').catch(() => {})
    })
    await waitFor(() => expect(result.current.error?.message).toMatch(/Submission failed \(ERROR/))
    expect(result.current.isUnconfirmed).toBe(false)
    expect(rpcState.poll).not.toHaveBeenCalled()
  })
})
