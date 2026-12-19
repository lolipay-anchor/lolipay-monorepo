import * as React from 'react'
import { render, screen, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { focusManager } from '@tanstack/react-query'
import { TestProviders } from './helpers'
import { queryClient } from '@/app/providers'
import { NOT_STARTED, AT_DIDIT, ACCEPTED, provider } from './identity-fixtures'

vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))
const mockRequest = vi.hoisted(() => vi.fn())
vi.mock('@/lib/client', () => ({ client: { request: mockRequest } }))

const { IdentityRow } = await import('@/components/IdentityRow')

const LOAD_FAILED =
  'The status of your identity check could not be loaded. This page tries again by itself. If this message stays for more than a minute, close this tab, open the app again and sign in.'
const reads = () => mockRequest.mock.calls.filter((c) => c[0] === 'GET').length
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const badge = () => screen.getByTestId('identity-badge').textContent

function mount() {
  return render(
    <TestProviders>
      <ul>
        <IdentityRow me={provider({ identityAccepted: false })} />
      </ul>
    </TestProviders>,
  )
}

describe('the identity row follows the check without a reload', () => {
  beforeEach(() => {
    queryClient.clear()
    vi.clearAllMocks()
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('while the check is open at Didit it re-reads within ten seconds, shows the result, and then stops reading', async () => {
    const answers: unknown[] = [AT_DIDIT, ACCEPTED]
    mockRequest.mockImplementation(async () => (answers.length > 1 ? answers.shift() : answers[0]))
    mount()
    await settle()
    expect(badge()).toBe('Not finished')
    expect(reads()).toBe(1)
    await advance(10_500)
    expect(badge()).toBe('—')
    const afterResult = reads()
    expect(afterResult).toBe(2)
    await advance(60_000)
    expect(reads()).toBe(afterResult)
  })

  it('does not poll while the check has not been started', async () => {
    mockRequest.mockImplementation(async () => NOT_STARTED)
    mount()
    await settle()
    await advance(60_000)
    expect(reads()).toBe(1)
  })

  it('reads again when the window regains focus after the answer has gone stale', async () => {
    mockRequest.mockImplementation(async () => NOT_STARTED)
    mount()
    await settle()
    await advance(31_000)
    expect(reads()).toBe(1)
    await act(async () => {
      focusManager.setFocused(false)
      focusManager.setFocused(true)
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(reads()).toBe(2)
  })

  it('after a failed first read it keeps trying and offers the form once the server answers', async () => {
    let calls = 0
    mockRequest.mockImplementation(async () => {
      calls += 1
      if (calls === 1) throw new Error('network down')
      return NOT_STARTED
    })
    mount()
    await settle()
    expect(badge()).toBe('—')
    expect(screen.queryByTestId('identity-form')).toBeNull()
    await advance(10_500)
    expect(screen.getByTestId('identity-form')).toBeTruthy()
    expect(badge()).toBe('To do')
  })

  it('keeps the load-failure message on screen while a retry is in flight, and clears it once a load succeeds', async () => {
    let calls = 0
    mockRequest.mockImplementation(() => {
      calls += 1
      if (calls === 1) return Promise.reject(new Error('network down'))
      if (calls === 2) return new Promise(() => {})
      return Promise.resolve(NOT_STARTED)
    })
    mount()
    await settle()
    expect(screen.getByRole('alert').textContent).toBe(LOAD_FAILED)
    await advance(10_500)
    expect(calls).toBe(2)
    expect(screen.getByRole('alert').textContent).toBe(LOAD_FAILED)
  })

  it('clears the load-failure message once a retry succeeds', async () => {
    let calls = 0
    mockRequest.mockImplementation(async () => {
      calls += 1
      if (calls === 1) throw new Error('network down')
      return NOT_STARTED
    })
    mount()
    await settle()
    expect(screen.getByRole('alert')).toBeTruthy()
    await advance(10_500)
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
