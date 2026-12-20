import { vi } from 'vitest'

export const rpcState = {
  send: vi.fn(),
  poll: vi.fn(),
  plainSend: null as null | ((tx: unknown) => Promise<unknown>),
}

export function withFakeRpc<T extends { rpc: object; TransactionBuilder: object }>(actual: T): T {
  class FakeServer {
    sendTransaction = (tx: unknown) => (rpcState.plainSend ? rpcState.plainSend(tx) : rpcState.send(tx))
    pollTransaction = (hash: string, opts?: unknown) => rpcState.poll(hash, opts)
  }
  return {
    ...actual,
    rpc: { ...actual.rpc, Server: FakeServer },
    TransactionBuilder: { ...actual.TransactionBuilder, fromXDR: () => ({ timeBounds: { maxTime: '0' } }) },
  }
}

export async function fastTiming() {
  const m = await import('@/hooks/useSignOrderTx')
  m.submitTiming.capMs = 300
  m.submitTiming.pauseMs = 5
}
