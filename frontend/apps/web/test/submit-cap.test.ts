import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { rpcState, withFakeRpc } from './fake-rpc'

vi.mock('@stellar/stellar-sdk', async (importOriginal) => withFakeRpc(await importOriginal<typeof import('@stellar/stellar-sdk')>()))

const { defaultSubmit, submitTiming, OutcomeUnknown } = await import('@/hooks/useSignOrderTx')

describe('the submit cap', () => {
  beforeEach(() => {
    rpcState.send.mockReset()
    rpcState.poll.mockReset()
    rpcState.send.mockResolvedValue({ status: 'PENDING', hash: 'h1' })
    vi.useFakeTimers()
  })
  afterEach(() => vi.useRealTimers())

  it('is 45 seconds', () => {
    expect(submitTiming.capMs).toBe(45_000)
  })

  it('ends as not confirmed at the cap and not before', async () => {
    rpcState.poll.mockResolvedValue({ status: 'NOT_FOUND' })
    let outcome: unknown = 'pending'
    defaultSubmit('X', 'np').catch((e) => (outcome = e))
    await vi.advanceTimersByTimeAsync(44_000)
    expect(outcome).toBe('pending')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(outcome).toBeInstanceOf(OutcomeUnknown)
  })

  it('leaves no timer behind after a result', async () => {
    rpcState.poll.mockResolvedValue({ status: 'SUCCESS' })
    await defaultSubmit('X', 'np')
    expect(vi.getTimerCount()).toBe(0)
  })
})
