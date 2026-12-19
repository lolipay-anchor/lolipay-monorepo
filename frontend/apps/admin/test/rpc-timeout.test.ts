import { describe, it, expect, vi } from 'vitest'
vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))
vi.mock('next/link', () => ({ default: () => null }))
vi.mock('next/navigation', () => ({ usePathname: vi.fn(), useRouter: vi.fn(), useSearchParams: vi.fn() }))
const { makeServer, RPC_TIMEOUT_MS, unanswered } = await import('@/app/orders/page')

describe('the real SDK honours the timeout set by makeServer', () => {
  it('defaults to 15 seconds', () => {
    expect(makeServer('https://rpc.invalid').httpClient.defaults.timeout).toBe(RPC_TIMEOUT_MS)
    expect(RPC_TIMEOUT_MS).toBe(15000)
  })

  it('stops waiting for a server that never answers', async () => {
    const real = globalThis.fetch
    globalThis.fetch = ((_url: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new Error('timeout')))
      })) as unknown as typeof fetch
    try {
      const started = Date.now()
      const err = await makeServer('https://rpc.invalid', 300).getHealth().catch((e: unknown) => e)
      expect(err).toBeDefined()
      expect(unanswered(err)).toBe(true)
      expect(Date.now() - started).toBeLessThan(3000)
    } finally {
      globalThis.fetch = real
    }
  })
})
