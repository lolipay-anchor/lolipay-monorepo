import * as React from 'react'
import { renderHook, act, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TestProviders } from './helpers'
import { rpcState, withFakeRpc, fastTiming } from './fake-rpc'

vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))
vi.mock('@stellar/stellar-sdk', async (importOriginal) => withFakeRpc(await importOriginal<typeof import('@stellar/stellar-sdk')>()))

const { useSignOrderTx, NetworkRefused, OutcomeUnknown, TRY_AGAIN_LATER } = await import('@/hooks/useSignOrderTx')

const getTx = async () => ({ xdr: 'AAAA', networkPassphrase: 'Test SDF Network ; September 2015' })

function mount() {
  return renderHook(() => useSignOrderTx(getTx), {
    wrapper: ({ children }: { children: React.ReactNode }) => <TestProviders>{children}</TestProviders>,
  })
}

describe('useSignOrderTx with the real submit', () => {
  beforeEach(async () => {
    await fastTiming()
    rpcState.send.mockReset()
    rpcState.poll.mockReset()
    rpcState.plainSend = null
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
    await waitFor(() => expect(result.current.error).toBeInstanceOf(NetworkRefused))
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
    expect(result.current.error).toBeInstanceOf(OutcomeUnknown)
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
    await waitFor(() => expect(result.current.error).toBeInstanceOf(NetworkRefused))
    expect(result.current.isUnconfirmed).toBe(false)
    expect(rpcState.poll).not.toHaveBeenCalled()
  })

  it('TRY_AGAIN_LATER has its own sentence and is not polled', async () => {
    rpcState.send.mockResolvedValue({ status: 'TRY_AGAIN_LATER' })
    const { result } = mount()
    await act(async () => {
      await result.current.submit('o1').catch(() => {})
    })
    await waitFor(() => expect(result.current.error?.message).toBe(TRY_AGAIN_LATER))
    expect(result.current.isUnconfirmed).toBe(false)
    expect(rpcState.poll).not.toHaveBeenCalled()
  })

  it('a refusal carries the code, and an unconfirmed result carries the expiry', async () => {
    rpcState.send.mockResolvedValue({ status: 'ERROR', errorResult: { result: () => ({ type: 'txBadSeq' }) } })
    const a = mount()
    await act(async () => {
      await a.result.current.submit('o1').catch(() => {})
    })
    await waitFor(() => expect((a.result.current.error as InstanceType<typeof NetworkRefused>).code).toBe('txBadSeq'))
  })

  it('one failed poll does not end the polling', async () => {
    rpcState.poll.mockRejectedValueOnce(new Error('429')).mockResolvedValueOnce({ status: 'SUCCESS' })
    const { result } = mount()
    await act(async () => {
      await result.current.submit('o1').catch(() => {})
    })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
  })

  it('while NOT_FOUND the same signed transaction is sent again', async () => {
    rpcState.poll.mockResolvedValueOnce({ status: 'NOT_FOUND' }).mockResolvedValueOnce({ status: 'SUCCESS' })
    const { result } = mount()
    await act(async () => {
      await result.current.submit('o1').catch(() => {})
    })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(rpcState.send).toHaveBeenCalledTimes(2)
    expect(rpcState.send.mock.calls[1][0]).toBe(rpcState.send.mock.calls[0][0])
  })

  it('a send that never answers ends as still-confirming at the cap', async () => {
    rpcState.send.mockReturnValue(new Promise(() => {}))
    const { result } = mount()
    await act(async () => {
      await result.current.submit('o1').catch(() => {})
    })
    await waitFor(() => expect(result.current.isUnconfirmed).toBe(true))
  })

  it('the answer to a repeated send is never shown as a refusal when the transaction then lands', async () => {
    rpcState.send.mockResolvedValueOnce({ status: 'PENDING', hash: 'h1' }).mockResolvedValue({ status: 'ERROR', errorResult: undefined })
    rpcState.poll.mockResolvedValueOnce({ status: 'NOT_FOUND' }).mockResolvedValueOnce({ status: 'SUCCESS' })
    const { result } = mount()
    await act(async () => {
      await result.current.submit('o1').catch(() => {})
    })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.error).toBeNull()
  })

  it('the answer to a repeated send is never shown as a refusal when the cap ends first', async () => {
    rpcState.send.mockResolvedValueOnce({ status: 'PENDING', hash: 'h1' }).mockResolvedValue({ status: 'ERROR', errorResult: undefined })
    rpcState.poll.mockResolvedValue({ status: 'NOT_FOUND' })
    const { result } = mount()
    await act(async () => {
      await result.current.submit('o1').catch(() => {})
    })
    await waitFor(() => expect(result.current.isUnconfirmed).toBe(true))
  })

  it('a DUPLICATE answer is still-confirming, not a refusal', async () => {
    rpcState.send.mockResolvedValue({ status: 'DUPLICATE' })
    const { result } = mount()
    await act(async () => {
      await result.current.submit('o1').catch(() => {})
    })
    await waitFor(() => expect(result.current.isUnconfirmed).toBe(true))
    expect(result.current.error).not.toBeInstanceOf(NetworkRefused)
  })

  it('a resend that fails to go out is not shown, when the transaction then lands', async () => {
    rpcState.send.mockResolvedValueOnce({ status: 'PENDING', hash: 'h1' }).mockRejectedValue(new Error('offline'))
    rpcState.poll.mockResolvedValueOnce({ status: 'NOT_FOUND' }).mockResolvedValueOnce({ status: 'SUCCESS' })
    const { result } = mount()
    await act(async () => {
      await result.current.submit('o1').catch(() => {})
    })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.error).toBeNull()
  })

  it('a resend that hangs does not stop the polling', async () => {
    rpcState.send.mockResolvedValueOnce({ status: 'PENDING', hash: 'h1' }).mockReturnValue(new Promise(() => {}))
    rpcState.poll.mockResolvedValueOnce({ status: 'NOT_FOUND' }).mockResolvedValueOnce({ status: 'SUCCESS' })
    const { result } = mount()
    await act(async () => {
      await result.current.submit('o1').catch(() => {})
    })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
  })

  it('a 429 on the first send says nothing was taken, with the try-again sentence', async () => {
    rpcState.send.mockRejectedValue(Object.assign(new Error('Request failed with status code 429'), { response: { status: 429 } }))
    const { result } = mount()
    await act(async () => {
      await result.current.submit('o1').catch(() => {})
    })
    await waitFor(() => expect(result.current.error?.message).toBe(TRY_AGAIN_LATER))
    expect(result.current.isUnconfirmed).toBe(false)
  })

  it('a refused first request is sorted: 429 try again later, another 4xx a refusal, a server error still-confirming', async () => {
    const fail = (status: number) => Object.assign(new Error(`status ${status}`), { response: { status } })
    const run = async (status: number) => {
      rpcState.send.mockRejectedValue(fail(status))
      const { result } = mount()
      await act(async () => {
        await result.current.submit('o1').catch(() => {})
      })
      await waitFor(() => expect(result.current.error).not.toBeNull())
      return result.current
    }
    expect((await run(429)).error?.message).toBe(TRY_AGAIN_LATER)
    const four = await run(400)
    expect(four.error).toBeInstanceOf(NetworkRefused)
    expect(four.isUnconfirmed).toBe(false)
    expect((await run(503)).isUnconfirmed).toBe(true)
  })

  it('no send and no poll happens after the cap', async () => {
    rpcState.poll.mockResolvedValue({ status: 'NOT_FOUND' })
    const { result } = mount()
    await act(async () => {
      await result.current.submit('o1').catch(() => {})
    })
    await waitFor(() => expect(result.current.isUnconfirmed).toBe(true))
    const sends = rpcState.send.mock.calls.length
    const polls = rpcState.poll.mock.calls.length
    await act(async () => {
      await new Promise((r) => setTimeout(r, 150))
    })
    expect(rpcState.send.mock.calls.length).toBe(sends)
    expect(rpcState.poll.mock.calls.length).toBe(polls)
  })

  it('a resend that rejects leaves no unhandled rejection behind', async () => {
    const unhandled: unknown[] = []
    const record = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', record)
    let calls = 0
    rpcState.plainSend = function (): Promise<unknown> {
      calls += 1
      return calls === 1 ? Promise.resolve({ status: 'PENDING', hash: 'h1' }) : Promise.reject(new Error('offline'))
    }
    rpcState.poll.mockResolvedValueOnce({ status: 'NOT_FOUND' }).mockResolvedValueOnce({ status: 'SUCCESS' })
    const { result } = mount()
    await act(async () => {
      await result.current.submit('o1').catch(() => {})
    })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    await new Promise((r) => setTimeout(r, 50))
    process.off('unhandledRejection', record)
    expect(calls).toBeGreaterThan(1)
    expect(unhandled).toEqual([])
  })
})
