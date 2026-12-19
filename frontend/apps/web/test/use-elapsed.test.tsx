import { act, renderHook } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useElapsed } from '@/components/OrderStatus'

vi.mock('@/lib/wallet-kit', () => ({
  getDefaultKit: vi.fn(() => ({})),
}))

const DAY = 24 * 60 * 60 * 1000

describe('useElapsed', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('keeps one timer for a deadline 30 days away instead of spinning', () => {
    const fake = globalThis.setTimeout
    const armed = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) =>
      fake(fn, (ms ?? 0) > 2 ** 31 - 1 ? 1 : ms)) as typeof setTimeout)
    const { result } = renderHook(() => useElapsed(Date.now() + 30 * DAY))
    act(() => vi.advanceTimersByTime(1000))
    expect(vi.getTimerCount()).toBe(1)
    expect(armed).toHaveBeenCalledTimes(1)
    expect(result.current).toBe(false)
  })

  it('sets no timer for a deadline that is not a number', () => {
    const { result } = renderHook(() => useElapsed(Number.NaN))
    act(() => vi.advanceTimersByTime(1000))
    expect(vi.getTimerCount()).toBe(0)
    expect(result.current).toBe(false)
  })

  it('drops the old timer when the deadline changes, so the old deadline cannot mark the new one as passed', () => {
    const start = Date.now()
    const { result, rerender } = renderHook(({ d }) => useElapsed(d), { initialProps: { d: start + 1000 } })
    rerender({ d: start + 5000 })
    expect(vi.getTimerCount()).toBe(1)
    act(() => vi.advanceTimersByTime(1500))
    expect(result.current).toBe(false)
    act(() => vi.advanceTimersByTime(4000))
    expect(result.current).toBe(true)
  })

  it('resets elapsed to false when a later deadline replaces one that had passed', () => {
    const start = Date.now()
    const { result, rerender } = renderHook(({ d }) => useElapsed(d), { initialProps: { d: start + 1000 } })
    act(() => vi.advanceTimersByTime(1500))
    expect(result.current).toBe(true)
    rerender({ d: Date.now() + 60_000 })
    expect(result.current).toBe(false)
  })
})
