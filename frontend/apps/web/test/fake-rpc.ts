import { vi } from 'vitest'

export const rpcState = {
  send: vi.fn(),
  poll: vi.fn(),
}

export function withFakeRpc<T extends { rpc: object; TransactionBuilder: object }>(actual: T): T {
  class FakeServer {
    sendTransaction = (tx: unknown) => rpcState.send(tx)
    pollTransaction = (hash: string, opts?: unknown) => rpcState.poll(hash, opts)
  }
  return {
    ...actual,
    rpc: { ...actual.rpc, Server: FakeServer },
    TransactionBuilder: { ...actual.TransactionBuilder, fromXDR: () => ({ timeBounds: { maxTime: '0' } }) },
  }
}
